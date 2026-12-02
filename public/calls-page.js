// Calls page (/calls.html): renders the contact list from
// /api/calls/contacts and hands call starts to calls.js
// (window.AeroCalls), which also provides the incoming-call overlay
// on this page. Online status refreshes every 30s while visible.
(function () {
  var TOKEN_KEY = "aerosocial_token";
  var token = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch (e) { /* ignore */ }

  var statusEl = document.getElementById("cp-status");
  var listEl = document.getElementById("cp-list");
  var loginEl = document.getElementById("cp-login");

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function avatarHtml(u, size) {
    var style = size ? "width:" + size + "px;height:" + size + "px;" : "";
    if (u.avatarUrl) {
      return '<img class="avatar" style="' + style + '" src="' + escapeHtml(u.avatarUrl) + '" alt="" />';
    }
    var hue = Number.isFinite(u.hue) ? u.hue : 200;
    var initial = (u.name || u.callsign || "?").trim().charAt(0).toUpperCase();
    return '<div class="avatar avatar-fallback" style="' + style + "background:hsl(" + hue + ' 70% 55%)">' + escapeHtml(initial) + "</div>";
  }

  function render(contacts) {
    if (!contacts.length) {
      listEl.innerHTML = '<div class="cp-empty">通話できるユーザーがまだいません。ユーザーをフォローするとここに表示されます。</div>';
      listEl.hidden = false;
      statusEl.textContent = "";
      return;
    }
    var byCallsign = new Map(contacts.map(function (u) { return [u.callsign, u]; }));
    listEl.innerHTML = contacts.map(function (u) {
      return '<div class="call-contact-row" data-callsign="' + escapeHtml(u.callsign) + '">' +
        avatarHtml(u, 40) +
        '<div class="call-contact-info">' +
          '<div class="call-contact-name">' + escapeHtml(u.name) + "</div>" +
          '<div class="call-contact-sub">@' + escapeHtml(u.callsign) + "</div>" +
        "</div>" +
        '<span class="call-online ' + (u.online ? "on" : "") + '"><span class="call-online-dot"></span>' + (u.online ? "オンライン" : "オフライン") + "</span>" +
        '<div class="call-contact-actions">' +
          '<button type="button" class="icon-btn" data-call="audio" title="音声通話"><span class="material-symbols-rounded" aria-hidden="true">call</span></button>' +
          '<button type="button" class="icon-btn" data-call="video" title="ビデオ通話"><span class="material-symbols-rounded" aria-hidden="true">videocam</span></button>' +
        "</div>" +
      "</div>";
    }).join("");
    listEl.hidden = false;
    statusEl.textContent = "";
    listEl.querySelectorAll("[data-call]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var row = btn.closest(".call-contact-row");
        var user = byCallsign.get(row.getAttribute("data-callsign"));
        if (window.AeroCalls) window.AeroCalls.start(user, btn.getAttribute("data-call"));
      });
    });
  }

  function load() {
    if (!token) {
      statusEl.textContent = "";
      listEl.hidden = true;
      loginEl.hidden = false;
      return;
    }
    fetch("/api/calls/contacts", { headers: { Authorization: "Bearer " + token } })
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (data) {
          if (!res.ok) throw new Error((data && data.error) || "読み込みに失敗しました。");
          return data;
        });
      })
      .then(function (data) { render(data.contacts || []); })
      .catch(function (err) {
        statusEl.textContent = err.message;
        statusEl.classList.add("error");
      });
  }

  document.getElementById("cp-refresh").addEventListener("click", load);
  load();
  setInterval(function () {
    if (!document.hidden) load();
  }, 30000);
})();
