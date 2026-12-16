import { buildThemePalette } from '../shared/constants';
import {
  loadSettings,
  onSettingsChanged,
  saveSettings,
} from '../shared/settings';
import type {
  BufferProfile,
  ChatOverlayPosition,
  ChatOverlayStyle,
  PlayerSettings,
  ThemePreset,
} from '../shared/types';

const ESTIMATED_MB_PER_MINUTE = 45;
const TOAST_DURATION_MS = 1800;

function formatEstimatedRam(minutes: number): string {
  return `~${Math.round(minutes * ESTIMATED_MB_PER_MINUTE)} MB RAM`;
}

function applyPopupTheme(preset: ThemePreset, customAccentColor: string): void {
  const palette = buildThemePalette(preset, customAccentColor);
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--accent', palette.accent);
  rootStyle.setProperty('--accent-hover', palette.accentHover);
  rootStyle.setProperty('--accent-soft', palette.accentSoft);
  rootStyle.setProperty('--accent-glow', palette.accentGlow);
  rootStyle.setProperty('--bg', palette.surface);
  rootStyle.setProperty('--card', palette.card);
}

function getElements() {
  return {
    versionBadge: document.getElementById('version-badge'),
    enabledToggle: document.getElementById('enabled-toggle') as HTMLInputElement | null,
    settingsBody: document.getElementById('settings-body'),
    profileRadios: Array.from(
      document.querySelectorAll<HTMLInputElement>('input[name="bufferProfile"]')
    ),
    dvrRadios: Array.from(
      document.querySelectorAll<HTMLInputElement>('input[name="localDvrMinutes"]')
    ),
    dvrRamBadge: document.getElementById('dvr-ram-badge'),
    preferredQualitySelect: document.getElementById(
      'preferred-quality-select'
    ) as HTMLSelectElement | null,
    volumeBoostRange: document.getElementById(
      'volume-boost-range'
    ) as HTMLInputElement | null,
    volumeBoostValue: document.getElementById('volume-boost-value'),
    audioCompressorToggle: document.getElementById(
      'audio-compressor-toggle'
    ) as HTMLInputElement | null,
    vodRewindToggle: document.getElementById(
      'vod-rewind-toggle'
    ) as HTMLInputElement | null,
    adSwapToggle: document.getElementById(
      'ad-swap-toggle'
    ) as HTMLInputElement | null,
    showStatsToggle: document.getElementById(
      'show-stats-toggle'
    ) as HTMLInputElement | null,
    chatStyleSelect: document.getElementById(
      'chat-style-select'
    ) as HTMLSelectElement | null,
    chatPositionSelect: document.getElementById(
      'chat-position-select'
    ) as HTMLSelectElement | null,
    chatOpacityRange: document.getElementById(
      'chat-opacity-range'
    ) as HTMLInputElement | null,
    chatOpacityValue: document.getElementById('chat-opacity-value'),
    chatFontSizeRange: document.getElementById(
      'chat-fontsize-range'
    ) as HTMLInputElement | null,
    chatFontSizeValue: document.getElementById('chat-fontsize-value'),
    chatWidthRange: document.getElementById(
      'chat-width-range'
    ) as HTMLInputElement | null,
    chatWidthValue: document.getElementById('chat-width-value'),
    chatHeightRange: document.getElementById(
      'chat-height-range'
    ) as HTMLInputElement | null,
    chatHeightValue: document.getElementById('chat-height-value'),
    chatFadeRange: document.getElementById(
      'chat-fade-range'
    ) as HTMLInputElement | null,
    chatFadeValue: document.getElementById('chat-fade-value'),
    chatMaxMsgRange: document.getElementById(
      'chat-maxmsg-range'
    ) as HTMLInputElement | null,
    chatMaxMsgValue: document.getElementById('chat-maxmsg-value'),
    chatFullscreenCheckbox: document.getElementById(
      'chat-fullscreen-checkbox'
    ) as HTMLInputElement | null,
    themeSwatches: Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-theme-preset]')
    ),
    customThemeDot: document.getElementById('custom-theme-dot'),
    customAccentColorInput: document.getElementById(
      'custom-accent-color'
    ) as HTMLInputElement | null,
    customAccentHex: document.getElementById('custom-accent-hex'),
    saveToast: document.getElementById('save-toast'),
  };
}

