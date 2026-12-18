// DOM creation, rendering, and clipboard export for `sound-mixer/boot.ts`.
import { isCleanViewActive, localizeShortcutLabel } from '../../keyboard-guards.ts';
import {
  type AcousticEnvironmentBadge,
  DEFAULT_SOUND_MIXER_STATE,
  isSoundMixerCleanViewActive,
  SOUND_MIXER_CHANNELS,
  SOUND_MIXER_PRESETS,
  type SoundMixerEngineChip,
  type SoundMixerGeneratorSoundscape,
  type SoundMixerHabitatStatus,
  type SoundMixerPresetId,
  type SoundMixerState,
  shouldToggleSoundMixer,
} from '../model.ts';
import { acquireStyle, safeCall } from './styles.ts';
import type { SoundMixerDomRefs } from './types.ts';

export function createSoundMixerDomRefs(): SoundMixerDomRefs {
  return {
    rootEl: null,
    pillBtn: null,
    panelEl: null,
    badgeEl: null,
    badgeTitleEl: null,
    badgeDetailEl: null,
    habitatStripEl: null,
    atmoPillEl: null,
    stripPillEl: null,
    soundscapeHeadEl: null,
    soundscapeLayersEl: null,
    copySnapshotBtn: null,
    liveStatusEl: null,
    muteBtn: null,
    monoBtn: null,
    presetBtns: new Map(),
    chipEls: new Map(),
    sliderInputs: new Map(),
    sliderVals: new Map(),
  };
}

interface SoundMixerDomMountDeps {
  readonly doc: Document;
  readonly mountTrigger: boolean;
  readonly getState: () => SoundMixerState;
  readonly getEnvironment: () => AcousticEnvironmentBadge;
  readonly getHabitatStatus: () => SoundMixerHabitatStatus;
  readonly readTelemetry: () => readonly SoundMixerEngineChip[];
  readonly toggleExpanded: () => boolean;
  readonly setExpanded: (next: boolean) => void;
  readonly applyPreset: (id: SoundMixerPresetId) => SoundMixerState;
  readonly commitState: (
    next: SoundMixerState,
    syncA11yMono?: boolean,
    broadcastMute?: boolean,
  ) => SoundMixerState;
  readonly setLiveAnnouncement: (msg: string) => void;
  readonly copyMixSnapshot: () => Promise<boolean>;
}

