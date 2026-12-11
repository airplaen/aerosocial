// Custom video player for post videos (replaces the browser's native
// controls). Standalone module like stories.js / calls.js: a
// MutationObserver finds every <video class="post-video"> the app
// renders (feed, post detail) and wraps it with our own controls —
// play/pause, seek bar with buffered indicator, time, volume,
// playback speed, PiP and fullscreen. Flat solid styling, no
// gradients, squared corners to match the rest of the UI.
(function () {
  var players = new Set();

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    var mm = h > 0 ? String(m).padStart(2, "0") : String(m);
    var ss = String(s).padStart(2, "0");
    return (h > 0 ? h + ":" : "") + mm + ":" + ss;
  }

  function icon(name) {
    return '<span class="material-symbols-rounded" aria-hidden="true">' + name + "</span>";
  }

  function enhance(video) {
    if (video.dataset.vp) return;
    video.dataset.vp = "1";
    video.removeAttribute("controls");

    var wrap = document.createElement("div");
    wrap.className = "vp-wrap";
    wrap.tabIndex = 0;
    video.parentNode.insertBefore(wrap, video);
    wrap.appendChild(video);

    var ui = document.createElement("div");
    ui.className = "vp-ui";
    ui.innerHTML =
      '<button type="button" class="vp-center" title="再生">' + icon("play_arrow") + "</button>" +
      '<div class="vp-spinner" hidden></div>' +
      '<div class="vp-seek-flash vp-seek-flash-left" hidden>' + icon("replay_10") + "<span>10秒</span></div>" +
      '<div class="vp-seek-flash vp-seek-flash-right" hidden>' + icon("forward_10") + "<span>10秒</span></div>" +
      '<div class="vp-bar">' +
        '<button type="button" class="vp-btn vp-play" title="再生 / 一時停止">' + icon("play_arrow") + "</button>" +
        '<span class="vp-time"><span class="vp-current">0:00</span> / <span class="vp-duration">0:00</span></span>' +
        '<div class="vp-seek" role="slider" aria-label="シーク">' +
          '<div class="vp-seek-track">' +
            '<div class="vp-buffered"></div>' +
            '<div class="vp-played"></div>' +
            '<div class="vp-thumb"></div>' +
          "</div>" +
        "</div>" +
        '<button type="button" class="vp-btn vp-mute" title="ミュート">' + icon("volume_up") + "</button>" +
        '<input type="range" class="vp-volume" min="0" max="100" value="100" aria-label="音量" />' +
        '<button type="button" class="vp-btn vp-speed" title="再生速度">1x</button>' +
        (document.pictureInPictureEnabled
          ? '<button type="button" class="vp-btn vp-pip" title="ピクチャーインピクチャー">' + icon("picture_in_picture_alt") + "</button>"
          : "") +
        '<button type="button" class="vp-btn vp-full" title="全画面">' + icon("fullscreen") + "</button>" +
      "</div>";
    wrap.appendChild(ui);

    var centerBtn = ui.querySelector(".vp-center");
    var spinner = ui.querySelector(".vp-spinner");
    var bar = ui.querySelector(".vp-bar");
    var playBtn = ui.querySelector(".vp-play");
    var currentEl = ui.querySelector(".vp-current");
    var durationEl = ui.querySelector(".vp-duration");
    var seek = ui.querySelector(".vp-seek");
    var bufferedEl = ui.querySelector(".vp-buffered");
    var playedEl = ui.querySelector(".vp-played");
    var thumbEl = ui.querySelector(".vp-thumb");
    var muteBtn = ui.querySelector(".vp-mute");
    var volumeEl = ui.querySelector(".vp-volume");
    var speedBtn = ui.querySelector(".vp-speed");
    var pipBtn = ui.querySelector(".vp-pip");
    var fullBtn = ui.querySelector(".vp-full");
    var flashLeft = ui.querySelector(".vp-seek-flash-left");
    var flashRight = ui.querySelector(".vp-seek-flash-right");

    var player = { video: video, wrap: wrap };
    players.add(player);

    var hideTimer = null;
    var scrubbing = false;
    var lastVolume = 1;

    function showControls() {
      wrap.classList.remove("vp-hide-controls");
      clearTimeout(hideTimer);
      if (!video.paused) {
        hideTimer = setTimeout(function () {
          wrap.classList.add("vp-hide-controls");
        }, 2500);
      }
    }

    function updatePlayState() {
      var playing = !video.paused && !video.ended;
      playBtn.innerHTML = icon(playing ? "pause" : "play_arrow");
      centerBtn.hidden = playing;
      showControls();
    }

    function updateProgress() {
      var dur = video.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;
      var ratio = Math.min(1, Math.max(0, video.currentTime / dur));
      if (!scrubbing) {
        playedEl.style.width = ratio * 100 + "%";
        thumbEl.style.left = ratio * 100 + "%";
        currentEl.textContent = fmtTime(video.currentTime);
      }
      if (video.buffered.length) {
        var end = video.buffered.end(video.buffered.length - 1);
        bufferedEl.style.width = Math.min(100, (end / dur) * 100) + "%";
      }
    }

    function togglePlay() {
      if (video.paused || video.ended) {
        players.forEach(function (p) {
          if (!p.video.isConnected) { players.delete(p); return; }
          if (p.video !== video && !p.video.paused) p.video.pause();
        });
        video.play().catch(function () { /* interrupted */ });
      } else {
        video.pause();
      }
    }

    function seekBy(delta) {
      var dur = video.duration;
      if (!Number.isFinite(dur)) return;
      video.currentTime = Math.min(dur, Math.max(0, video.currentTime + delta));
      updateProgress();
      var flash = delta < 0 ? flashLeft : flashRight;
      flash.hidden = false;
      clearTimeout(flash._timer);
      flash._timer = setTimeout(function () { flash.hidden = true; }, 450);
    }

    function toggleFullscreen() {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(function () { /* ignore */ });
      } else if (wrap.requestFullscreen) {
        wrap.requestFullscreen().catch(function () { /* ignore */ });
      } else if (video.webkitEnterFullscreen) {
        video.webkitEnterFullscreen();
      }
    }

    // --- video events ---
    video.addEventListener("play", updatePlayState);
    video.addEventListener("pause", updatePlayState);
    video.addEventListener("ended", updatePlayState);
    video.addEventListener("timeupdate", updateProgress);
    video.addEventListener("progress", updateProgress);
    video.addEventListener("loadedmetadata", function () {
      durationEl.textContent = fmtTime(video.duration);
      updateProgress();
    });
    video.addEventListener("waiting", function () { spinner.hidden = false; });
    video.addEventListener("playing", function () { spinner.hidden = true; });
    video.addEventListener("canplay", function () { spinner.hidden = true; });
    video.addEventListener("volumechange", function () {
      var muted = video.muted || video.volume === 0;
      muteBtn.innerHTML = icon(muted ? "volume_off" : video.volume < 0.5 ? "volume_down" : "volume_up");
      volumeEl.value = String(Math.round((video.muted ? 0 : video.volume) * 100));
    });

    // Pause when scrolled out of view (feed behaviour).
    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting && !video.paused) video.pause();
        });
      }, { threshold: 0.2 });
      io.observe(wrap);
    }

    // --- click / double-click on the video area ---
    var clickTimer = null;
    var lastClickAt = 0;
    video.addEventListener("click", function (e) {
      var now = Date.now();
      var rect = wrap.getBoundingClientRect();
      var relX = (e.clientX - rect.left) / rect.width;
      if (now - lastClickAt < 300) {
        // double click / double tap
        clearTimeout(clickTimer);
        clickTimer = null;
        lastClickAt = 0;
        if (relX < 0.35) seekBy(-10);
        else if (relX > 0.65) seekBy(10);
        else toggleFullscreen();
        showControls();
        return;
      }
      lastClickAt = now;
      clickTimer = setTimeout(function () {
        clickTimer = null;
        togglePlay();
      }, 280);
    });

    wrap.addEventListener("mousemove", showControls);
    wrap.addEventListener("touchstart", showControls, { passive: true });

    centerBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      togglePlay();
    });
    playBtn.addEventListener("click", togglePlay);

    // --- seek bar (click + drag) ---
    function seekRatioFromEvent(e) {
      var rect = seek.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    }
    function paintScrub(ratio) {
      playedEl.style.width = ratio * 100 + "%";
      thumbEl.style.left = ratio * 100 + "%";
      if (Number.isFinite(video.duration)) {
        currentEl.textContent = fmtTime(ratio * video.duration);
      }
    }
    seek.addEventListener("pointerdown", function (e) {
      if (!Number.isFinite(video.duration)) return;
      scrubbing = true;
      seek.setPointerCapture(e.pointerId);
      paintScrub(seekRatioFromEvent(e));
      showControls();
      e.preventDefault();
    });
    seek.addEventListener("pointermove", function (e) {
      if (!scrubbing) return;
      paintScrub(seekRatioFromEvent(e));
    });
    function endScrub(e) {
      if (!scrubbing) return;
      scrubbing = false;
      if (Number.isFinite(video.duration)) {
        video.currentTime = seekRatioFromEvent(e) * video.duration;
      }
      updateProgress();
      showControls();
    }
    seek.addEventListener("pointerup", endScrub);
    seek.addEventListener("pointercancel", endScrub);

    // --- volume / speed / PiP / fullscreen ---
    muteBtn.addEventListener("click", function () {
      if (video.muted || video.volume === 0) {
        video.muted = false;
        video.volume = lastVolume || 1;
      } else {
        lastVolume = video.volume;
        video.muted = true;
      }
    });
    volumeEl.addEventListener("input", function () {
      var v = Number(volumeEl.value) / 100;
      video.volume = v;
      video.muted = v === 0;
      if (v > 0) lastVolume = v;
    });

    var speeds = [1, 1.25, 1.5, 2, 0.5];
    var speedIndex = 0;
    speedBtn.addEventListener("click", function () {
      speedIndex = (speedIndex + 1) % speeds.length;
      video.playbackRate = speeds[speedIndex];
      speedBtn.textContent = speeds[speedIndex] + "x";
      showControls();
    });

    if (pipBtn) {
      pipBtn.addEventListener("click", function () {
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture().catch(function () { /* ignore */ });
        } else {
          video.requestPictureInPicture().catch(function () { /* ignore */ });
        }
      });
    }
    fullBtn.addEventListener("click", toggleFullscreen);
    document.addEventListener("fullscreenchange", function () {
      fullBtn.innerHTML = icon(document.fullscreenElement === wrap ? "fullscreen_exit" : "fullscreen");
    });

    // --- keyboard (when the player is focused) ---
    wrap.addEventListener("keydown", function (e) {
      if (e.key === " " || e.key === "k") { togglePlay(); e.preventDefault(); }
      else if (e.key === "ArrowRight") seekBy(5);
      else if (e.key === "ArrowLeft") seekBy(-5);
      else if (e.key === "ArrowUp") { video.volume = Math.min(1, video.volume + 0.1); video.muted = false; e.preventDefault(); }
      else if (e.key === "ArrowDown") { video.volume = Math.max(0, video.volume - 0.1); e.preventDefault(); }
      else if (e.key === "m") muteBtn.click();
      else if (e.key === "f") toggleFullscreen();
    });

    updatePlayState();
    if (Number.isFinite(video.duration)) durationEl.textContent = fmtTime(video.duration);
  }

  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches && root.matches("video.post-video")) enhance(root);
    root.querySelectorAll && root.querySelectorAll("video.post-video").forEach(enhance);
  }

  scan(document.body);
  new MutationObserver(function (mutations) {
    mutations.forEach(function (m) {
      m.addedNodes.forEach(scan);
    });
  }).observe(document.body, { childList: true, subtree: true });
})();
