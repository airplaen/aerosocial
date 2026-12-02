const { WebSocketServer, WebSocket } = require("ws");
const jwt = require("jsonwebtoken");
const pool = require("./db");

let wss = null;
let heartbeatInterval = null;

// userId -> Set of sockets (a user can be connected from several tabs).
const socketsByUser = new Map();
// userId -> { peerId, callId } for users currently in a P2P call.
// The server only relays WebRTC signaling (invite / SDP / ICE); the
// media itself flows directly between the two browsers.
const activeCalls = new Map();

function trackSocket(socket) {
  const userId = socket.user && socket.user.id;
  if (!userId) return;
  if (!socketsByUser.has(userId)) socketsByUser.set(userId, new Set());
  socketsByUser.get(userId).add(socket);
}

function untrackSocket(socket) {
  const userId = socket.user && socket.user.id;
  if (!userId) return;
  const set = socketsByUser.get(userId);
  if (!set) return;
  set.delete(socket);
  if (!set.size) socketsByUser.delete(userId);
}

function sendToUser(userId, type, payload) {
  const set = socketsByUser.get(userId);
  if (!set || !set.size) return false;
  const message = JSON.stringify({ type, payload });
  let sent = false;
  set.forEach((socket) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(message);
      sent = true;
    }
  });
  return sent;
}

function clearCall(userId) {
  const entry = activeCalls.get(userId);
  if (entry) activeCalls.delete(entry.peerId);
  activeCalls.delete(userId);
}

// Tells every other tab of both users to dismiss a ringing call UI
// (the tab that acted already knows).
function sendClear(callId, userA, userB) {
  sendToUser(userA, "call:clear", { callId });
  sendToUser(userB, "call:clear", { callId });
}

async function handleCallMessage(socket, msg) {
  const senderId = socket.user && socket.user.id;
  if (!senderId) return; // calls require a logged-in connection
  const type = msg.type;
  const to = typeof msg.to === "string" ? msg.to : null;
  const callId = typeof msg.callId === "string" ? msg.callId : null;
  if (!to || !callId || to === senderId) return;

  if (type === "call:invite") {
    if (activeCalls.has(senderId)) {
      socket.send(JSON.stringify({ type: "call:failed", payload: { callId, reason: "already-in-call" } }));
      return;
    }
    if (activeCalls.has(to)) {
      socket.send(JSON.stringify({ type: "call:busy", payload: { callId } }));
      return;
    }
    if (!socketsByUser.has(to)) {
      socket.send(JSON.stringify({ type: "call:unavailable", payload: { callId } }));
      return;
    }
    activeCalls.set(senderId, { peerId: to, callId });
    activeCalls.set(to, { peerId: senderId, callId });
    let caller = { id: senderId, callsign: socket.user.callsign || "", name: socket.user.callsign || "", avatarUrl: null };
    try {
      const result = await pool.query("SELECT name, callsign, avatar_path FROM users WHERE id = $1", [senderId]);
      const row = result.rows[0];
      if (row) {
        caller = {
          id: senderId,
          callsign: row.callsign,
          name: row.name,
          avatarUrl: row.avatar_path ? `/uploads/${row.avatar_path}` : null,
        };
      }
    } catch (err) {
      console.error("call invite caller lookup failed", err);
    }
    sendToUser(to, "call:incoming", {
      callId,
      from: senderId,
      media: msg.media === "video" ? "video" : "audio",
      caller,
    });
    return;
  }

  // Every other call message must belong to the registered pair.
  const entry = activeCalls.get(senderId);
  if (!entry || entry.peerId !== to || entry.callId !== callId) return;

  if (type === "call:accept") {
    sendToUser(to, "call:accepted", { callId });
    sendClear(callId, senderId, to);
  } else if (type === "call:reject") {
    sendToUser(to, "call:rejected", { callId });
    sendClear(callId, senderId, to);
    clearCall(senderId);
  } else if (type === "call:cancel") {
    sendToUser(to, "call:cancelled", { callId });
    sendClear(callId, senderId, to);
    clearCall(senderId);
  } else if (type === "call:end") {
    sendToUser(to, "call:ended", { callId });
    sendClear(callId, senderId, to);
    clearCall(senderId);
  } else if (type === "call:offer" || type === "call:answer" || type === "call:ice" || type === "call:renegotiate") {
    const payload = { callId };
    if (msg.sdp) payload.sdp = msg.sdp;
    if (msg.candidate) payload.candidate = msg.candidate;
    sendToUser(to, type, payload);
  }
}

// Attaches a WebSocket server to the existing HTTP server on path /ws.
// Clients may optionally connect with ?token=<JWT> (same token used for the
// REST API) to identify themselves; the connection is still accepted
// without one so anonymous visitors can watch the public feed update live.
function initWebSocket(server, allowedOrigins = []) {
  wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (socket, req) => {
    if (allowedOrigins.length && req.headers.origin && !allowedOrigins.includes(req.headers.origin)) {
      socket.close(1008, "origin not allowed");
      return;
    }

    try {
      const url = new URL(req.url, "http://localhost");
      const token = url.searchParams.get("token");
      if (token) socket.user = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      /* invalid/expired token: keep the connection open as anonymous */
    }

    trackSocket(socket);

    socket.isAlive = true;
    socket.on("pong", () => { socket.isAlive = true; });
    socket.send(JSON.stringify({ type: "connected" }));

    socket.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg && typeof msg.type === "string" && msg.type.startsWith("call:")) {
        handleCallMessage(socket, msg).catch((err) => console.error("call signaling error", err));
      }
    });

    socket.on("close", () => {
      untrackSocket(socket);
      const userId = socket.user && socket.user.id;
      // If that was the user's last connection and they were in a call,
      // the call is over: tell the peer and free both sides.
      if (userId && !socketsByUser.has(userId) && activeCalls.has(userId)) {
        const { peerId, callId } = activeCalls.get(userId);
        sendToUser(peerId, "call:ended", { callId, reason: "disconnected" });
        clearCall(userId);
      }
    });
  });

  // Drop dead sockets (e.g. laptop went to sleep, network dropped) every 30s.
  heartbeatInterval = setInterval(() => {
    wss.clients.forEach((socket) => {
      if (socket.isAlive === false) return socket.terminate();
      socket.isAlive = false;
      socket.ping();
    });
  }, 30000);

  wss.on("close", () => clearInterval(heartbeatInterval));

  return wss;
}

// Sends { type, payload } as JSON to every currently-connected client.
function broadcast(type, payload) {
  if (!wss) return;
  const message = JSON.stringify({ type, payload });
  wss.clients.forEach((socket) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(message);
  });
}

// True while the user has at least one live WebSocket connection
// (any tab, either the app's socket or the calls module's socket).
function isUserOnline(userId) {
  return socketsByUser.has(userId);
}

module.exports = { initWebSocket, broadcast, sendToUser, isUserOnline };
