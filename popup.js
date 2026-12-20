(() => {
  const DEFAULTS = {
    enabled: true,
    autoFullscreen: true,
    countdownSeconds: 5,
    minDuration: 5,
    minDurationEnabled: true,
    rightClickToSkip: false,
    rightClickFastForward: false,
    rightClickFastForwardSpeed: 2,
  };
  const FAST_FORWARD_SPEEDS = [1.5, 2, 3, 4];
  const RANGES = {
    countdownSeconds: [1, 60],
    minDuration: [0, 120],
  };

  const enabledEl = document.getElementById("enabled");
  const autoFullscreenEl = document.getElementById("autoFullscreen");
  const rightClickToSkipEl = document.getElementById("rightClickToSkip");
  const rightClickFastForwardEl = document.getElementById("rightClickFastForward");
  const fastForwardSpeedEl = document.getElementById("rightClickFastForwardSpeed");
  const countdownEl = document.getElementById("countdownSeconds");
  const minDurationEnabledEl = document.getElementById("minDurationEnabled");
  const minDurationEl = document.getElementById("minDuration");
  const minDurationUnitEl = document.getElementById("minDurationUnit");
  const optionsEl = document.getElementById("options");
  const statusEl = document.getElementById("status");

  function clampNumber(value, [min, max], fallback) {
    if (value === "" || value === null || value === undefined) {
      return fallback;
    }
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function normalize(stored) {
    return {
      enabled: stored.enabled !== false,
      autoFullscreen: stored.autoFullscreen !== false,
      countdownSeconds: clampNumber(
        stored.countdownSeconds,
        RANGES.countdownSeconds,
        DEFAULTS.countdownSeconds
      ),
      minDuration: clampNumber(
        stored.minDuration,
        RANGES.minDuration,
        DEFAULTS.minDuration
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

  function render(settings) {
    enabledEl.checked = settings.enabled;
    autoFullscreenEl.checked = settings.autoFullscreen;
    rightClickToSkipEl.checked = settings.rightClickToSkip;
    rightClickFastForwardEl.checked = settings.rightClickFastForward;
    fastForwardSpeedEl.value = String(settings.rightClickFastForwardSpeed);
    fastForwardSpeedEl.disabled =
      !settings.enabled || !settings.rightClickFastForward;
    countdownEl.value = settings.countdownSeconds;
    minDurationEl.value = settings.minDuration;
    minDurationEnabledEl.checked = settings.minDurationEnabled;

    statusEl.textContent = settings.enabled
      ? "Watching for video end"
      : "Paused, tabs stay put";
    optionsEl.disabled = !settings.enabled;
    minDurationEl.disabled =
      !settings.enabled || !settings.minDurationEnabled;
    minDurationUnitEl.classList.toggle(
      "muted",
      settings.enabled && !settings.minDurationEnabled
    );
  }

  async function save() {
    const settings = normalize({
      enabled: enabledEl.checked,
      autoFullscreen: autoFullscreenEl.checked,
      rightClickToSkip: rightClickToSkipEl.checked,
      rightClickFastForward: rightClickFastForwardEl.checked,
      rightClickFastForwardSpeed: fastForwardSpeedEl.value,
      countdownSeconds: countdownEl.value,
      minDuration: minDurationEl.value,
      minDurationEnabled: minDurationEnabledEl.checked,
    });
    render(settings);
    try {
      await chrome.storage.local.set(settings);
    } catch (e) {
      console.error("Auto Next Tab: failed to save settings", e);
    }
  }

  enabledEl.addEventListener("change", save);
  autoFullscreenEl.addEventListener("change", save);
  rightClickToSkipEl.addEventListener("change", save);
  rightClickFastForwardEl.addEventListener("change", save);
  fastForwardSpeedEl.addEventListener("change", save);
  countdownEl.addEventListener("change", save);
  minDurationEnabledEl.addEventListener("change", save);
  minDurationEl.addEventListener("change", save);

  (async () => {
    try {
      const stored = await chrome.storage.local.get(DEFAULTS);
      render(normalize(stored));
    } catch (e) {
      console.error("Auto Next Tab: failed to load settings", e);
      render(normalize({}));
    }
  })();
})();
