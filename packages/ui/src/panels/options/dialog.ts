// Lazy dialog controller & persisted settings runtime for `panels/options` (#5374).
import {
  isQualityPreset,
  QUALITY_PRESET_BASE,
  QUALITY_PRESETS,
  type Quality,
  type QualityPreset,
  resolveQualityPreset,
} from '@arcward/core';
import { setAttr, setText } from '../../dom.ts';
import type { UiApi, UiState } from '../../types.ts';
import {
  AUDIO_CAPTIONS_CHANGE_EVENT,
  AUDIO_CAPTIONS_STORAGE_KEY,
  AUDIO_MUTE_CHANGE_EVENT,
} from '../audio-captions/captions.ts';
import { OPTIONS_CSS } from './css.ts';
import {
  buildOptionsDialogDom,
  OPTIONS_PRESET_DEFS,
  QUALITY_PRESET_LABELS,
} from './dialog-sections.ts';
import { upgradeOptionsStyle } from './trigger-style.ts';
import {
  applyOptionsToRuntime,
  buildOptionsFlagPath,
  clampLookSensitivity,
  DEFAULT_OPTIONS_SETTINGS,
  loadOptionsSettings,
  OPTIONS_OPEN_TOOL_EVENT,
  OPTIONS_PERF_HUD_EVENT,
  OPTIONS_QUICK_LAUNCHERS,
  OPTIONS_UI_SCALE_CHOICES,
  type OptionsOpenToolDetail,
  type OptionsPerfHudEventDetail,
  type OptionsQuickLauncher,
  type OptionsSettings,
  saveOptionsSettings,
} from './types.ts';

export interface HydratedOptionsDialog {
  readonly prepareOpen: () => void;
  readonly onClosed: () => void;
  readonly showQualityRow: () => void;
  readonly render: (changed: ReadonlySet<keyof UiState>) => void;
  readonly handlePerfHudEvent: (detail: Partial<OptionsPerfHudEventDetail> | null) => void;
  readonly destroy: () => void;
}