export function mountSoundMixerDom(
  dom: SoundMixerDomRefs,
  deps: SoundMixerDomMountDeps,
): () => void {
  const { doc, mountTrigger } = deps;
  const releaseStyle = acquireStyle(doc);
  const env = deps.getEnvironment();
  const habitatStatus = deps.getHabitatStatus();
  const state = deps.getState();

  const rootEl = doc.createElement('div');
  rootEl.className = 'aw-sm-root';
  rootEl.dataset.panel = 'sound-mixer';
  rootEl.setAttribute('role', 'region');
  rootEl.setAttribute('aria-label', 'Soundscape and acoustic mixer');
  if (!mountTrigger) rootEl.hidden = true;
  dom.rootEl = rootEl;

  if (mountTrigger) {
    const pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-sm-pill';
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.addEventListener('click', () => deps.toggleExpanded());
    dom.pillBtn = pillBtn;
  }

  const panelEl = doc.createElement('div');
  panelEl.className = 'aw-sm-panel';
  panelEl.hidden = true;
  dom.panelEl = panelEl;

  const head = doc.createElement('div');
  head.className = 'aw-sm-head';
  const title = doc.createElement('h2');
  title.className = 'aw-sm-title';
  title.textContent = 'Soundscape & Acoustic Mixer';
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-sm-btn';
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', () => {
    deps.setExpanded(false);
    if (!isCleanViewActive(doc) && !isSoundMixerCleanViewActive(doc)) dom.pillBtn?.focus?.();
  });
  head.appendChild(title);
  head.appendChild(closeBtn);

  const badgeEl = doc.createElement('div');
  badgeEl.className = 'aw-sm-badge';
  badgeEl.dataset.kind = env.kind;
  const badgeTitleEl = doc.createElement('span');
  badgeTitleEl.className = 'aw-sm-badge-title';
  const badgeDetailEl = doc.createElement('span');
  badgeDetailEl.className = 'aw-sm-badge-detail';
  const habitatStripEl = doc.createElement('div');
  habitatStripEl.className = 'aw-sm-habitat-strip';
  habitatStripEl.dataset.atmosphere = habitatStatus.atmosphereMode;
  habitatStripEl.dataset.strip = habitatStatus.stripKind;
  habitatStripEl.setAttribute('aria-label', 'Habitat acoustic status');
  const atmoPillEl = doc.createElement('span');
  atmoPillEl.className = 'aw-sm-atmo-pill';
  atmoPillEl.dataset.atmosphere = habitatStatus.atmosphereMode;
  const stripPillEl = doc.createElement('span');
  stripPillEl.className = 'aw-sm-strip-pill';
  stripPillEl.dataset.strip = habitatStatus.stripKind;
  habitatStripEl.appendChild(atmoPillEl);
  habitatStripEl.appendChild(stripPillEl);
  badgeEl.appendChild(badgeTitleEl);
  badgeEl.appendChild(badgeDetailEl);
  badgeEl.appendChild(habitatStripEl);
  dom.badgeEl = badgeEl;
  dom.badgeTitleEl = badgeTitleEl;
  dom.badgeDetailEl = badgeDetailEl;
  dom.habitatStripEl = habitatStripEl;
  dom.atmoPillEl = atmoPillEl;
  dom.stripPillEl = stripPillEl;

  const soundscapeBox = doc.createElement('div');
  soundscapeBox.className = 'aw-sm-soundscape';
  soundscapeBox.dataset.smSoundscape = 'true';
  soundscapeBox.setAttribute('aria-label', 'Active generator procedural audio layers');
  const soundscapeHeadEl = doc.createElement('span');
  soundscapeHeadEl.className = 'aw-sm-soundscape-head';
  const soundscapeLayersEl = doc.createElement('div');
  soundscapeLayersEl.className = 'aw-sm-layers';
  soundscapeLayersEl.dataset.smLayers = 'true';
  soundscapeBox.appendChild(soundscapeHeadEl);
  soundscapeBox.appendChild(soundscapeLayersEl);
  dom.soundscapeHeadEl = soundscapeHeadEl;
  dom.soundscapeLayersEl = soundscapeLayersEl;

  const telemetryRow = doc.createElement('div');
  telemetryRow.className = 'aw-sm-telemetry';
  telemetryRow.setAttribute('aria-label', 'Active audio engines');
  for (const chip of deps.readTelemetry()) {
    const el = doc.createElement('span');
    el.className = 'aw-sm-chip';
    el.dataset.chip = chip.id;
    el.dataset.active = String(chip.active);
    dom.chipEls.set(chip.id, el);
    telemetryRow.appendChild(el);
  }

  const presetsLabel = doc.createElement('span');
  presetsLabel.className = 'aw-sm-section-label';
  presetsLabel.textContent = 'Acoustic Presets';
  const presetsGroup = doc.createElement('div');
  presetsGroup.className = 'aw-sm-presets';
  presetsGroup.setAttribute('role', 'group');
  presetsGroup.setAttribute('aria-label', 'Acoustic presets');
  for (const preset of SOUND_MIXER_PRESETS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-sm-preset-btn';
    btn.dataset.preset = preset.id;
    btn.title = preset.description;
    btn.textContent = preset.shortLabel;
    btn.setAttribute('aria-label', `${preset.label}: ${preset.description}`);
    btn.setAttribute('aria-pressed', String(state.preset === preset.id));
    btn.addEventListener('click', () => {
      deps.applyPreset(preset.id);
    });
    dom.presetBtns.set(preset.id, btn);
    presetsGroup.appendChild(btn);
  }

  const liveStatusEl = doc.createElement('div');
  liveStatusEl.className = 'aw-sm-live';
  liveStatusEl.setAttribute('role', 'status');
  liveStatusEl.setAttribute('aria-live', 'polite');
  dom.liveStatusEl = liveStatusEl;

  const sliders = doc.createElement('div');
  sliders.className = 'aw-sm-sliders';
  for (const ch of SOUND_MIXER_CHANNELS) {
    const row = doc.createElement('div');
    row.className = 'aw-sm-row';
    const inputId = `aw-sm-range-${ch.id}`;
    const label = doc.createElement('label');
    label.className = 'aw-sm-row-label';
    label.htmlFor = inputId;
    label.textContent = ch.label;
    const valSpan = doc.createElement('span');
    valSpan.className = 'aw-sm-row-val';
    const input = doc.createElement('input');
    input.id = inputId;
    input.type = 'range';
    input.className = 'aw-sm-range';
    input.min = '0';
    input.max = '100';
    input.step = '1';
    input.setAttribute('aria-label', `${ch.label} volume`);
    input.addEventListener('input', () => {
      const nextVal = Number(input.value) / 100;
      deps.commitState({ ...deps.getState(), [ch.id]: nextVal });
    });
    dom.sliderInputs.set(ch.id, input);
    dom.sliderVals.set(ch.id, valSpan);
    row.appendChild(label);
    row.appendChild(valSpan);
    row.appendChild(input);
    sliders.appendChild(row);
  }

  const actions = doc.createElement('div');
  actions.className = 'aw-sm-actions';
  const muteBtn = doc.createElement('button');
  muteBtn.type = 'button';
  muteBtn.className = 'aw-sm-btn';
  muteBtn.addEventListener('click', () => {
    const cur = deps.getState();
    deps.commitState({ ...cur, muted: !cur.muted });
  });
  dom.muteBtn = muteBtn;

  const monoBtn = doc.createElement('button');
  monoBtn.type = 'button';
  monoBtn.className = 'aw-sm-btn';
  monoBtn.setAttribute('role', 'switch');
  monoBtn.addEventListener('click', () => {
    const cur = deps.getState();
    deps.commitState({ ...cur, mono: !cur.mono }, true);
  });
  dom.monoBtn = monoBtn;

  const resetBtn = doc.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'aw-sm-btn';
  resetBtn.textContent = 'Reset';
  resetBtn.addEventListener('click', () => {
    deps.setLiveAnnouncement('Reset to Explorer Balanced preset');
    deps.commitState({ ...DEFAULT_SOUND_MIXER_STATE }, true);
  });

  const copySnapshotBtn = doc.createElement('button');
  copySnapshotBtn.type = 'button';
  copySnapshotBtn.className = 'aw-sm-btn';
  copySnapshotBtn.setAttribute('data-sm-action', 'copy-snapshot');
  copySnapshotBtn.textContent = 'Copy Mix Snapshot';
  copySnapshotBtn.addEventListener('click', () => {
    void deps.copyMixSnapshot();
  });
  dom.copySnapshotBtn = copySnapshotBtn;

  actions.appendChild(muteBtn);
  actions.appendChild(monoBtn);
  actions.appendChild(resetBtn);
  actions.appendChild(copySnapshotBtn);

  panelEl.appendChild(head);
  panelEl.appendChild(badgeEl);
  panelEl.appendChild(soundscapeBox);
  panelEl.appendChild(telemetryRow);
  panelEl.appendChild(presetsLabel);
  panelEl.appendChild(presetsGroup);
  panelEl.appendChild(sliders);
  panelEl.appendChild(actions);
  panelEl.appendChild(liveStatusEl);

  if (dom.pillBtn) rootEl.appendChild(dom.pillBtn);
  rootEl.appendChild(panelEl);

  const onRootKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    const isPlainCleanViewKey =
      keyEv.code === 'KeyH' && !keyEv.altKey && !keyEv.shiftKey && !keyEv.ctrlKey && !keyEv.metaKey;
    const isEscape = keyEv.code === 'Escape' || keyEv.key === 'Escape';
    if (!isEscape && !isPlainCleanViewKey && !shouldToggleSoundMixer(keyEv, doc)) {
      ev.stopPropagation();
    }
  };
  rootEl.addEventListener('keydown', onRootKeyDown);
  (doc.body ?? doc.documentElement)?.appendChild(rootEl);

  return () => {
    safeCall(() => rootEl.removeEventListener('keydown', onRootKeyDown));
    safeCall(() => rootEl.remove?.());
    dom.rootEl = null;
    dom.pillBtn = null;
    dom.panelEl = null;
    dom.badgeEl = null;
    dom.badgeTitleEl = null;
    dom.badgeDetailEl = null;
    dom.habitatStripEl = null;
    dom.atmoPillEl = null;
    dom.stripPillEl = null;
    dom.soundscapeHeadEl = null;
    dom.soundscapeLayersEl = null;
    dom.copySnapshotBtn = null;
    dom.liveStatusEl = null;
    dom.muteBtn = null;
    dom.monoBtn = null;
    dom.presetBtns.clear();
    dom.chipEls.clear();
    dom.sliderInputs.clear();
    dom.sliderVals.clear();
    safeCall(releaseStyle);
  };
}

