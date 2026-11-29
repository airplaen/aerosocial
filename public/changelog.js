// Changelog page (/changelog.html): renders the public update history
// from /api/changelog and, when the visitor is logged in as an admin
// (same localStorage token as the main app), offers add/edit/delete
// controls. All writes are re-checked server-side by requireAdmin.
(function () {
  var TOKEN_KEY = "aerosocial_token";
  var token = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch (e) { /* private mode etc. */ }
  var isAdmin = false;
  var editingId = null;

  var entriesEl = document.getElementById("entries");
  var listStatus = document.getElementById("list-status");
  var adminBar = document.getElementById("admin-bar");
  var editor = document.getElementById("editor");
  var editorStatus = document.getElementById("editor-status");

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function api(path, options) {
    options = options || {};
    var headers = options.headers || {};
    if (options.body && typeof options.body === "string") headers["Content-Type"] = "application/json";
    if (token) headers["Authorization"] = "Bearer " + token;
    return fetch(path, Object.assign({}, options, { headers: headers })).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ("エラーが発生しました (" + res.status + ")"));
        return data;
      });
    });
  }

  function render(entries) {
    if (!entries.length) {
      entriesEl.innerHTML = "";
      listStatus.textContent = "まだ更新履歴がありません。";
      return;
    }
    listStatus.textContent = "";
    entriesEl.innerHTML = entries.map(function (e) {
      return '<article class="cl-entry" data-id="' + escapeHtml(e.id) + '">' +
        '<div class="cl-entry-head">' +
          '<span class="cl-date">' + escapeHtml(e.date) + "</span>" +
          '<span class="cl-tag cl-tag-' + escapeHtml(e.tag) + '">' + escapeHtml(e.tag) + "</span>" +
        "</div>" +
        "<h2>" + escapeHtml(e.title) + "</h2>" +
        (e.body ? '<div class="cl-body">' + escapeHtml(e.body) + "</div>" : "") +
        (isAdmin
          ? '<div class="cl-entry-actions">' +
              '<button type="button" class="btn btn-ghost" data-act="edit">編集</button>' +
              '<button type="button" class="btn btn-ghost" data-act="delete">削除</button>' +
            "</div>"
          : "") +
      "</article>";
    }).join("");

    if (isAdmin) {
      entriesEl.querySelectorAll(".cl-entry").forEach(function (card) {
        var id = card.getAttribute("data-id");
        var entry = entries.find(function (e) { return e.id === id; });
        card.querySelector('[data-act="edit"]').addEventListener("click", function () { openEditor(entry); });
        card.querySelector('[data-act="delete"]').addEventListener("click", function () { removeEntry(entry); });
      });
    }
  }

  function load() {
    return api("/api/changelog").then(function (data) {
      render(data.entries || []);
    }).catch(function (err) {
      listStatus.textContent = err.message;
      listStatus.classList.add("error");
    });
  }

  function todayStr() {
    var d = new Date();
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function openEditor(entry) {
    editingId = entry ? entry.id : null;
    document.getElementById("ed-date").value = entry ? entry.date : todayStr();
    document.getElementById("ed-tag").value = entry ? entry.tag : "お知らせ";
    document.getElementById("ed-title").value = entry ? entry.title : "";
    document.getElementById("ed-body").value = entry ? entry.body : "";
    editorStatus.textContent = "";
    editor.hidden = false;
    editor.scrollIntoView({ block: "nearest" });
    document.getElementById("ed-title").focus();
  }

  function closeEditor() {
    editingId = null;
    editor.hidden = true;
  }

  function removeEntry(entry) {
    if (!window.confirm("この更新履歴を削除しますか？\n" + entry.date + "「" + entry.title + "」")) return;
    api("/api/changelog/" + encodeURIComponent(entry.id), { method: "DELETE" })
      .then(load)
      .catch(function (err) { window.alert(err.message); });
  }

  editor.addEventListener("submit", function (e) {
    e.preventDefault();
    var payload = {
      date: document.getElementById("ed-date").value,
      tag: document.getElementById("ed-tag").value,
      title: document.getElementById("ed-title").value,
      body: document.getElementById("ed-body").value,
    };
    var saveBtn = document.getElementById("editor-save");
    saveBtn.disabled = true;
    editorStatus.textContent = "保存中...";
    var req = editingId
      ? api("/api/changelog/" + encodeURIComponent(editingId), { method: "PUT", body: JSON.stringify(payload) })
      : api("/api/changelog", { method: "POST", body: JSON.stringify(payload) });
    req.then(function () {
      closeEditor();
      return load();
    }).catch(function (err) {
      editorStatus.textContent = err.message;
      editorStatus.classList.add("error");
    }).finally(function () {
      saveBtn.disabled = false;
    });
  });

  document.getElementById("editor-cancel").addEventListener("click", closeEditor);
  document.getElementById("add-btn").addEventListener("click", function () { openEditor(null); });

  // Admin check: only a 200 from /api/admin/me turns on the editing UI.
  function init() {
    if (!token) { load(); return; }
    api("/api/admin/me").then(function () {
      isAdmin = true;
      adminBar.hidden = false;
    }).catch(function () {
      isAdmin = false;
    }).finally(load);
  }

  init();
})();
