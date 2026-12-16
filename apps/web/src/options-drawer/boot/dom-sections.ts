// Quick Habitat/World, Audio & Captions Mix, and Comfort & A11y sections (`#6955`).
import type { Quality } from '@arcward/core';
import type { A11yPreferences } from '@arcward/ui';
import type { App } from '../../app.ts';
import { attachOptionsChromeCaps } from '../../chrome-caps/ui-triggers.ts';
import { navigateRingUrl } from '../../skeleton/spa-ring-nav.ts';
import { renderLifeDensityControl } from '../life-density.ts';
import { renderLivingRingGuideSection } from '../living-ring-guide-dom.ts';
import {
  DEFAULT_CAMERA_FOV_DEG,
  MAX_CAMERA_FOV_DEG,
  MIN_CAMERA_FOV_DEG,
  saveOptionsPreferences,
} from '../preferences.ts';
import { createOptionsSlider } from './helpers.ts';
import type { HabitatPresetId, OptionsRuntimeState } from './types.ts';

interface QuickWorldParams {
  readonly app: App;
  readonly doc: Document;
  readonly win: Window | undefined;
  readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
  readonly state: OptionsRuntimeState;
  readonly lowStart: boolean;
  readonly initialSearch: string;
  readonly removers: Array<() => void>;
  readonly navigateOverride?: (url: string) => void;
  readonly onSelectHabitat: (presetId: HabitatPresetId) => Promise<boolean>;
}

/** Builds the Habitat & Visual Quality section including Living Ring Density controls. */
export function buildQuickWorldSection(params: QuickWorldParams): HTMLElement {
  const {
    app,
    doc,
    win,
    storage,
    state,
    lowStart,
    initialSearch,
    removers,
    navigateOverride,
    onSelectHabitat,
  } = params;
  const quickWorld = doc.createElement('section');
  quickWorld.className = 'aw-opt-section';
  const worldHeading = doc.createElement('h3');
  worldHeading.className = 'aw-opt-section-title';
  worldHeading.textContent = 'Habitat & Visual Quality';

  const habRow = doc.createElement('div');
  habRow.className = 'aw-opt-quick-row';
  const habitatDefs: ReadonlyArray<{ id: HabitatPresetId; label: string }> = [
    { id: 'open', label: 'Open Ring' },
    { id: 'closed-habitat', label: 'Closed Habitat' },
    { id: 'banded-habitat', label: '3-Land / 3-Window Habitat' },
  ];
  for (const hDef of habitatDefs) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-opt-btn';
    btn.dataset.habitat = hDef.id;
    btn.setAttribute('aria-pressed', hDef.id === state.currentHabitat ? 'true' : 'false');
    btn.textContent = hDef.label;
    const onClick = () => void onSelectHabitat(hDef.id);
    btn.addEventListener('click', onClick);
    removers.push(() => btn.removeEventListener('click', onClick));
    state.refs.habitatButtons.set(hDef.id, btn);
    habRow.appendChild(btn);
  }

  const qualRow = doc.createElement('div');
  qualRow.className = 'aw-opt-quick-row';
  for (const q of ['high', 'low'] as readonly Quality[]) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-opt-btn';
    btn.dataset.quality = q;
    btn.setAttribute('aria-pressed', (lowStart ? q === 'low' : q === 'high') ? 'true' : 'false');
    btn.textContent = q === 'high' ? 'Quality: High' : 'Quality: Low';
    const onQual = () => {
      if (!win?.location) return;
      const u = new URL(win.location.href || 'https://arcward.app/');
      u.searchParams.set('q', q);
      const rel = `${u.pathname}${u.search}${u.hash}`;
      if (typeof navigateOverride === 'function') navigateOverride(rel);
      else navigateRingUrl(rel, { app, win });
    };
    btn.addEventListener('click', onQual);
    removers.push(() => btn.removeEventListener('click', onQual));
    qualRow.appendChild(btn);
  }

  const qualNote = doc.createElement('p');
  qualNote.className = 'aw-opt-quality-note';
  qualNote.textContent =
    'Quality: Low draws grass to 30 m (vs 90 m), trees to 1.5 km (vs 3 km), 2x1024 shadows (vs 4x2048), lighter water & clouds, and pauses Living Ring extras to stay within laptop budgets.';

  quickWorld.appendChild(worldHeading);
  quickWorld.appendChild(habRow);
  quickWorld.appendChild(qualRow);
  quickWorld.appendChild(qualNote);
  state.resetDensity = renderLifeDensityControl(
    doc,
    quickWorld,
    state.prefs,
    removers,
    (mode, save) => {
      state.prefs = { ...state.prefs, lifeDensity: mode };
      if (save) saveOptionsPreferences(state.prefs, storage);
    },
    false,
    { lowStart, search: initialSearch },
  );
  renderLivingRingGuideSection(doc, quickWorld);
  state.refs.quickWorldBoxEl = quickWorld;
  return quickWorld;
}