interface SoundMixerRenderInput {
  readonly doc: Document | null;
  readonly win: Window | null;
  readonly expanded: boolean;
  readonly state: SoundMixerState;
  readonly env: AcousticEnvironmentBadge;
  readonly habitatStatus: SoundMixerHabitatStatus;
  readonly generatorSoundscape: SoundMixerGeneratorSoundscape;
  readonly telemetry: readonly SoundMixerEngineChip[];
  readonly liveAnnouncement: string;
}

export function renderSoundMixerDom(dom: SoundMixerDomRefs, input: SoundMixerRenderInput): void {
  const { pillBtn } = dom;
  if (!pillBtn) return;
  const { doc, win, expanded, state, env, habitatStatus, generatorSoundscape, telemetry } = input;

  pillBtn.setAttribute('aria-expanded', String(expanded));
  const pct = Math.round(state.master * 100);
  const mixerKey = localizeShortcutLabel('Alt+Shift+4', win?.navigator);
  pillBtn.textContent = state.muted
    ? `Mixer · Muted · ${env.shortLabel} (${mixerKey})`
    : `Mixer · ${pct}% · ${env.shortLabel} (${mixerKey})`;

  if (dom.badgeEl && dom.badgeTitleEl && dom.badgeDetailEl) {
    dom.badgeEl.dataset.kind = env.kind;
    dom.badgeTitleEl.textContent = env.label;
    dom.badgeDetailEl.textContent = env.detail;
  }
  if (dom.habitatStripEl && dom.atmoPillEl && dom.stripPillEl) {
    dom.habitatStripEl.dataset.atmosphere = habitatStatus.atmosphereMode;
    dom.habitatStripEl.dataset.strip = habitatStatus.stripKind;
    dom.atmoPillEl.dataset.atmosphere = habitatStatus.atmosphereMode;
    dom.atmoPillEl.textContent = habitatStatus.atmosphereLabel;
    const showStrip = habitatStatus.stripKind !== 'open-ring';
    dom.stripPillEl.hidden = !showStrip;
    dom.stripPillEl.dataset.strip = habitatStatus.stripKind;
    dom.stripPillEl.textContent = showStrip ? habitatStatus.stripLabel : '';
  }
  if (
    dom.soundscapeHeadEl &&
    dom.soundscapeLayersEl &&
    doc &&
    typeof doc.createElement === 'function'
  ) {
    dom.soundscapeHeadEl.textContent = generatorSoundscape.mutedReason
      ? `${generatorSoundscape.profileLabel} · ${generatorSoundscape.mutedReason}`
      : `Generator Soundscape: ${generatorSoundscape.profileLabel}`;
    dom.soundscapeLayersEl.textContent = '';
    if (generatorSoundscape.layers.length === 0) {
      const chip = doc.createElement('span');
      chip.className = 'aw-sm-layer-chip';
      chip.dataset.muted = 'true';
      chip.textContent = generatorSoundscape.mutedReason ?? 'Silent';
      dom.soundscapeLayersEl.appendChild(chip);
    } else {
      for (const layer of generatorSoundscape.layers) {
        const chip = doc.createElement('span');
        chip.className = 'aw-sm-layer-chip';
        chip.dataset.layer = layer;
        chip.textContent = layer;
        dom.soundscapeLayersEl.appendChild(chip);
      }
    }
  }
  for (const chip of telemetry) {
    const el = dom.chipEls.get(chip.id);
    if (!el) continue;
    el.dataset.active = String(chip.active);
    const isOptionalChip =
      chip.id === 'builders-gate' ||
      chip.id === 'transit' ||
      chip.id === 'soaring' ||
      chip.id === 'excavation' ||
      chip.id === 'cave-drip' ||
      chip.id === 'aurora-choir' ||
      chip.id === 'tidal-estuary' ||
      chip.id === 'redwood-canopy' ||
      chip.id === 'obsidian-steppe' ||
      chip.id === 'coral-lagoon' ||
      chip.id === 'salar-saltflats';
    el.hidden = isOptionalChip && !chip.active;
    el.textContent = chip.id === 'mute' ? chip.label : `${chip.label}: ${chip.detail}`;
  }
  for (const preset of SOUND_MIXER_PRESETS) {
    const btn = dom.presetBtns.get(preset.id);
    if (btn) btn.setAttribute('aria-pressed', String(state.preset === preset.id));
  }
  for (const ch of SOUND_MIXER_CHANNELS) {
    const val = state[ch.id];
    const valPct = Math.round(val * 100);
    const inputEl = dom.sliderInputs.get(ch.id);
    if (inputEl) inputEl.value = String(valPct);
    const out = dom.sliderVals.get(ch.id);
    if (out) out.textContent = `${valPct}%`;
  }
  if (dom.muteBtn) {
    dom.muteBtn.setAttribute('aria-pressed', String(state.muted));
    dom.muteBtn.textContent = state.muted ? 'Unmute All' : 'Mute All';
  }
  if (dom.monoBtn) {
    dom.monoBtn.setAttribute('aria-checked', String(state.mono));
    dom.monoBtn.textContent = state.mono ? 'Mono: On' : 'Mono: Off';
  }
  if (dom.liveStatusEl) {
    dom.liveStatusEl.textContent = input.liveAnnouncement;
  }
}

export async function copySnapshotTextWithFallback(
  text: string,
  doc: Document | null,
  copyTextOpt?: (text: string) => Promise<void> | void,
): Promise<boolean> {
  let copied = false;
  if (typeof copyTextOpt === 'function') {
    try {
      await copyTextOpt(text);
      copied = true;
    } catch {
      copied = false;
    }
  } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = false;
    }
  }
  if (!copied && doc && typeof doc.createElement === 'function') {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    if (ta.style) {
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
    }
    (doc.body ?? doc.documentElement)?.appendChild?.(ta);
    try {
      ta.select?.();
      copied = Boolean(
        (doc as unknown as { execCommand?: (cmd: string) => boolean }).execCommand?.('copy'),
      );
    } catch {
      copied = false;
    } finally {
      ta.remove?.();
    }
  }
  return copied;
}
