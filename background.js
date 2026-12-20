const handling = new Set();

const ACTIVE_ICONS = {
  16: "icons/icon-16.png",
  48: "icons/icon-48.png",
  128: "icons/icon-128.png",
};
const OFF_ICONS = {
  16: "icons/icon-off-16.png",
  48: "icons/icon-off-48.png",
  128: "icons/icon-off-128.png",
};

async function isEnabled() {
  const { enabled = true } = await chrome.storage.local.get("enabled");
  return enabled;
}

async function updateActionState() {
  const on = await isEnabled();
  chrome.action.setIcon({ path: on ? ACTIVE_ICONS : OFF_ICONS });
  chrome.action.setTitle({
    title: on ? "Auto Next Tab: active" : "Auto Next Tab: paused",
  });
  chrome.action.setBadgeText({ text: "" });
}

chrome.runtime.onInstalled.addListener((details) => {
  updateActionState();
  // Existing tabs keep stale content scripts after a reload/update; re-inject.
  if (details.reason === "install" || details.reason === "update") {
    injectIntoOpenTabs();
  }
});
chrome.runtime.onStartup.addListener(updateActionState);

// Re-inject content.js into already-open tabs. content.js guards against
// duplicate injection in the same isolated world.
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (!tab.id || !tab.url) continue;
    if (!/^(https?|file):/i.test(tab.url)) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ["content.js"],
      });
    } catch (_) {
      // Restricted pages (Web Store, file access not granted, etc.).
    }
  }
}

// The popup writes `enabled` directly; keep the icon and title in sync.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.enabled) return;
  updateActionState();
  if (changes.enabled.newValue === false) restoreFullscreenWindows();
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!sender.tab) return;
  if (msg.type === "video-ended") startCountdown(sender.tab);
  else if (msg.type === "countdown-done" || msg.type === "skip-to-next") {
    switchAndClose(sender.tab).catch((e) =>
      console.error("Auto Next Tab: switch failed", e)
    );
  } else if (msg.type === "fullscreen-window") {
    fullscreenWindow(sender.tab.windowId);
  } else if (msg.type === "exit-fullscreen-window") {
    exitFullscreenWindow(sender.tab.windowId);
  }
});

// Element fullscreen needs a user gesture; fall back to fullscreening the
// browser window, which extensions can do without one.
async function fullscreenWindow(windowId) {
  if (!(await isEnabled())) return;
  try {
    const win = await chrome.windows.get(windowId);
    if (win.state === "fullscreen") return;
    await chrome.windows.update(windowId, { state: "fullscreen" });
    const { fullscreenWindows = [] } = await chrome.storage.session.get(
      "fullscreenWindows"
    );
    if (!fullscreenWindows.includes(windowId)) {
      await chrome.storage.session.set({
        fullscreenWindows: [...fullscreenWindows, windowId],
      });
    }
  } catch (e) {
    console.warn("Auto Next Tab: window fullscreen failed", e);
  }
}

async function exitFullscreenWindow(windowId) {
  try {
    const { fullscreenWindows = [] } = await chrome.storage.session.get(
      "fullscreenWindows"
    );
    if (!fullscreenWindows.includes(windowId)) return;
    await chrome.storage.session.set({
      fullscreenWindows: fullscreenWindows.filter((id) => id !== windowId),
    });
    const win = await chrome.windows.get(windowId);
    if (win.state === "fullscreen") {
      await chrome.windows.update(windowId, { state: "normal" });
    }
  } catch (_) {
    // Window already closed.
  }
}

async function restoreFullscreenWindows() {
  try {
    const { fullscreenWindows = [] } = await chrome.storage.session.get(
      "fullscreenWindows"
    );
    if (!fullscreenWindows.length) return;
    await chrome.storage.session.remove("fullscreenWindows");
    for (const windowId of fullscreenWindows) {
      try {
        const win = await chrome.windows.get(windowId);
        if (win.state === "fullscreen") {
          await chrome.windows.update(windowId, { state: "normal" });
        }
      } catch (_) {
        // Window already closed.
      }
    }
  } catch (_) {}
}

// Returns the tab to switch to, or null if we shouldn't act on this tab.
async function pickNextTab(tab) {
  if (!(await isEnabled())) return null;
  if (tab.pinned) return null;
  const tabs = (await chrome.tabs.query({ windowId: tab.windowId })).sort(
    (a, b) => a.index - b.index
  );
  const others = tabs.filter((t) => t.id !== tab.id);
  if (!others.length) return null; // never close the last tab
  // Next tab to the right; if this was the last one, wrap to the first.
  return tabs.find((t) => t.index > tab.index) || others[0];
}

async function startCountdown(tab) {
  if (!(await pickNextTab(tab))) return;
  // The popup lives in the top frame only.
  chrome.tabs
    .sendMessage(tab.id, { type: "start-countdown" }, { frameId: 0 })
    .catch(() => {});
}

// Chrome sometimes rejects tab changes ("Tab cannot be modified") while the
// tab is fullscreen or busy; wait a moment and try again.
async function retry(fn, tries = 12, delay = 300) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

// All other tabs in the window, nearest-to-the-right first, wrapping around.
async function candidateTabs(tab) {
  if (!(await isEnabled()) || tab.pinned) return [];
  const tabs = (await chrome.tabs.query({ windowId: tab.windowId })).sort(
    (a, b) => a.index - b.index
  );
  const right = tabs.filter((t) => t.index > tab.index);
  const left = tabs.filter((t) => t.index < tab.index);
  return [...right, ...left];
}

async function switchAndClose(tab) {
  if (handling.has(tab.id)) return;
  handling.add(tab.id);
  try {
    // sender.tab is a snapshot; re-read it so index/pinned/window are current.
    tab = await chrome.tabs.get(tab.id).catch(() => tab);
    const candidates = await candidateTabs(tab);
    if (!candidates.length) return; // never close the last tab

    // Some tabs refuse to be activated ("Tab cannot be modified"); skip them.
    let next = null;
    for (const c of candidates) {
      try {
        await retry(() => chrome.tabs.update(c.id, { active: true }), 3, 200);
        next = c;
        break;
      } catch (e) {
        console.warn("Auto Next Tab: can't switch to", c.url, e.message);
      }
    }

    // Close the finished tab. If nothing could be activated, closing it still
    // makes Chrome pick a neighbour, which we then play below.
    try {
      await retry(() => chrome.tabs.remove(tab.id), 5, 300);
    } catch (e) {
      console.error("Auto Next Tab: close failed", tab.url, e);
    }

    // The tab to the right may only refuse while the old tab is still open;
    // now that it's closed, try the intended tab once more.
    if (next !== candidates[0]) {
      try {
        await retry(() => chrome.tabs.update(candidates[0].id, { active: true }), 5, 300);
        next = candidates[0];
      } catch (e) {
        console.warn("Auto Next Tab: still can't switch to", candidates[0].url, e.message);
      }
    }

    if (!next) {
      const [active] = await chrome.tabs.query({
        active: true,
        windowId: tab.windowId,
      });
      next = active;
    }
    if (!next) return;

    for (let i = 0; i < 10; i++) {
      try {
        await chrome.tabs.sendMessage(next.id, { type: "play-video" });
        break;
      } catch (_) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  } finally {
    handling.delete(tab.id);
  }
}