export function hydrateOptionsDialog(opts: {
  readonly api: UiApi;
  readonly state: UiState;
  readonly el: HTMLElement;
  readonly doc: Document;
  readonly win: Window | null;
  readonly dialog: HTMLDialogElement;
  readonly titleId: string;
  readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly hasPersistedOptions: boolean;
  readonly toast: (msg: string) => void;
  readonly onRequestClose: () => void;
  readonly isDestroyed: () => boolean;
}): HydratedOptionsDialog {
  const {
    api,
    state,
    el,
    doc,
    win,
    dialog,
    titleId,
    storage,
    hasPersistedOptions,
    toast,
    onRequestClose,
    isDestroyed,
  } = opts;
  upgradeOptionsStyle(doc, OPTIONS_CSS);

  const findUiRoot = (): HTMLElement | null =>
    (el.closest?.('.aw-ui') as HTMLElement | null) ?? el.parentElement ?? null;

  const initialQuality: Quality = api.getQualityInfo?.().quality ?? 'high';
  let settings: OptionsSettings = loadOptionsSettings(storage, initialQuality);
  let captionsEnabled = (() => {
    try {
      return storage?.getItem(AUDIO_CAPTIONS_STORAGE_KEY) !== 'off';
    } catch {
      return true;
    }
  })();
  let currentMode: 'walk' | 'fly' = state.mode;
  let telemetryOn: boolean = api.telemetry ?? false;
  const fourTierEnabled = typeof api.setQualityPreset === 'function';

  const dom = buildOptionsDialogDom({
    api,
    win,
    titleId,
    settings,
    captionsEnabled,
    telemetryOn,
    fourTierEnabled,
  });
  dialog.prepend(dom.headEl, dom.gridEl, dom.footerEl);
  dialog.removeAttribute('aria-label');
  dialog.setAttribute('aria-labelledby', titleId);

  const syncControls = (): void => {
    if (fourTierEnabled) {
      const activePreset = resolveQualityPreset(
        settings.quality,
        settings.qualityPreset ?? state.qualityPreset ?? api.getQualityInfo?.().preset,
      );
      const idx = QUALITY_PRESETS.indexOf(activePreset);
      dom.qualityGroup.sync(idx >= 0 ? (dom.qualityPresetBtns[idx] ?? null) : null);
    } else {
      dom.qualityGroup.sync(settings.quality === 'high' ? dom.qualityHighBtn : dom.qualityLowBtn);
    }
    const scaleIdx = OPTIONS_UI_SCALE_CHOICES.findIndex(
      (sc) => Math.abs(settings.uiScale - sc) < 0.01,
    );
    dom.scaleGroup.sync(scaleIdx >= 0 ? (dom.scaleBtns[scaleIdx] ?? null) : null);
    setAttr(dom.reducedMotionBtn, 'aria-pressed', settings.reducedMotion ? 'true' : 'false');
    setText(dom.reducedMotionBtn, settings.reducedMotion ? 'On' : 'Off');
    setAttr(dom.highContrastBtn, 'aria-pressed', settings.highContrast ? 'true' : 'false');
    setText(dom.highContrastBtn, settings.highContrast ? 'On' : 'Off');
    setAttr(dom.perfHudBtn, 'aria-pressed', settings.showPerfHud ? 'true' : 'false');
    setText(dom.perfHudBtn, settings.showPerfHud ? 'On' : 'Off');
    setAttr(dom.telemetryBtn, 'aria-pressed', telemetryOn ? 'true' : 'false');
    setText(dom.telemetryBtn, telemetryOn ? 'On' : 'Off');

    setAttr(dom.muteBtn, 'aria-pressed', settings.audioMuted ? 'true' : 'false');
    setText(dom.muteBtn, settings.audioMuted ? 'Muted' : 'Off');
    setAttr(dom.monoBtn, 'aria-pressed', settings.monoAudio ? 'true' : 'false');
    setText(dom.monoBtn, settings.monoAudio ? 'On' : 'Off');
    setAttr(dom.captionsBtn, 'aria-pressed', captionsEnabled ? 'true' : 'false');
    setText(dom.captionsBtn, captionsEnabled ? 'On' : 'Off');
    dom.masterRange.value = String(Math.round(settings.masterVolume * 100));
    setText(dom.masterValue, `${Math.round(settings.masterVolume * 100)}%`);
    dom.effectsRange.value = String(Math.round(settings.effectsVolume * 100));
    setText(dom.effectsValue, `${Math.round(settings.effectsVolume * 100)}%`);

    dom.modeGroup.sync(currentMode === 'walk' ? dom.walkModeBtn : dom.flyModeBtn);
    dom.sensRange.value = String(Math.round(settings.lookSensitivity * 100));
    setText(dom.sensValue, `${settings.lookSensitivity.toFixed(2)}x`);
    setAttr(dom.invertYBtn, 'aria-pressed', settings.invertY ? 'true' : 'false');
    setText(dom.invertYBtn, settings.invertY ? 'On' : 'Off');
    setAttr(dom.holdToggleBtn, 'aria-pressed', settings.holdToToggleInput ? 'true' : 'false');
    setText(dom.holdToggleBtn, settings.holdToToggleInput ? 'On' : 'Off');
    const presetIdx = OPTIONS_PRESET_DEFS.findIndex((p) => settings.oneHandedPreset === p.id);
    dom.presetGroup.sync(presetIdx >= 0 ? (dom.presetBtns[presetIdx] ?? null) : null);
  };

  const commitSettings = (
    patch: Partial<OptionsSettings>,
    announce?: string,
    applyQuality = true,
  ): void => {
    if (isDestroyed()) return;
    settings = { ...settings, ...patch };
    saveOptionsSettings(storage, settings);
    applyOptionsToRuntime({
      settings,
      api,
      doc,
      uiRoot: findUiRoot(),
      storage,
      applyQuality,
    });
    syncControls();
    if (announce) setText(dom.statusLine, announce);
  };

  let unsubQuality: (() => void) | undefined;
  const detachQualitySub = (): void => {
    unsubQuality?.();
    unsubQuality = undefined;
  };

  const triggerQuickLauncher = (entry: OptionsQuickLauncher): void => {
    if (isDestroyed()) return;
    onRequestClose();
    if (entry.id === 'help') {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent('arcward:open-help', { detail: { open: true } }));
      }
      return;
    }
    if (entry.flag) {
      const liveLauncher = doc.querySelector<HTMLButtonElement>(
        `[data-aw-launcher="${entry.flag}"]`,
      );
      if (liveLauncher && !liveLauncher.closest('[hidden]')) {
        liveLauncher.click();
        return;
      }
    }
    if (entry.id === 'world-lab') {
      const wlBtn = doc.querySelector<HTMLButtonElement>('.aw-p-world-lab button');
      if (wlBtn && !wlBtn.closest('[hidden]')) {
        wlBtn.click();
        return;
      }
    }
    if (entry.id === 'craft') {
      const craftBtn = doc.querySelector<HTMLButtonElement>('.aw-p-craft button');
      if (craftBtn && !craftBtn.closest('[hidden]')) {
        craftBtn.click();
        return;
      }
    }
    if (entry.id === 'autopilot') {
      const apBtn = doc.querySelector<HTMLButtonElement>('[data-autopilot-toggle]');
      if (apBtn && !apBtn.closest('[hidden]')) {
        apBtn.click();
        return;
      }
    }
    if (typeof CustomEvent === 'function') {
      const toolEvent = new CustomEvent<OptionsOpenToolDetail>(OPTIONS_OPEN_TOOL_EVENT, {
        cancelable: true,
        detail: { id: entry.toolId ?? entry.id, flag: entry.flag },
      });
      if (!doc.dispatchEvent(toolEvent)) {
        toast(`Opening ${entry.label}`);
        return;
      }
    }
    if (entry.flag) {
      const nextPath = buildOptionsFlagPath(
        win?.location?.pathname ?? '/',
        win?.location?.search ?? '',
        entry.flag,
      );
      if (typeof api.navigate === 'function') api.navigate(nextPath);
      else if (win?.location && typeof win.location.assign === 'function') {
        win.location.assign(nextPath);
      }
      toast(`Opening ${entry.label}`);
    }
  };

  const applyPerfHudDetail = (detail: Partial<OptionsPerfHudEventDetail> | null): void => {
    if (isDestroyed() || !detail || typeof detail !== 'object') return;
    const { active, source } = detail;
    if (typeof active !== 'boolean') return;
    if (active === settings.showPerfHud) return;
    if (active && source !== 'flag') return;
    settings = { ...settings, showPerfHud: active };
    saveOptionsSettings(storage, settings);
    if (active) api.setPerfHud?.(true);
    syncControls();
  };

  const onResetClick = (): void => {
    commitSettings(
      {
        ...DEFAULT_OPTIONS_SETTINGS,
        qualityPreset: fourTierEnabled ? 'high' : undefined,
      },
      'Defaults restored',
    );
    toast('Options reset to defaults');
  };
  const onQualityHigh = (): void => commitSettings({ quality: 'high' }, 'Quality: High');
  const onQualityLow = (): void => commitSettings({ quality: 'low' }, 'Quality: Low');
  const onQualityPreset = (preset: QualityPreset): void =>
    commitSettings(
      { quality: QUALITY_PRESET_BASE[preset], qualityPreset: preset },
      `Quality: ${QUALITY_PRESET_LABELS[preset]}`,
    );
  const onReducedMotion = (): void =>
    commitSettings(
      { reducedMotion: !settings.reducedMotion },
      settings.reducedMotion ? 'Reduced motion off' : 'Reduced motion on',
      false,
    );
  const onHighContrast = (): void =>
    commitSettings(
      { highContrast: !settings.highContrast },
      settings.highContrast ? 'High contrast off' : 'High contrast on',
      false,
    );
  const onPerfHud = (): void =>
    commitSettings(
      { showPerfHud: !settings.showPerfHud },
      settings.showPerfHud ? 'FPS counter off' : 'FPS counter on',
      false,
    );
  const onTelemetry = (): void => {
    telemetryOn = !telemetryOn;
    syncControls();
    api.setTelemetryConsent?.(telemetryOn);
    setText(dom.statusLine, telemetryOn ? 'Telemetry enabled' : 'Telemetry paused');
  };
  const onPerfReport = (): void => {
    const raw = api.getPerformanceReport?.();
    if (raw === undefined) return;
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
    const copy = api.copyText
      ? api.copyText(text)
      : win?.navigator?.clipboard?.writeText
        ? win.navigator.clipboard.writeText(text)
        : Promise.reject(new Error('Clipboard unavailable'));
    void copy.then(
      () => {
        if (!isDestroyed()) {
          setText(dom.statusLine, `Performance report copied (${text.length} B)`);
          toast?.('Performance report copied');
        }
      },
      () => {
        if (!isDestroyed()) {
          setText(dom.statusLine, 'Clipboard unavailable for performance report');
          toast?.('Clipboard unavailable');
        }
      },
    );
  };
  const onMute = (): void =>
    commitSettings(
      { audioMuted: !settings.audioMuted },
      settings.audioMuted ? 'Audio unmuted' : 'Audio muted',
      false,
    );
  const onMono = (): void =>
    commitSettings(
      { monoAudio: !settings.monoAudio },
      settings.monoAudio ? 'Stereo audio' : 'Mono audio on',
      false,
    );
  const onCaptions = (): void => {
    captionsEnabled = !captionsEnabled;
    try {
      storage?.setItem(AUDIO_CAPTIONS_STORAGE_KEY, captionsEnabled ? 'on' : 'off');
    } catch {
      // Ignore restricted storage contexts.
    }
    syncControls();
    setText(dom.statusLine, captionsEnabled ? 'Sound captions on' : 'Sound captions off');
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(
        new CustomEvent(AUDIO_CAPTIONS_CHANGE_EVENT, { detail: { enabled: captionsEnabled } }),
      );
    }
  };
  const onMasterInput = (): void => {
    const pct = Number(dom.masterRange.value);
    commitSettings({ masterVolume: Number.isFinite(pct) ? pct / 100 : 0.85 }, undefined, false);
  };
  const onEffectsInput = (): void => {
    const pct = Number(dom.effectsRange.value);
    commitSettings({ effectsVolume: Number.isFinite(pct) ? pct / 100 : 0.85 }, undefined, false);
  };
  const onWalkMode = (): void => {
    currentMode = 'walk';
    api.setMode('walk');
    syncControls();
    setText(dom.statusLine, 'Mode: Walk');
  };
  const onFlyMode = (): void => {
    currentMode = 'fly';
    api.setMode('fly');
    syncControls();
    setText(dom.statusLine, 'Mode: Fly');
  };
  const onSensInput = (): void => {
    const pct = Number(dom.sensRange.value);
    commitSettings(
      { lookSensitivity: clampLookSensitivity(Number.isFinite(pct) ? pct / 100 : 1) },
      undefined,
      false,
    );
  };
  const onInvertY = (): void =>
    commitSettings(
      { invertY: !settings.invertY },
      settings.invertY ? 'Standard look Y' : 'Inverted look Y',
      false,
    );
  const onHoldToggle = (): void =>
    commitSettings(
      { holdToToggleInput: !settings.holdToToggleInput },
      settings.holdToToggleInput ? 'Hold Sprint & Survey' : 'Toggle Sprint & Survey',
      false,
    );

  const onAudioMuteEvent = (e: Event): void => {
    if (isDestroyed()) return;
    const detail = (e as CustomEvent<{ muted?: unknown }> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (!Object.hasOwn(detail, 'muted') || typeof detail.muted !== 'boolean') return;
    if (detail.muted === settings.audioMuted) return;
    settings = { ...settings, audioMuted: detail.muted };
    saveOptionsSettings(storage, settings);
    syncControls();
  };
  const onAudioCaptionsEvent = (e: Event): void => {
    if (isDestroyed()) return;
    const detail = (e as CustomEvent<{ enabled?: unknown }> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (!Object.hasOwn(detail, 'enabled') || typeof detail.enabled !== 'boolean') return;
    if (detail.enabled === captionsEnabled) return;
    captionsEnabled = detail.enabled;
    syncControls();
  };
  const onPerfHudEvent = (e: Event): void => {
    applyPerfHudDetail((e as CustomEvent<Partial<OptionsPerfHudEventDetail> | null>).detail);
  };

  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  const showQualityRow = (): void => {
    const row = dialog.querySelector<HTMLElement>('[data-opt-row="quality"]');
    if (!row) return;
    row.scrollIntoView?.({ block: 'center' });
    row.setAttribute('data-opt-highlight', '');
    clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => row.removeAttribute('data-opt-highlight'), 4000);
    row.querySelector<HTMLElement>('[aria-checked="true"], [aria-pressed="true"]')?.focus();
  };

  const scaleHandlers = dom.scaleBtns.map((btn, idx) => {
    const sc = OPTIONS_UI_SCALE_CHOICES[idx] ?? 1;
    const fn = (): void =>
      commitSettings({ uiScale: sc }, `UI scale ${Math.round(sc * 100)}%`, false);
    btn.addEventListener('click', fn);
    return { btn, fn };
  });
  const presetHandlers = dom.presetBtns.flatMap((btn, idx) => {
    const def = OPTIONS_PRESET_DEFS[idx];
    if (!def) return [];
    const fn = (): void =>
      commitSettings({ oneHandedPreset: def.id }, `Keyboard layout: ${def.label}`, false);
    btn.addEventListener('click', fn);
    return [{ btn, fn }];
  });
  const qualityPresetHandlers = dom.qualityPresetBtns.flatMap((btn, idx) => {
    const preset = QUALITY_PRESETS[idx];
    if (!preset) return [];
    const fn = (): void => onQualityPreset(preset);
    btn.addEventListener('click', fn);
    return [{ btn, fn }];
  });
  const launcherHandlers = dom.launcherBtns.flatMap((btn, idx) => {
    const entry = OPTIONS_QUICK_LAUNCHERS[idx];
    if (!entry) return [];
    const fn = (): void => triggerQuickLauncher(entry);
    btn.addEventListener('click', fn);
    return [{ btn, fn }];
  });

  const onCloseClick = (): void => onRequestClose();
  dom.closeBtn.addEventListener('click', onCloseClick);
  dom.resetBtn.addEventListener('click', onResetClick);
  dom.qualityHighBtn.addEventListener('click', onQualityHigh);
  dom.qualityLowBtn.addEventListener('click', onQualityLow);
  dom.reducedMotionBtn.addEventListener('click', onReducedMotion);
  dom.highContrastBtn.addEventListener('click', onHighContrast);
  dom.perfHudBtn.addEventListener('click', onPerfHud);
  dom.telemetryBtn.addEventListener('click', onTelemetry);
  dom.perfReportBtn.addEventListener('click', onPerfReport);
  dom.muteBtn.addEventListener('click', onMute);
  dom.monoBtn.addEventListener('click', onMono);
  dom.captionsBtn.addEventListener('click', onCaptions);
  dom.masterRange.addEventListener('input', onMasterInput);
  dom.effectsRange.addEventListener('input', onEffectsInput);
  dom.walkModeBtn.addEventListener('click', onWalkMode);
  dom.flyModeBtn.addEventListener('click', onFlyMode);
  dom.sensRange.addEventListener('input', onSensInput);
  dom.invertYBtn.addEventListener('click', onInvertY);
  dom.holdToggleBtn.addEventListener('click', onHoldToggle);
  doc.addEventListener(OPTIONS_PERF_HUD_EVENT, onPerfHudEvent);
  doc.addEventListener(AUDIO_MUTE_CHANGE_EVENT, onAudioMuteEvent);
  doc.addEventListener(AUDIO_CAPTIONS_CHANGE_EVENT, onAudioCaptionsEvent);

  syncControls();
  if (hasPersistedOptions) {
    applyOptionsToRuntime({
      settings,
      api,
      doc,
      uiRoot: findUiRoot(),
      storage,
      applyQuality: false,
    });
  }

  return {
    prepareOpen() {
      const liveInfo = api.getQualityInfo?.();
      const liveQuality = liveInfo?.quality;
      const livePreset = liveInfo?.preset ?? state.qualityPreset;
      if (
        (liveQuality && liveQuality !== settings.quality) ||
        (fourTierEnabled && isQualityPreset(livePreset) && livePreset !== settings.qualityPreset)
      ) {
        settings = {
          ...settings,
          ...(liveQuality ? { quality: liveQuality } : {}),
          ...(fourTierEnabled && isQualityPreset(livePreset) ? { qualityPreset: livePreset } : {}),
        };
      }
      if (!unsubQuality && typeof api.subscribeQuality === 'function') {
        unsubQuality = api.subscribeQuality((info) => {
          if (isDestroyed()) return;
          const nextPreset = info.preset;
          if (
            info.quality !== settings.quality ||
            (fourTierEnabled &&
              isQualityPreset(nextPreset) &&
              nextPreset !== settings.qualityPreset)
          ) {
            settings = {
              ...settings,
              quality: info.quality,
              ...(fourTierEnabled && isQualityPreset(nextPreset)
                ? { qualityPreset: nextPreset }
                : {}),
            };
            syncControls();
          }
        });
      }
      syncControls();
      try {
        dom.closeBtn.focus();
      } catch {
        // Ignore focus errors in detached documents.
      }
    },
    onClosed() {
      detachQualitySub();
    },
    showQualityRow,
    render(changed) {
      if (isDestroyed()) return;
      if (changed.size === 0 || changed.has('mode')) {
        currentMode = state.mode;
        dom.modeGroup.sync(currentMode === 'walk' ? dom.walkModeBtn : dom.flyModeBtn);
      }
      if (
        fourTierEnabled &&
        (changed.size === 0 || changed.has('qualityPreset')) &&
        isQualityPreset(state.qualityPreset) &&
        state.qualityPreset !== settings.qualityPreset
      ) {
        settings = {
          ...settings,
          qualityPreset: state.qualityPreset,
          quality: QUALITY_PRESET_BASE[state.qualityPreset],
        };
        syncControls();
      }
    },
    handlePerfHudEvent: applyPerfHudDetail,
    destroy() {
      dom.qualityGroup.destroy();
      dom.scaleGroup.destroy();
      dom.modeGroup.destroy();
      dom.presetGroup.destroy();
      detachQualitySub();
      dom.closeBtn.removeEventListener('click', onCloseClick);
      dom.resetBtn.removeEventListener('click', onResetClick);
      dom.qualityHighBtn.removeEventListener('click', onQualityHigh);
      dom.qualityLowBtn.removeEventListener('click', onQualityLow);
      dom.reducedMotionBtn.removeEventListener('click', onReducedMotion);
      dom.highContrastBtn.removeEventListener('click', onHighContrast);
      dom.perfHudBtn.removeEventListener('click', onPerfHud);
      dom.telemetryBtn.removeEventListener('click', onTelemetry);
      dom.perfReportBtn.removeEventListener('click', onPerfReport);
      dom.muteBtn.removeEventListener('click', onMute);
      dom.monoBtn.removeEventListener('click', onMono);
      dom.captionsBtn.removeEventListener('click', onCaptions);
      dom.masterRange.removeEventListener('input', onMasterInput);
      dom.effectsRange.removeEventListener('input', onEffectsInput);
      dom.walkModeBtn.removeEventListener('click', onWalkMode);
      dom.flyModeBtn.removeEventListener('click', onFlyMode);
      dom.sensRange.removeEventListener('input', onSensInput);
      dom.invertYBtn.removeEventListener('click', onInvertY);
      dom.holdToggleBtn.removeEventListener('click', onHoldToggle);
      for (const hnd of [
        ...scaleHandlers,
        ...presetHandlers,
        ...qualityPresetHandlers,
        ...launcherHandlers,
      ]) {
        hnd.btn.removeEventListener('click', hnd.fn);
      }
      clearTimeout(highlightTimer);
      doc.removeEventListener(OPTIONS_PERF_HUD_EVENT, onPerfHudEvent);
      doc.removeEventListener(AUDIO_MUTE_CHANGE_EVENT, onAudioMuteEvent);
      doc.removeEventListener(AUDIO_CAPTIONS_CHANGE_EVENT, onAudioCaptionsEvent);
    },
  };
}
