(() => {
  if (globalThis.__autoNextTabLoaded) return;
  globalThis.__autoNextTabLoaded = true;
  const DEFAULTS = {
    enabled: true,
    autoFullscreen: true,
    countdownSeconds: 5,  // grace period before the tab closes
    minDuration: 5,       // ignore tiny clips / GIF-style videos (seconds)
    minDurationEnabled: true,
    rightClickToSkip: false,
    rightClickFastForward: false,
    rightClickFastForwardSpeed: 2,
  };
  const FAST_FORWARD_SPEEDS = [1.5, 2, 3, 4];
  const IS_TOP = window === window.top;

  let settings = { ...DEFAULTS };
  let lastRightClickAt = 0;

  function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function applySettings(stored) {
    settings = {
      enabled: stored.enabled !== false,
      autoFullscreen: stored.autoFullscreen !== false,
      countdownSeconds: clampNumber(
        stored.countdownSeconds, 1, 60, DEFAULTS.countdownSeconds
      ),
      minDuration: clampNumber(
        stored.minDuration, 0, 120, DEFAULTS.minDuration
      ),
      minDurationEnabled: stored.minDurationEnabled !== false,
      rightClickToSkip: stored.rightClickToSkip === true,
      rightClickFastForward: stored.rightClickFastForward === true,
      rightClickFastForwardSpeed: normalizeFastForwardSpeed(
        stored.rightClickFastForwardSpeed
      ),
    };
  }

  function normalizeFastForwardSpeed(value) {
    const speed = Number(value);
    return FAST_FORWARD_SPEEDS.includes(speed)
      ? speed
      : DEFAULTS.rightClickFastForwardSpeed;
  }

  // Load settings and stay in sync with the popup (live, no refresh needed).
  function refreshSettings() {
    try {
      chrome.storage.local.get(DEFAULTS).then(applySettings).catch(() => {});
    } catch (_) {
      // Extension context invalidated after reload.
    }
  }
  refreshSettings();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (
        "enabled" in changes ||
        "autoFullscreen" in changes ||
        "countdownSeconds" in changes ||
        "minDuration" in changes ||
        "minDurationEnabled" in changes ||
        "rightClickToSkip" in changes ||
        "rightClickFastForward" in changes ||
        "rightClickFastForwardSpeed" in changes
      ) {
        refreshSettings();
        if (
          "enabled" in changes ||
          "rightClickToSkip" in changes ||
          "rightClickFastForward" in changes ||
          "rightClickFastForwardSpeed" in changes
        ) {
          cancelRightClickGesture();
        }
        if (changes.autoFullscreen && changes.autoFullscreen.newValue === false) {
          disarmFallback();
          clearPseudoFullscreen();
          send({ type: "exit-fullscreen-window" });
        }
      }
    });
  } catch (_) {
    // Extension context invalidated after reload.
  }

  // sendMessage can throw synchronously ("Extension context invalidated")
  // after the extension is reloaded, so guard both paths and log failures.
  function send(msg, tries = 3) {
    try {
      chrome.runtime.sendMessage(msg).catch((e) => {
        console.warn("Auto Next Tab: message failed", e);
        if (tries > 1) setTimeout(() => send(msg, tries - 1), 300);
      });
    } catch (e) {
      console.warn("Auto Next Tab: extension reloaded - refresh this tab", e);
    }
  }

  // "ended" doesn't bubble, so listen in the capture phase on the document.
  document.addEventListener(
    "ended",
    (e) => {
      const v = e.target;
      if (!(v instanceof HTMLVideoElement)) return;
      if (
        v.loop ||
        !isFinite(v.duration) ||
        (settings.minDurationEnabled && v.duration < settings.minDuration)
      ) return;
      if (document.querySelector(".html5-video-player.ad-showing")) return; // YouTube ads
      send({ type: "video-ended" });
    },
    true
  );

  function isVideoTarget(target) {
    return target instanceof Element &&
      target.closest("video, .html5-video-player, #movie_player") !== null;
  }

  function videoForTarget(target) {
    if (!(target instanceof Element)) return null;
    if (target instanceof HTMLVideoElement) return target;

    const player = target.closest(".html5-video-player, #movie_player");
    if (!player) return null;

    const area = (video) => {
      const rect = video.getBoundingClientRect();
      return rect.width * rect.height;
    };
    return [...player.querySelectorAll("video")].sort(
      (a, b) => area(b) - area(a)
    )[0] || null;
  }

  let rightClickHoldTimer = null;
  let rightClickPress = null;
  let fastForwardVideo = null;
  let fastForwardPreviousRate = null;

  function stopRightClickFastForward() {
    if (!fastForwardVideo) return;
    fastForwardVideo.playbackRate = fastForwardPreviousRate;
    fastForwardVideo = null;
    fastForwardPreviousRate = null;
  }

  function clearRightClickHoldTimer() {
    if (rightClickHoldTimer === null) return;
    clearTimeout(rightClickHoldTimer);
    rightClickHoldTimer = null;
  }

  function cancelRightClickGesture() {
    clearRightClickHoldTimer();
    rightClickPress = null;
    lastRightClickAt = 0;
    stopRightClickFastForward();
  }

  document.addEventListener(
    "contextmenu",
    (event) => {
      if (
        settings.enabled &&
        (settings.rightClickToSkip || settings.rightClickFastForward) &&
        event.button === 2 &&
        isVideoTarget(event.target)
      ) {
        event.preventDefault();
      }
    },
    true
  );

  document.addEventListener(
    "mousedown",
    (event) => {
      if (event.button !== 2) {
        lastRightClickAt = 0;
        return;
      }

      if (
        !settings.enabled ||
        (!settings.rightClickToSkip && !settings.rightClickFastForward) ||
        !isVideoTarget(event.target)
      ) {
        cancelRightClickGesture();
        return;
      }

      const video = videoForTarget(event.target);
      if (!video) {
        cancelRightClickGesture();
        return;
      }

      clearRightClickHoldTimer();
      rightClickPress = { video, fastForwardStarted: false };
      if (settings.rightClickFastForward) {
        rightClickHoldTimer = setTimeout(() => {
          rightClickHoldTimer = null;
          if (
            !rightClickPress ||
            !rightClickPress.video.isConnected ||
            !settings.enabled ||
            !settings.rightClickFastForward
          ) return;

          fastForwardVideo = rightClickPress.video;
          fastForwardPreviousRate = fastForwardVideo.playbackRate;
          fastForwardVideo.playbackRate = settings.rightClickFastForwardSpeed;
          rightClickPress.fastForwardStarted = true;
          lastRightClickAt = 0;
        }, 250);
      }
    },
    true
  );

  document.addEventListener(
    "mouseup",
    (event) => {
      if (event.button !== 2 || !rightClickPress) return;

      clearRightClickHoldTimer();
      const press = rightClickPress;
      rightClickPress = null;
      if (press.fastForwardStarted) {
        stopRightClickFastForward();
        lastRightClickAt = 0;
        return;
      }

      if (!settings.enabled || !settings.rightClickToSkip) {
        lastRightClickAt = 0;
        return;
      }

      const now = Date.now();
      if (now - lastRightClickAt <= 500) {
        lastRightClickAt = 0;
        send({ type: "skip-to-next" });
      } else {
        lastRightClickAt = now;
      }
    },
    true
  );
  window.addEventListener("blur", cancelRightClickGesture);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelRightClickGesture();
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "play-video") tryPlay(0);
    else if (IS_TOP && msg.type === "start-countdown") startCountdown();
  });

  // ---------- countdown popup (top frame only) ----------
  let host = null;
  let timer = null;

  function startCountdown() {
    if (host) return; // already counting down
    const seconds = settings.countdownSeconds;
    const end = Date.now() + seconds * 1000;

    host = document.createElement("div");
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        .box {
          position: fixed; right: 30px; bottom: 30px; z-index: 2147483647;
          display: flex; align-items: center; gap: 21px;
          padding: 18px 24px; border-radius: 15px;
          background: rgba(18,23,19,.94); color: #eef2ec;
          font: 21px/1.3 system-ui, sans-serif;
          border: 1px solid rgba(169,179,168,.25);
          box-shadow: 0 4px 16px rgba(0,0,0,.4);
        }
        b { display: inline-block; min-width: 1ch; text-align: center; font-size: 24px; color: #e5b45c; }
        button {
          border: 0; border-radius: 9px; padding: 9px 21px; cursor: pointer;
          background: #e53935; color: #fff; font: inherit; font-weight: 600;
        }
        button:hover { background: #c62828; }
      </style>
      <div class="box">
        <span>Video ended. Closing tab in <b>${seconds}</b>s</span>
        <button type="button">Abort</button>
      </div>`;
    const num = root.querySelector("b");
    root.querySelector("button").addEventListener("click", cancelCountdown);

    // If a player is fullscreen (native or emulated), only elements inside
    // it are visible.
    const fs = document.fullscreenElement;
    const parent = fs
      ? (fs.tagName !== "VIDEO" ? fs : document.documentElement)
      : (pseudoFullscreenEl && pseudoFullscreenEl.tagName !== "VIDEO"
          ? pseudoFullscreenEl
          : document.documentElement);
    parent.appendChild(host);

    timer = setInterval(() => {
      const left = Math.ceil((end - Date.now()) / 1000);
      if (left <= 0) {
        cancelCountdown();
        disarmFallback();
        clearPseudoFullscreen();
        // A fullscreen tab can't be switched away from; leave fullscreen first.
        const leave = document.fullscreenElement
          ? document.exitFullscreen().catch(() => {})
          : Promise.resolve();
        leave.then(() => setTimeout(() => send({ type: "countdown-done" }), 150));
      } else {
        num.textContent = left;
      }
    }, 250);
  }

  function cancelCountdown() {
    clearInterval(timer);
    timer = null;
    if (host) host.remove();
    host = null;
  }

  // ---------- auto fullscreen ----------
  let disarmFullscreenFallback = null;
  let pseudoFullscreenEl = null;
  const PSEUDO_ATTR = "data-ant-fullscreen";

  function disarmFallback() {
    if (disarmFullscreenFallback) {
      disarmFullscreenFallback();
      disarmFullscreenFallback = null;
    }
  }

  // Prefer a player container so the countdown popup stays visible in
  // fullscreen; fall back to the video element itself.
  function fullscreenTarget(video) {
    return video.closest(".html5-video-player, #movie_player") || video;
  }

  // Chromium only allows native element fullscreen after a user gesture.
  // Until one happens, emulate it with CSS now that the window is fullscreen.
  function ensurePseudoStyle() {
    if (document.getElementById("ant-pseudo-fullscreen-style")) return;
    const style = document.createElement("style");
    style.id = "ant-pseudo-fullscreen-style";
    style.textContent = `
      [${PSEUDO_ATTR}] {
        position: fixed !important; inset: 0 !important;
        width: 100vw !important; height: 100vh !important;
        min-width: 0 !important; min-height: 0 !important;
        max-width: none !important; max-height: none !important;
        margin: 0 !important; transform: none !important;
        object-fit: contain !important; background: #000 !important;
        z-index: 2147483646 !important;
      }
      [${PSEUDO_ATTR}] video {
        position: fixed !important; inset: 0 !important;
        width: 100vw !important; height: 100vh !important;
        min-width: 0 !important; min-height: 0 !important;
        max-width: none !important; max-height: none !important;
        margin: 0 !important; transform: none !important;
        object-fit: contain !important; background: #000 !important;
        z-index: auto !important;
      }`;
    (document.head || document.documentElement).appendChild(style);
  }

  function onPseudoKeydown(e) {
    if (e.key !== "Escape") return;
    clearPseudoFullscreen();
    disarmFallback();
    send({ type: "exit-fullscreen-window" });
  }

  function setPseudoFullscreen(video) {
    const target = fullscreenTarget(video);
    if (!target || !target.isConnected) return;
    clearPseudoFullscreen();
    ensurePseudoStyle();
    target.setAttribute(PSEUDO_ATTR, "1");
    pseudoFullscreenEl = target;
    document.addEventListener("keydown", onPseudoKeydown, true);
  }

  function clearPseudoFullscreen() {
    if (pseudoFullscreenEl) {
      pseudoFullscreenEl.removeAttribute(PSEUDO_ATTR);
      pseudoFullscreenEl = null;
    }
    document.removeEventListener("keydown", onPseudoKeydown, true);
  }

  // requestFullscreen() needs transient user activation. If the immediate
  // attempt is rejected, retry on the first real click/key press in this tab.
  function armFullscreenFallback(video) {
    disarmFallback();
    const onGesture = (e) => {
      if (e && e.type === "keydown" && e.key === "Escape") return;
      disarmFallback();
      if (!video.isConnected || document.fullscreenElement) return;
      try {
        Promise.resolve(
          fullscreenTarget(video).requestFullscreen({ navigationUI: "hide" })
        )
          .then(() => {
            if (document.fullscreenElement) clearPseudoFullscreen();
          })
          .catch((e) => console.warn("Auto Next Tab: fullscreen failed", e));
      } catch (e) {
        console.warn("Auto Next Tab: fullscreen failed", e);
      }
    };
    document.addEventListener("pointerdown", onGesture, true);
    document.addEventListener("keydown", onGesture, true);
    disarmFullscreenFallback = () => {
      document.removeEventListener("pointerdown", onGesture, true);
      document.removeEventListener("keydown", onGesture, true);
    };
  }

  function tryFullscreen(video) {
    if (!settings.autoFullscreen) return;
    disarmFallback();
    if (!video || !video.isConnected || document.fullscreenElement) return;
    const onBlocked = () => {
      if (!settings.autoFullscreen) return;
      send({ type: "fullscreen-window" });
      setPseudoFullscreen(video);
      armFullscreenFallback(video);
    };
    try {
      Promise.resolve(
        fullscreenTarget(video).requestFullscreen({ navigationUI: "hide" })
      ).catch(onBlocked);
    } catch (_) {
      onBlocked();
    }
  }

  // ---------- autoplay in the newly focused tab ----------
  function bestVideo() {
    const vids = [...document.querySelectorAll("video")];
    if (!vids.length) return null;
    const area = (v) => {
      const r = v.getBoundingClientRect();
      return r.width * r.height;
    };
    return vids.sort((a, b) => area(b) - area(a))[0];
  }

  async function tryPlay(attempt) {
    const v = bestVideo();
    if (!v) {
      if (attempt < 20) setTimeout(() => tryPlay(attempt + 1), 500);
      return;
    }
    if (v.ended) v.currentTime = 0;
    try {
      await v.play();
      tryFullscreen(v);
      return;
    } catch (err) {
      try {
        v.muted = true; // autoplay policy fallback
        await v.play();
        tryFullscreen(v);
        return;
      } catch (_) {
        if (attempt < 20) setTimeout(() => tryPlay(attempt + 1), 500);
      }
    }
  }
})();