interface QuickAudioParams {
  readonly doc: Document;
  readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
  readonly state: OptionsRuntimeState;
  readonly removers: Array<() => void>;
  readonly onToggleMute: () => void;
  readonly onCommitA11y: (patch: Partial<A11yPreferences>) => void;
  readonly syncUi: () => void;
}

/** Builds the Audio & Captions Mix quick controls section. */
export function buildQuickAudioSection(params: QuickAudioParams): HTMLElement {
  const { doc, storage, state, removers, onToggleMute, onCommitA11y, syncUi } = params;
  const quickAudio = doc.createElement('section');
  quickAudio.className = 'aw-opt-section';
  const audioHeading = doc.createElement('h3');
  audioHeading.className = 'aw-opt-section-title';
  audioHeading.textContent = 'Audio & Captions Mix';
  const audioBtnRow = doc.createElement('div');
  audioBtnRow.className = 'aw-opt-quick-row';

  const muteBtn = doc.createElement('button');
  muteBtn.type = 'button';
  muteBtn.className = 'aw-opt-btn';
  muteBtn.dataset.role = 'mute-audio';
  const onMuteClick = () => onToggleMute();
  muteBtn.addEventListener('click', onMuteClick);
  removers.push(() => muteBtn.removeEventListener('click', onMuteClick));
  state.refs.muteBtnRef = muteBtn;

  const monoBtn = doc.createElement('button');
  monoBtn.type = 'button';
  monoBtn.className = 'aw-opt-btn';
  monoBtn.dataset.a11yToggle = 'monoAudio';
  monoBtn.textContent = 'Mono Audio';
  const onMonoClick = () => {
    onCommitA11y({ monoAudio: !state.a11yPrefs.monoAudio });
    syncUi();
  };
  monoBtn.addEventListener('click', onMonoClick);
  removers.push(() => monoBtn.removeEventListener('click', onMonoClick));
  state.refs.a11yToggleButtons.set('monoAudio', monoBtn);
  audioBtnRow.appendChild(muteBtn);
  audioBtnRow.appendChild(monoBtn);

  const audioSliders = doc.createElement('div');
  audioSliders.className = 'aw-opt-slider-grid';
  const ambS = createOptionsSlider(
    doc,
    removers,
    'ambienceGain',
    'Ambience Volume',
    0,
    100,
    5,
    Math.round(state.a11yPrefs.ambienceGain * 100),
    (pct) => {
      if (state.prefs.audioMuted && pct > 0) state.prefs = { ...state.prefs, audioMuted: false };
      saveOptionsPreferences(state.prefs, storage);
      onCommitA11y({ ambienceGain: pct / 100 });
      syncUi();
    },
  );
  state.refs.ambienceSliderEl = ambS.input;
  state.refs.ambienceValueEl = ambS.valEl;

  const effS = createOptionsSlider(
    doc,
    removers,
    'effectsGain',
    'Effects Volume',
    0,
    100,
    5,
    Math.round(state.a11yPrefs.effectsGain * 100),
    (pct) => {
      if (state.prefs.audioMuted && pct > 0) state.prefs = { ...state.prefs, audioMuted: false };
      saveOptionsPreferences(state.prefs, storage);
      onCommitA11y({ effectsGain: pct / 100 });
      syncUi();
    },
  );
  state.refs.effectsSliderEl = effS.input;
  state.refs.effectsValueEl = effS.valEl;

  const uiS = createOptionsSlider(
    doc,
    removers,
    'uiGain',
    'UI Cue Volume',
    0,
    100,
    5,
    Math.round(state.a11yPrefs.uiGain * 100),
    (pct) => {
      onCommitA11y({ uiGain: pct / 100 });
      syncUi();
    },
  );
  state.refs.uiVolSliderEl = uiS.input;
  state.refs.uiVolValueEl = uiS.valEl;

  const capS = createOptionsSlider(
    doc,
    removers,
    'captionScale',
    'Captions Scale',
    85,
    160,
    5,
    Math.round(state.a11yPrefs.captionScale * 100),
    (pct) => {
      onCommitA11y({ captionScale: pct / 100 });
      syncUi();
    },
  );
  state.refs.captionScaleSliderEl = capS.input;
  state.refs.captionScaleValueEl = capS.valEl;

  audioSliders.appendChild(ambS.wrap);
  audioSliders.appendChild(effS.wrap);
  audioSliders.appendChild(uiS.wrap);
  audioSliders.appendChild(capS.wrap);
  quickAudio.appendChild(audioHeading);
  quickAudio.appendChild(audioBtnRow);
  quickAudio.appendChild(audioSliders);
  state.refs.quickAudioBoxEl = quickAudio;
  return quickAudio;
}

