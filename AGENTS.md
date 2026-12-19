# AGENTS.md

Manifest V3 browser extension (Chrome/Edge + Firefox via `browser_specific_settings`) that closes a tab when its video ends, switches to the next tab, plays the video there, and enters fullscreen. Plain JS, no build/test/lint tooling, no dependencies. Load unpacked from the repo root to test; after editing, reload the extension in `chrome://extensions` **and refresh open tabs** (stale content scripts log "extension reloaded").

## Architecture

- `manifest.json` - MV3 config; declares both `service_worker` and `scripts` for Chrome/Firefox compatibility. `action` has `default_popup: popup.html` (not a click toggle) and no icons. Permissions: `storage`, `tabs`, `scripting`, plus `<all_urls>` host access for re-injection; no network access.
- `background.js` - service worker. Orchestrates countdown, tab selection, closing, autoplay message, keeps the ON/OFF badge in sync via `chrome.storage.onChanged`, and re-injects `content.js` into existing tabs on install/update so reloading the unpacked extension doesn't leave stale tabs broken.
- `content.js` - injected on `<all_urls>` in all frames at `document_start` (and via `scripting.executeScript` on reload; guarded by `globalThis.__autoNextTabLoaded`). Detects video end, renders the countdown UI (top frame only), plays video, and tries to fullscreen it.
- `popup.html` / `popup.js` - toolbar settings panel. External JS only (MV3 CSP forbids inline scripts). Writes `chrome.storage.local` directly; no background round-trip.

## Settings (`chrome.storage.local`)

Defaults and clamps are duplicated in `popup.js` and `content.js` - keep them in sync:
- `enabled` boolean (default `true`) - checked by background in `isEnabled`.
- `autoFullscreen` boolean (default `true`).
- `countdownSeconds` number, default `5`, clamp 1–60.
- `minDurationEnabled` boolean (default `true`) - when false, the short-video filter is off.
- `minDuration` number, default `5`, clamp 0–120 (seconds; shorter videos ignored while enabled).

Content script loads settings at startup and re-reads on `storage.onChanged`, so popup changes apply live without refreshing tabs. Adding `default_popup` means `chrome.action.onClicked` no longer fires - do not reintroduce a toolbar-click toggle.

## Message flow (names shared across both files - keep in sync)

1. Content (any frame) sends `video-ended` on capture-phase `ended` (event doesn't bubble). Ignores `loop`, non-finite duration, videos shorter than `minDuration`, and YouTube ads (`.html5-video-player.ad-showing`).
2. Background `startCountdown` sends `start-countdown` to frame 0 only (`frameId: 0`).
3. Content top frame shows the countdown (using `countdownSeconds` snapshotted at start) in a **closed shadow root**, appended to `fullscreenElement` if it's a non-video element so it stays visible in fullscreen. Abort cancels; on completion it exits fullscreen first (a fullscreen tab can't be switched away from), then sends `countdown-done` after 150ms.
4. Background `switchAndClose`:
   - Ignores pinned tabs and never closes the last remaining tab (`pickNextTab` / `candidateTabs`).
   - Candidates are `[...right, ...left]` (wrap around within the window), so "next" is to the right, wrapping to index 0.
   - Re-reads the tab via `chrome.tabs.get` because `sender.tab` is a stale snapshot.
   - Uses `retry()` for `tabs.update`/`tabs.remove` because Chrome rejects "Tab cannot be modified" while fullscreen/busy; skips tabs that still refuse activation instead of failing.
   - After closing, retries the intended nearest-right tab, falls back to the active tab.
   - Sends `play-video` to the next tab up to 10 times (500ms apart) until a content script responds.
5. Content `play-video` (all frames) calls `tryPlay`: picks the largest `<video>` by bounding-box area, rewinds if `ended`, falls back to `muted = true` for autoplay policy, retries up to 20 times at 500ms (polling for late-rendered players).
   - After successful play, `tryFullscreen(v)` runs if `autoFullscreen`: targets the closest `.html5-video-player, #movie_player` container (so the countdown overlay stays visible), else the `<video>`.
   - `requestFullscreen({ navigationUI: "hide" })` requires transient user activation, so automatic attempts often reject. Content then sends `fullscreen-window` to the background, which calls `chrome.windows.update(windowId, { state: "fullscreen" })` (allowed without a gesture) and records the window in `chrome.storage.session` (`fullscreenWindows`) so it can be restored if the extension is disabled. It also emulates player fullscreen with CSS (`data-ant-fullscreen` + injected `<style>`, `setPseudoFullscreen`) so the video fills the viewport; `armFullscreenFallback` registers one-shot capture `pointerdown`/`keydown` listeners to switch to native video fullscreen on the first real user gesture and clear the emulation. Escape clears the emulation and restores the window (`exit-fullscreen-window`). Failures must never block playback or tab closing.

## Gotchas

- Content `send()` wraps `chrome.runtime.sendMessage` in try/catch and retries because it throws synchronously ("Extension context invalidated") after extension reload; `background.js` has no equivalent guard for its `tabs.sendMessage`/badge calls.
- `handling` Set in background prevents duplicate `switchAndClose` runs per tab; keep the `try/finally` delete when editing.
- When a video itself (not a container) is the fullscreen element, the injected countdown overlay is not visible - a known limitation.
- `.gitattributes` enforces LF line endings.