function applySettingsToDom(
  settings: PlayerSettings,
  els: ReturnType<typeof getElements>
): void {
  applyPopupTheme(settings.themePreset, settings.customAccentColor);

  if (els.enabledToggle) {
    els.enabledToggle.checked = settings.enabled;
  }

  if (els.settingsBody) {
    els.settingsBody.classList.toggle('is-disabled', !settings.enabled);
  }

  for (const radio of els.profileRadios) {
    radio.checked = radio.value === settings.bufferProfile;
  }

  for (const radio of els.dvrRadios) {
    radio.checked = Number(radio.value) === settings.localDvrMinutes;
  }

  if (els.dvrRamBadge) {
    els.dvrRamBadge.textContent = formatEstimatedRam(settings.localDvrMinutes);
  }

  if (els.preferredQualitySelect) {
    const targetVal = settings.autoQuality
      ? 'auto'
      : settings.preferredQuality.toLowerCase();
    const hasOption = Array.from(els.preferredQualitySelect.options).some(
      (opt) => opt.value === targetVal
    );
    els.preferredQualitySelect.value = hasOption ? targetVal : 'source';
  }

  const boostPct = Math.round((settings.volumeBoost ?? 1) * 100);
  if (els.volumeBoostRange) {
    els.volumeBoostRange.value = String(boostPct);
  }
  if (els.volumeBoostValue) {
    els.volumeBoostValue.textContent = `${boostPct}%`;
  }

  if (els.audioCompressorToggle) {
    els.audioCompressorToggle.checked = Boolean(settings.audioCompressor);
  }

  if (els.vodRewindToggle) {
    els.vodRewindToggle.checked = settings.enableVodRewind;
  }

  if (els.adSwapToggle) {
    els.adSwapToggle.checked = settings.adSwapEnabled;
  }

  if (els.showStatsToggle) {
    els.showStatsToggle.checked = settings.showStats;
  }

  if (els.chatStyleSelect) {
    els.chatStyleSelect.value = settings.chatOverlayStyle;
  }

  if (els.chatPositionSelect) {
    els.chatPositionSelect.value = settings.chatOverlayPosition;
  }

  const opacityPct = Math.round(settings.chatOverlayOpacity * 100);
  if (els.chatOpacityRange) {
    els.chatOpacityRange.value = String(opacityPct);
  }
  if (els.chatOpacityValue) {
    els.chatOpacityValue.textContent = `${opacityPct}%`;
  }

  if (els.chatFontSizeRange) {
    els.chatFontSizeRange.value = String(settings.chatOverlayFontSize);
  }
  if (els.chatFontSizeValue) {
    els.chatFontSizeValue.textContent = `${settings.chatOverlayFontSize}px`;
  }

  if (els.chatWidthRange) {
    els.chatWidthRange.value = String(settings.chatOverlayWidth);
  }
  if (els.chatWidthValue) {
    els.chatWidthValue.textContent = `${settings.chatOverlayWidth}px`;
  }

  if (els.chatHeightRange) {
    els.chatHeightRange.value = String(settings.chatOverlayHeight);
  }
  if (els.chatHeightValue) {
    els.chatHeightValue.textContent = `${settings.chatOverlayHeight}px`;
  }

  if (els.chatFadeRange) {
    els.chatFadeRange.value = String(settings.chatOverlayFadeSeconds);
  }
  if (els.chatFadeValue) {
    els.chatFadeValue.textContent = `${settings.chatOverlayFadeSeconds}s`;
  }

  if (els.chatMaxMsgRange) {
    els.chatMaxMsgRange.value = String(settings.chatOverlayMaxMessages);
  }
  if (els.chatMaxMsgValue) {
    els.chatMaxMsgValue.textContent = String(settings.chatOverlayMaxMessages);
  }

  if (els.chatFullscreenCheckbox) {
    els.chatFullscreenCheckbox.checked = settings.chatOverlayFullscreenOnly;
  }

  for (const swatch of els.themeSwatches) {
    const active = swatch.dataset.themePreset === settings.themePreset;
    swatch.classList.toggle('is-active', active);
    swatch.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  if (els.customAccentColorInput) {
    els.customAccentColorInput.value = settings.customAccentColor;
  }
  if (els.customThemeDot) {
    els.customThemeDot.style.backgroundColor = settings.customAccentColor;
  }
  if (els.customAccentHex) {
    els.customAccentHex.textContent = settings.customAccentColor.toUpperCase();
  }
}

async function initPopup(): Promise<void> {
  const els = getElements();

  if (els.versionBadge && typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
    const version = chrome.runtime.getManifest().version;
    if (version) {
      els.versionBadge.textContent = `v${version}`;
    }
  }

  let toastTimer: number | null = null;
  const showSavedToast = (): void => {
    if (!els.saveToast) {
      return;
    }
    els.saveToast.classList.add('is-visible');
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(() => {
      els.saveToast?.classList.remove('is-visible');
      toastTimer = null;
    }, TOAST_DURATION_MS);
  };

  const persistUpdate = async (partial: Partial<PlayerSettings>): Promise<void> => {
    const updated = await saveSettings(partial);
    applySettingsToDom(updated, els);
    showSavedToast();
  };

  const bindRange = (
    rangeEl: HTMLInputElement | null,
    valueEl: HTMLElement | null,
    formatValue: (raw: number) => string,
    toPatch: (raw: number) => Partial<PlayerSettings>
  ): void => {
    if (!rangeEl) {
      return;
    }
    rangeEl.addEventListener('input', () => {
      const num = Number(rangeEl.value);
      if (Number.isFinite(num) && valueEl) {
        valueEl.textContent = formatValue(num);
      }
    });
    rangeEl.addEventListener('change', () => {
      const num = Number(rangeEl.value);
      if (Number.isFinite(num)) {
        void persistUpdate(toPatch(num));
      }
    });
  };

  const initialSettings = await loadSettings();
  applySettingsToDom(initialSettings, els);

  els.enabledToggle?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLInputElement;
    void persistUpdate({ enabled: target.checked });
  });

  for (const radio of els.profileRadios) {
    radio.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      if (target.checked) {
        void persistUpdate({ bufferProfile: target.value as BufferProfile });
      }
    });
  }

  for (const radio of els.dvrRadios) {
    radio.addEventListener('change', (event) => {
      const target = event.currentTarget as HTMLInputElement;
      if (target.checked) {
        const minutes = Number(target.value);
        if (Number.isFinite(minutes)) {
          void persistUpdate({ localDvrMinutes: minutes });
        }
      }
    });
  }

  els.preferredQualitySelect?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLSelectElement;
    const val = target.value;
    if (val === 'auto') {
      void persistUpdate({ autoQuality: true });
    } else {
      void persistUpdate({ autoQuality: false, preferredQuality: val });
    }
  });

  bindRange(
    els.volumeBoostRange,
    els.volumeBoostValue,
    (v) => `${Math.round(v)}%`,
    (v) => ({ volumeBoost: Math.round(v) / 100 })
  );

  els.audioCompressorToggle?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLInputElement;
    void persistUpdate({ audioCompressor: target.checked });
  });

  els.vodRewindToggle?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLInputElement;
    void persistUpdate({ enableVodRewind: target.checked });
  });

  els.adSwapToggle?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLInputElement;
    void persistUpdate({ adSwapEnabled: target.checked });
  });

  els.showStatsToggle?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLInputElement;
    void persistUpdate({ showStats: target.checked });
  });

  els.chatStyleSelect?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLSelectElement;
    void persistUpdate({ chatOverlayStyle: target.value as ChatOverlayStyle });
  });

  els.chatPositionSelect?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLSelectElement;
    void persistUpdate({ chatOverlayPosition: target.value as ChatOverlayPosition });
  });

  bindRange(
    els.chatOpacityRange,
    els.chatOpacityValue,
    (v) => `${Math.round(v)}%`,
    (v) => ({ chatOverlayOpacity: v / 100 })
  );

  bindRange(
    els.chatFontSizeRange,
    els.chatFontSizeValue,
    (v) => `${Math.round(v)}px`,
    (v) => ({ chatOverlayFontSize: Math.round(v) })
  );

  bindRange(
    els.chatWidthRange,
    els.chatWidthValue,
    (v) => `${Math.round(v)}px`,
    (v) => ({ chatOverlayWidth: Math.round(v) })
  );

  bindRange(
    els.chatHeightRange,
    els.chatHeightValue,
    (v) => `${Math.round(v)}px`,
    (v) => ({ chatOverlayHeight: Math.round(v) })
  );

  bindRange(
    els.chatFadeRange,
    els.chatFadeValue,
    (v) => `${Math.round(v)}s`,
    (v) => ({ chatOverlayFadeSeconds: Math.round(v) })
  );

  bindRange(
    els.chatMaxMsgRange,
    els.chatMaxMsgValue,
    (v) => String(Math.round(v)),
    (v) => ({ chatOverlayMaxMessages: Math.round(v) })
  );

  els.chatFullscreenCheckbox?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLInputElement;
    void persistUpdate({ chatOverlayFullscreenOnly: target.checked });
  });

  for (const swatch of els.themeSwatches) {
    swatch.addEventListener('click', () => {
      const preset = swatch.dataset.themePreset as ThemePreset | undefined;
      if (preset) {
        void persistUpdate({ themePreset: preset });
      }
    });
  }

  els.customAccentColorInput?.addEventListener('input', (event) => {
    const target = event.currentTarget as HTMLInputElement;
    const hex = target.value;
    applyPopupTheme('custom', hex);
    if (els.customThemeDot) {
      els.customThemeDot.style.backgroundColor = hex;
    }
    if (els.customAccentHex) {
      els.customAccentHex.textContent = hex.toUpperCase();
    }
    for (const swatch of els.themeSwatches) {
      const active = swatch.dataset.themePreset === 'custom';
      swatch.classList.toggle('is-active', active);
      swatch.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  });

  els.customAccentColorInput?.addEventListener('change', (event) => {
    const target = event.currentTarget as HTMLInputElement;
    void persistUpdate({
      themePreset: 'custom',
      customAccentColor: target.value,
    });
  });

  const unsubscribe = onSettingsChanged((nextSettings) => {
    applySettingsToDom(nextSettings, els);
  });

  window.addEventListener('unload', () => {
    unsubscribe();
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    void initPopup();
  });
} else {
  void initPopup();
}