interface QuickComfortParams {
  readonly app: App;
  readonly doc: Document;
  readonly win: Window | undefined;
  readonly state: OptionsRuntimeState;
  readonly quickAudio: HTMLElement;
  readonly removers: Array<() => void>;
  readonly onCommitA11y: (patch: Partial<A11yPreferences>) => void;
  readonly onSetFovDeg: (fovDeg: number) => number;
  readonly syncUi: () => void;
}

/** Builds the Comfort & Accessibility quick controls section including FOV & Chrome Caps. */
export function buildQuickComfortSection(params: QuickComfortParams): HTMLElement {
  const { app, doc, win, state, quickAudio, removers, onCommitA11y, onSetFovDeg, syncUi } = params;

  const quickComfort = doc.createElement('section');
  quickComfort.className = 'aw-opt-section';
  const comfortHeading = doc.createElement('h3');
  comfortHeading.className = 'aw-opt-section-title';
  comfortHeading.textContent = 'Comfort & Accessibility';
  const comfortRow = doc.createElement('div');
  comfortRow.className = 'aw-opt-quick-row';

  const comfortDefs: ReadonlyArray<{
    key: 'highContrast' | 'reducedMotion' | 'softenFlashes' | 'holdToToggleInput';
    label: string;
  }> = [
    { key: 'highContrast', label: 'High Contrast' },
    { key: 'reducedMotion', label: 'Reduced Motion' },
    { key: 'softenFlashes', label: 'Soften Flashes' },
    { key: 'holdToToggleInput', label: 'Hold-to-Toggle Keys' },
  ];
  for (const cDef of comfortDefs) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-opt-btn';
    btn.dataset.a11yToggle = cDef.key;
    btn.textContent = cDef.label;
    const onClick = () => {
      onCommitA11y({ [cDef.key]: !state.a11yPrefs[cDef.key] });
      syncUi();
    };
    btn.addEventListener('click', onClick);
    removers.push(() => btn.removeEventListener('click', onClick));
    state.refs.a11yToggleButtons.set(cDef.key, btn);
    comfortRow.appendChild(btn);
  }

  const comfortSliders = doc.createElement('div');
  comfortSliders.className = 'aw-opt-slider-grid';
  const scaleS = createOptionsSlider(
    doc,
    removers,
    'uiScale',
    'HUD Scale',
    75,
    200,
    5,
    Math.round(state.a11yPrefs.uiScale * 100),
    (pct) => {
      onCommitA11y({ uiScale: pct / 100 });
      syncUi();
    },
  );
  state.refs.uiScaleSliderEl = scaleS.input;
  state.refs.uiScaleValueEl = scaleS.valEl;
  comfortSliders.appendChild(scaleS.wrap);

  const fovWrap = doc.createElement('div');
  fovWrap.className = 'aw-opt-slider-item';
  const fovTop = doc.createElement('div');
  fovTop.className = 'aw-opt-head';
  const fovLbl = doc.createElement('label');
  fovLbl.setAttribute('for', 'aw-opt-fov-input');
  fovLbl.textContent = 'Field of View';
  const fovRight = doc.createElement('span');
  fovRight.className = 'aw-opt-slider-head-right';
  const fovVal = doc.createElement('span');
  fovVal.dataset.role = 'fov-value';
  fovVal.textContent = `${state.prefs.fovDeg}°`;
  const fovResetBtn = doc.createElement('button');
  fovResetBtn.type = 'button';
  fovResetBtn.className = 'aw-opt-btn aw-opt-fov-reset';
  fovResetBtn.dataset.role = 'reset-fov';
  fovResetBtn.setAttribute('aria-label', `Reset Field of View to ${DEFAULT_CAMERA_FOV_DEG}°`);
  fovResetBtn.textContent = 'Reset';
  fovResetBtn.disabled = state.prefs.fovDeg === DEFAULT_CAMERA_FOV_DEG;
  const onFovReset = () => onSetFovDeg(DEFAULT_CAMERA_FOV_DEG);
  fovResetBtn.addEventListener('click', onFovReset);
  removers.push(() => fovResetBtn.removeEventListener('click', onFovReset));
  fovRight.appendChild(fovVal);
  fovRight.appendChild(fovResetBtn);
  fovTop.appendChild(fovLbl);
  fovTop.appendChild(fovRight);

  const fovInput = doc.createElement('input');
  fovInput.id = 'aw-opt-fov-input';
  fovInput.type = 'range';
  fovInput.min = String(MIN_CAMERA_FOV_DEG);
  fovInput.max = String(MAX_CAMERA_FOV_DEG);
  fovInput.step = '1';
  fovInput.value = String(state.prefs.fovDeg);
  fovInput.dataset.optSlider = 'fovDeg';
  fovInput.setAttribute('aria-label', 'Field of View');
  const onFovInput = () => {
    const n = Number(fovInput.value);
    if (!Number.isFinite(n)) return;
    onSetFovDeg(n);
  };
  fovInput.addEventListener('input', onFovInput);
  removers.push(() => fovInput.removeEventListener('input', onFovInput));
  fovWrap.appendChild(fovTop);
  fovWrap.appendChild(fovInput);
  state.refs.fovSliderEl = fovInput;
  state.refs.fovValueEl = fovVal;
  state.refs.fovResetBtnEl = fovResetBtn;
  comfortSliders.appendChild(fovWrap);

  quickComfort.appendChild(comfortHeading);
  quickComfort.appendChild(comfortRow);
  quickComfort.appendChild(comfortSliders);
  state.refs.quickComfortBoxEl = quickComfort;

  state.refs.chromeCapsHandle = attachOptionsChromeCaps({
    app,
    doc,
    win: win as Parameters<typeof attachOptionsChromeCaps>[0]['win'],
    pipHost: comfortRow,
    audioHost: quickAudio,
    onStatus(msg) {
      state.statusText = msg;
      if (state.refs.statusEl && !state.stopped) state.refs.statusEl.textContent = msg;
    },
  });
  removers.push(() => {
    state.refs.chromeCapsHandle?.dispose();
    state.refs.chromeCapsHandle = null;
  });

  return quickComfort;
}
