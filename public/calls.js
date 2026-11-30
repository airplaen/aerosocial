// P2P voice/video calls (1:1) for AeroSocial.
//
// Media flows directly between the two browsers via WebRTC
// (RTCPeerConnection + Google STUN). The server only relays the
// signaling messages over this module's own WebSocket connection
// (call:invite / accept / offer / answer / ice / end ...), using the
// same token as the main app. Started from the profile view's call
// buttons (window.AeroCalls.start(user, "audio" | "video")).
(function () {
  var TOKEN_KEY = "aerosocial_token";
  var token = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch (e) { /* ignore */ }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // ---- tiny toast (app.js has its own; this module stays standalone) ----
  function toast(message) {
    var el = document.createElement("div");
    el.className = "call-toast";
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(function () { el.classList.add("show"); }, 10);
    setTimeout(function () {
      el.classList.remove("show");
      setTimeout(function () { el.remove(); }, 300);
    }, 3400);
  }

  // ---- overlay DOM ----
  var overlay = document.createElement("div");
  overlay.id = "call-overlay";
  overlay.hidden = true;
  overlay.innerHTML =
    '<div class="call-card">' +
      '<div class="call-media">' +
        '<video id="call-remote-video" autoplay playsinline></video>' +
        '<div class="call-avatar-wrap" id="call-avatar-wrap">' +
          '<img id="call-peer-avatar" alt="" hidden />' +
          '<div class="call-peer-initial" id="call-peer-initial">?</div>' +
        "</div>" +
        '<video id="call-local-video" autoplay playsinline muted hidden></video>' +
      "</div>" +
      '<div class="call-peer-name" id="call-peer-name"></div>' +
      '<div class="call-peer-sub" id="call-peer-sub"></div>' +
      '<div class="call-status" id="call-status"></div>' +
      '<div class="call-controls" id="call-controls-incoming" hidden>' +
        '<button type="button" class="call-btn call-btn-reject" id="call-reject" title="拒否"><span class="material-symbols-rounded">call_end</span></button>' +
        '<button type="button" class="call-btn call-btn-answer" id="call-answer" title="応答"><span class="material-symbols-rounded">call</span></button>' +
      "</div>" +
      '<div class="call-controls" id="call-controls-active" hidden>' +
        '<button type="button" class="call-btn" id="call-mic" title="マイク"><span class="material-symbols-rounded">mic</span></button>' +
        '<button type="button" class="call-btn" id="call-camera" title="カメラ"><span class="material-symbols-rounded">videocam</span></button>' +
        '<button type="button" class="call-btn call-btn-end" id="call-end" title="終了"><span class="material-symbols-rounded">call_end</span></button>' +
      "</div>" +
    "</div>";
  document.body.appendChild(overlay);

  var remoteVideo = overlay.querySelector("#call-remote-video");
  var localVideo = overlay.querySelector("#call-local-video");
  var avatarWrap = overlay.querySelector("#call-avatar-wrap");
  var peerAvatar = overlay.querySelector("#call-peer-avatar");
  var peerInitial = overlay.querySelector("#call-peer-initial");
  var peerNameEl = overlay.querySelector("#call-peer-name");
  var peerSubEl = overlay.querySelector("#call-peer-sub");
  var statusEl = overlay.querySelector("#call-status");
  var incomingControls = overlay.querySelector("#call-controls-incoming");
  var activeControls = overlay.querySelector("#call-controls-active");
  var micBtn = overlay.querySelector("#call-mic");
  var cameraBtn = overlay.querySelector("#call-camera");

  // ---- ringtone (soft WebAudio beeps; no audio assets needed) ----
  var audioCtx = null;
  var ringTimer = null;
  function beep(freq, delay, dur, gain) {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      var t0 = audioCtx.currentTime + delay;
      var osc = audioCtx.createOscillator();
      var g = audioCtx.createGain();
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(gain, t0 + 0.02);
      g.gain.setValueAtTime(gain, t0 + dur - 0.05);
      g.gain.linearRampToValueAtTime(0, t0 + dur);
      osc.connect(g).connect(audioCtx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    } catch (e) { /* audio is best-effort */ }
  }
  function startRing(kind) {
    stopRing();
    var ring = function () {
      if (kind === "in") {
        beep(440, 0, 0.35, 0.05);
        beep(480, 0.4, 0.35, 0.05);
        if (navigator.vibrate) navigator.vibrate(200);
      } else {
        beep(400, 0, 0.7, 0.025);
      }
    };
    ring();
    ringTimer = setInterval(ring, kind === "in" ? 2500 : 3500);
  }
  function stopRing() {
    if (ringTimer) clearInterval(ringTimer);
    ringTimer = null;
  }

  // ---- WebSocket (signaling) ----
  var ws = null;
  var wsBackoff = 1000;
  function wsConnect() {
    if (!token) return;
    var proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(proto + "//" + location.host + "/ws?token=" + encodeURIComponent(token));
    ws.onopen = function () { wsBackoff = 1000; };
    ws.onmessage = function (event) {
      var msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg && typeof msg.type === "string" && msg.type.indexOf("call:") === 0) {
        handleSignal(msg.type, msg.payload || {});
      }
    };
    ws.onclose = function () {
      ws = null;
      setTimeout(wsConnect, wsBackoff);
      wsBackoff = Math.min(wsBackoff * 2, 30000);
    };
    ws.onerror = function () { try { ws.close(); } catch (e) { /* ignore */ } };
  }
  function sendSignal(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  // ---- call state ----
  var call = null;
  // call = { id, peerId, peerName, peerCallsign, peerAvatarUrl, media,
  //          direction: "out"|"in", state, pc, localStream,
  //          pendingCandidates: [], pendingOffer, makingOffer,
  //          wantsOffer, timerInt, startedAt, noAnswerTimer, disconnectTimer }

  function setStatus(text) { statusEl.textContent = text; }

  function showOverlay() {
    peerNameEl.textContent = call.peerName || call.peerCallsign || "";
    peerSubEl.textContent = call.peerCallsign ? "@" + call.peerCallsign : "";
    if (call.peerAvatarUrl) {
      peerAvatar.src = call.peerAvatarUrl;
      peerAvatar.hidden = false;
      peerInitial.hidden = true;
    } else {
      peerAvatar.hidden = true;
      peerInitial.hidden = false;
      peerInitial.textContent = (call.peerName || call.peerCallsign || "?").slice(0, 1);
    }
    remoteVideo.hidden = true;
    avatarWrap.hidden = false;
    localVideo.hidden = true;
    incomingControls.hidden = call.state !== "incoming";
    activeControls.hidden = call.state === "incoming";
    overlay.hidden = false;
    updateControlStates();
  }

  function updateControlStates() {
    if (!call || !call.localStream) return;
    var audio = call.localStream.getAudioTracks()[0];
    var video = call.localStream.getVideoTracks()[0];
    micBtn.classList.toggle("off", !!(audio && !audio.enabled));
    micBtn.querySelector("span").textContent = audio && !audio.enabled ? "mic_off" : "mic";
    cameraBtn.classList.toggle("off", !video || !video.enabled);
    cameraBtn.querySelector("span").textContent = video && video.enabled ? "videocam" : "videocam_off";
    localVideo.hidden = !(video && video.enabled);
  }

  function createPeerConnection() {
    var pc = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ],
    });
    call.pc = pc;
    pc.onicecandidate = function (e) {
      if (e.candidate) {
        sendSignal({ type: "call:ice", to: call.peerId, callId: call.id, candidate: e.candidate });
      }
    };
    pc.ontrack = function (e) {
      if (e.streams && e.streams[0]) remoteVideo.srcObject = e.streams[0];
      if (e.track.kind === "video") {
        remoteVideo.hidden = false;
        avatarWrap.hidden = true;
      }
    };
    pc.onconnectionstatechange = function () {
      if (!call || call.pc !== pc) return;
      if (pc.connectionState === "connected") {
        call.state = "active";
        stopRing();
        clearTimeout(call.noAnswerTimer);
        startTimer();
      } else if (pc.connectionState === "failed") {
        finishCall("接続に失敗しました。", false);
      } else if (pc.connectionState === "disconnected") {
        call.disconnectTimer = setTimeout(function () {
          if (call && call.pc === pc && pc.connectionState !== "connected") {
            finishCall("接続が切れました。", false);
          }
        }, 5000);
      }
    };
    if (call.direction === "out") {
      pc.onnegotiationneeded = function () {
        if (call.state === "connecting" || call.state === "active") {
          makeOffer();
        } else {
          call.wantsOffer = true;
        }
      };
    }
    return pc;
  }

  function makeOffer() {
    if (!call || !call.pc || call.makingOffer) return;
    call.makingOffer = true;
    call.pc.createOffer().then(function (offer) {
      return call.pc.setLocalDescription(offer);
    }).then(function () {
      sendSignal({ type: "call:offer", to: call.peerId, callId: call.id, sdp: call.pc.localDescription });
    }).catch(function () { /* next negotiationneeded retries */ })
      .finally(function () { if (call) call.makingOffer = false; });
  }

  function flushCandidates() {
    if (!call || !call.pc || !call.pc.remoteDescription) return;
    var queued = call.pendingCandidates.splice(0);
    queued.forEach(function (c) {
      call.pc.addIceCandidate(c).catch(function () { /* stale candidate */ });
    });
  }

  function startTimer() {
    if (call.timerInt) return;
    call.startedAt = Date.now();
    var tick = function () {
      if (!call) return;
      var s = Math.floor((Date.now() - call.startedAt) / 1000);
      var mm = String(Math.floor(s / 60)).padStart(2, "0");
      var ss = String(s % 60).padStart(2, "0");
      setStatus("通話中 " + mm + ":" + ss);
    };
    tick();
    call.timerInt = setInterval(tick, 1000);
  }

  function cleanupCall() {
    if (!call) return;
    stopRing();
    clearTimeout(call.noAnswerTimer);
    clearTimeout(call.disconnectTimer);
    if (call.timerInt) clearInterval(call.timerInt);
    if (call.pc) { try { call.pc.close(); } catch (e) { /* ignore */ } }
    if (call.localStream) call.localStream.getTracks().forEach(function (t) { t.stop(); });
    call = null;
    remoteVideo.srcObject = null;
    localVideo.srcObject = null;
    overlay.hidden = true;
  }

  // Ends the call locally; optionally notifies the peer first.
  function finishCall(toastText, notify) {
    if (!call) return;
    if (notify) {
      var type = call.state === "incoming" ? "call:reject"
        : call.state === "outgoing" ? "call:cancel"
        : "call:end";
      sendSignal({ type: type, to: call.peerId, callId: call.id });
    }
    cleanupCall();
    if (toastText) toast(toastText);
  }

  function getMedia(withVideo) {
    return navigator.mediaDevices.getUserMedia({ audio: true, video: !!withVideo });
  }

  function attachLocalTracks() {
    call.localStream.getTracks().forEach(function (track) {
      call.pc.addTrack(track, call.localStream);
    });
    localVideo.srcObject = call.localStream;
    updateControlStates();
  }

  // ---- outgoing ----
  function startOutgoing(user, media) {
    if (!window.RTCPeerConnection || !navigator.mediaDevices) {
      toast("このブラウザは通話に対応していません。");
      return;
    }
    if (call) { toast("すでに通話中です。"); return; }
    if (!token) { toast("通話するにはログインしてください。"); return; }
    call = {
      id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)),
      peerId: user.id,
      peerName: user.name,
      peerCallsign: user.callsign,
      peerAvatarUrl: user.avatarUrl,
      media: media === "video" ? "video" : "audio",
      direction: "out",
      state: "outgoing",
      pc: null, localStream: null,
      pendingCandidates: [], pendingOffer: null,
      makingOffer: false, wantsOffer: false,
      timerInt: null, startedAt: 0, noAnswerTimer: null, disconnectTimer: null,
    };
    showOverlay();
    setStatus("カメラとマイクを準備中...");
    getMedia(call.media === "video").then(function (stream) {
      if (!call) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      call.localStream = stream;
      createPeerConnection();
      attachLocalTracks();
      sendSignal({ type: "call:invite", to: call.peerId, callId: call.id, media: call.media });
      setStatus((call.media === "video" ? "ビデオ通話" : "音声通話") + "で発信中...");
      startRing("out");
      call.noAnswerTimer = setTimeout(function () {
        finishCall("応答がありませんでした。", true);
      }, 45000);
      updateControlStates();
    }).catch(function () {
      cleanupCall();
      toast("マイク（とカメラ）の許可が必要です。ブラウザの設定を確認してください。");
    });
  }

  // ---- signaling ----
  function handleSignal(type, payload) {
    if (type === "call:incoming") {
      if (call) return; // already busy in this tab; server also guards
      call = {
        id: payload.callId,
        peerId: payload.from,
        peerName: payload.caller && payload.caller.name,
        peerCallsign: payload.caller && payload.caller.callsign,
        peerAvatarUrl: payload.caller && payload.caller.avatarUrl,
        media: payload.media === "video" ? "video" : "audio",
        direction: "in",
        state: "incoming",
        pc: null, localStream: null,
        pendingCandidates: [], pendingOffer: null,
        makingOffer: false, wantsOffer: false,
        timerInt: null, startedAt: 0, noAnswerTimer: null, disconnectTimer: null,
      };
      showOverlay();
      setStatus((call.media === "video" ? "ビデオ通話" : "音声通話") + "の着信");
      startRing("in");
      return;
    }

    if (type === "call:clear") {
      // Another tab handled (or ended) this call: only dismiss a ring.
      if (call && call.id === payload.callId && call.state === "incoming") cleanupCall();
      return;
    }

    if (!call || call.id !== payload.callId) {
      if (type === "call:unavailable") toast("相手はオフラインです。");
      return;
    }

    if (type === "call:unavailable") {
      setStatus("相手はオフラインです");
      var c1 = call; setTimeout(function () { if (call === c1) finishCall(null, false); }, 1600);
      stopRing();
    } else if (type === "call:busy") {
      setStatus("相手は通話中です");
      var c2 = call; setTimeout(function () { if (call === c2) finishCall(null, false); }, 1600);
      stopRing();
    } else if (type === "call:failed") {
      finishCall("通話を開始できませんでした。", false);
    } else if (type === "call:rejected") {
      finishCall("通話が拒否されました。", false);
    } else if (type === "call:cancelled") {
      finishCall(null, false);
    } else if (type === "call:ended") {
      finishCall(call.state === "active" || call.state === "connecting" ? "通話が終了しました。" : null, false);
    } else if (type === "call:accepted") {
      if (call.direction !== "out") return;
      call.state = "connecting";
      stopRing();
      clearTimeout(call.noAnswerTimer);
      setStatus("接続中...");
      if (call.wantsOffer) { call.wantsOffer = false; makeOffer(); }
    } else if (type === "call:offer") {
      if (call.direction !== "in") return;
      if (call.state === "incoming") { call.pendingOffer = payload.sdp; return; }
      acceptOffer(payload.sdp);
    } else if (type === "call:answer") {
      if (!call.pc) return;
      call.pc.setRemoteDescription(payload.sdp).then(flushCandidates).catch(function () { /* ignore */ });
    } else if (type === "call:ice") {
      if (!payload.candidate) return;
      if (call.pc && call.pc.remoteDescription) {
        call.pc.addIceCandidate(payload.candidate).catch(function () { /* stale */ });
      } else {
        call.pendingCandidates.push(payload.candidate);
      }
    } else if (type === "call:renegotiate") {
      // The callee added/removed a track and needs a fresh offer.
      if (call.direction === "out" && call.pc && (call.state === "connecting" || call.state === "active")) {
        makeOffer();
      }
    }
  }

  function acceptOffer(sdp) {
    if (!call || !call.pc) return;
    call.pc.setRemoteDescription(sdp).then(function () {
      flushCandidates();
      return call.pc.createAnswer();
    }).then(function (answer) {
      return call.pc.setLocalDescription(answer);
    }).then(function () {
      sendSignal({ type: "call:answer", to: call.peerId, callId: call.id, sdp: call.pc.localDescription });
    }).catch(function () { /* renegotiation retries */ });
  }

  // ---- controls ----
  overlay.querySelector("#call-answer").addEventListener("click", function () {
    if (!call || call.state !== "incoming") return;
    stopRing();
    call.state = "connecting";
    incomingControls.hidden = true;
    activeControls.hidden = false;
    setStatus("接続中...");
    getMedia(call.media === "video").then(function (stream) {
      if (!call) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      call.localStream = stream;
      createPeerConnection();
      attachLocalTracks();
      sendSignal({ type: "call:accept", to: call.peerId, callId: call.id });
      if (call.pendingOffer) {
        var sdp = call.pendingOffer;
        call.pendingOffer = null;
        acceptOffer(sdp);
      }
    }).catch(function () {
      finishCall("マイク（とカメラ）の許可が必要です。", true);
    });
  });

  overlay.querySelector("#call-reject").addEventListener("click", function () {
    finishCall(null, true);
  });
  overlay.querySelector("#call-end").addEventListener("click", function () {
    finishCall(null, true);
  });

  micBtn.addEventListener("click", function () {
    if (!call || !call.localStream) return;
    var track = call.localStream.getAudioTracks()[0];
    if (track) { track.enabled = !track.enabled; updateControlStates(); }
  });

  cameraBtn.addEventListener("click", function () {
    if (!call || !call.localStream) return;
    var track = call.localStream.getVideoTracks()[0];
    if (track) {
      track.enabled = !track.enabled;
      updateControlStates();
      return;
    }
    // No camera track yet (audio call): add one and renegotiate.
    navigator.mediaDevices.getUserMedia({ video: true }).then(function (stream) {
      if (!call) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      var videoTrack = stream.getVideoTracks()[0];
      call.localStream.addTrack(videoTrack);
      call.pc.addTrack(videoTrack, call.localStream);
      localVideo.srcObject = call.localStream;
      updateControlStates();
      if (call.direction === "in") {
        sendSignal({ type: "call:renegotiate", to: call.peerId, callId: call.id });
      }
      // Outgoing side renegotiates via onnegotiationneeded.
    }).catch(function () {
      toast("カメラを使えませんでした。");
    });
  });

  window.AeroCalls = {
    start: function (user, media) {
      if (!user || !user.id) return;
      startOutgoing(user, media);
    },
  };

  if (token) wsConnect();
})();
