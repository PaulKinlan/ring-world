// Deterministic unit tests for `?flags=sound-mixer` (persistence, AudioDirector bus sync,
// acoustic environment badge classification, a11y mono sync, and Alt+Shift+4 hotkey guards).
import { DEFAULT_CATEGORY_GAINS, DEFAULT_MASTER_VOLUME } from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_A11Y_STORAGE_KEY } from '../audio/a11y-bridge.ts';
import flag, { SOUND_MIXER_FLAG } from '../flags/sound-mixer.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachSoundMixer, SOUND_MIXER_CSS } from './boot.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT_NAME,
  A11Y_SETTINGS_EVENT_NAME,
  AUDIO_DIRECTOR_STATUS_EVENT_NAME,
  type AudioDirectorBridgeLike,
  applySoundMixerPreset,
  classifyAcousticEnvironment,
  classifySoundMixerHabitatStatus,
  DEFAULT_SOUND_MIXER_STATE,
  detectSoundMixerPreset,
  extractDirectorTelemetry,
  formatSoundMixerSnapshotText,
  hasCuratedSoundscapeProfile,
  isSoundMixerCleanViewActive,
  loadSoundMixerState,
  MAX_SOUND_MIXER_STORAGE_BYTES,
  normalizeSoundMixerState,
  resolveSoundMixerBandPairs,
  resolveSoundMixerGeneratorSoundscape,
  SOUND_MIXER_PRESETS,
  SOUND_MIXER_STORAGE_KEY,
  type StorageLike,
  shouldCloseSoundMixerOnEscape,
  shouldToggleSoundMixer,
  wrapSoundMixerAbsS,
} from './model.ts';

function makeMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('sound-mixer (?flags=sound-mixer)', () => {
  it('stays opt-in off bare `/` defaults and registers cleanly in flag discovery', () => {
    expect(SOUND_MIXER_FLAG).toBe('sound-mixer');
    expect(flag.name).toBe('sound-mixer');
    expect(flag.configure).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(SOUND_MIXER_FLAG);
    expect(allFlags().some((f) => f.name === SOUND_MIXER_FLAG)).toBe(true);
  });

  it("classifies Open Ring, O'Neill Enclosed FDN Hall, and Vacuum Silence accurately", () => {
    const open = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const openEnv = classifyAcousticEnvironment(open);
    expect(openEnv.kind).toBe('open-ring');
    expect(openEnv.label).toBe('Open Ring');

    const oneill = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    expect(classifyAcousticEnvironment(oneill).kind).toBe('oneill-hall');

    const airless: RingSpec = {
      ...open,
      atmosphere: { ...open.atmosphere, density: 0 },
    };
    expect(classifyAcousticEnvironment(airless).kind).toBe('vacuum');
  });

  it('persists to localStorage, syncs all 5 channels + mono + mute to AudioDirector, and updates badge on ring swap', () => {
    const storage = makeMemoryStorage();
    storage.setItem(
      SOUND_MIXER_STORAGE_KEY,
      JSON.stringify({ master: 0.6, music: 0.4, mono: true, muted: false }),
    );
    expect(loadSoundMixerState(storage).master).toBe(0.6);
    expect(normalizeSoundMixerState({ master: 99, weather: -5 }).master).toBe(1);
    expect(normalizeSoundMixerState({ master: 99, weather: -5 }).weather).toBe(0);

    let currentSpec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const applied = {
      master: -1,
      categories: new Map<string, number>(),
      mono: false,
      muted: false,
    };
    const bridge: AudioDirectorBridgeLike = {
      setMuted(m) {
        applied.muted = m;
      },
      director: {
        setMasterVolume(v) {
          applied.master = v;
        },
        setCategoryGain(c, g) {
          applied.categories.set(c, g);
        },
        setMono(m) {
          applied.mono = m;
        },
      },
    };

    const app = {
      get spec() {
        return currentSpec;
      },
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachSoundMixer(app, {
      doc: null,
      win: null,
      storage,
      resolveDirector: () => bridge,
      mountHud: false,
    });

    expect(applied.master).toBe(0.6 * DEFAULT_MASTER_VOLUME);
    expect(applied.categories.get('ambience')).toBe(0.4 * DEFAULT_CATEGORY_GAINS.ambience);
    expect(applied.mono).toBe(true);
    expect(ctrl.getEnvironment().kind).toBe('open-ring');

    ctrl.setChannel('weather', 0.25);
    expect(applied.categories.get('weather')).toBe(0.25 * DEFAULT_CATEGORY_GAINS.weather);
    expect(loadSoundMixerState(storage).weather).toBe(0.25);

    ctrl.setMuted(true);
    expect(applied.muted).toBe(true);
    expect(ctrl.getState().muted).toBe(true);

    ctrl.resetDefaults();
    expect(ctrl.getState()).toEqual(DEFAULT_SOUND_MIXER_STATE);
    expect(applied.master).toBe(DEFAULT_SOUND_MIXER_STATE.master * DEFAULT_MASTER_VOLUME);
    expect(applied.muted).toBe(false);

    // Hot-swap into O'Neill Cylinder updates acoustic environment badge
    currentSpec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    for (const fn of ringListeners) fn({ spec: currentSpec } as unknown as AppRingUpdate);
    expect(ctrl.getEnvironment().kind).toBe('oneill-hall');

    ctrl.stop();
  });

  it('composes stored and live accessibility gains with each balanced bus, even across status sync', () => {
    const storage = makeMemoryStorage();
    storage.setItem(
      AUDIO_A11Y_STORAGE_KEY,
      JSON.stringify({ ambienceGain: 0.5, effectsGain: 0.2 }),
    );
    const doc = new EventTarget();
    const gains = new Map<string, number>();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const ctrl = attachSoundMixer({ spec } as unknown as App, {
      doc: doc as Document,
      win: null,
      storage,
      mountHud: false,
      resolveDirector: () => ({ director: { setCategoryGain: (c, g) => gains.set(c, g) } }),
    });
    const mix = DEFAULT_SOUND_MIXER_STATE;
    const base = DEFAULT_CATEGORY_GAINS;
    expect(Object.fromEntries(gains)).toEqual({
      ambience: mix.music * base.ambience * 0.5,
      echoStones: mix.music * base.echoStones * 0.2,
      stings: mix.music * base.stings * 0.2,
      soundscape: mix.habitat * base.soundscape * 0.5,
      fauna: mix.habitat * base.fauna * 0.2,
      footsteps: mix.movement * base.footsteps * 0.2,
      craft: mix.movement * base.craft * 0.2,
      weather: mix.weather * base.weather * 0.5,
    });
    doc.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT_NAME, { detail: { effectsGain: 0 } }),
    );
    expect(gains.get('fauna')).toBe(0);
    doc.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_EVENT_NAME, {
        detail: { active: true, preferences: { ambienceGain: 0.25 } },
      }),
    );
    ctrl.setChannel('habitat', 1);
    doc.dispatchEvent(new Event(AUDIO_DIRECTOR_STATUS_EVENT_NAME));
    expect(gains.get('soundscape')).toBe(base.soundscape * 0.25);
    expect(gains.get('fauna')).toBe(0);
    ctrl.stop();
  });

  it('prevents synchronous AudioDirector status recursion, avoids mute spam on slider moves, and syncs monoAudio with a11y-settings', () => {
    const storage = makeMemoryStorage();
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const doc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: { type: string; detail?: unknown }) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        for (const fn of listeners.get(ev.type) ?? []) {
          fn(ev as unknown as Event);
        }
        return true;
      },
    } as unknown as Document;

    let directorMuted = false;
    let setMutedCalls = 0;
    let directorMono = false;
    const bridge: AudioDirectorBridgeLike = {
      get muted() {
        return directorMuted;
      },
      setMuted(next) {
        setMutedCalls += 1;
        directorMuted = next;
        // Mirrors real apps/web/src/audio-director/boot.ts synchronously emitting status on setMuted().
        doc.dispatchEvent({
          type: AUDIO_DIRECTOR_STATUS_EVENT_NAME,
          detail: { muted: next },
        } as unknown as Event);
      },
      director: {
        setMasterVolume() {},
        setCategoryGain() {},
        setMono(m) {
          directorMono = m;
        },
      },
    };

    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const ctrl = attachSoundMixer({ spec } as unknown as App, {
      doc,
      win: null,
      storage,
      resolveDirector: () => bridge,
      mountHud: false,
    });

    // Initial sync did not redundantly call setMuted (both false)
    expect(setMutedCalls).toBe(0);

    // Toggling mute calls setMuted exactly once with zero recursion!
    ctrl.setMuted(true);
    expect(setMutedCalls).toBe(1);
    expect(directorMuted).toBe(true);

    // Dragging a volume slider must NOT re-call bridge.setMuted (zero spurious caption cues)
    ctrl.setChannel('music', 0.5);
    expect(setMutedCalls).toBe(1);

    // Hydrating a11y-settings via detail.preferences.monoAudio updates mixer + director cleanly
    doc.dispatchEvent({
      type: A11Y_SETTINGS_EVENT_NAME,
      detail: { preferences: { monoAudio: true } },
    } as unknown as Event);
    expect(ctrl.getState().mono).toBe(true);
    expect(directorMono).toBe(true);

    // Live a11y-settings-change via detail.monoAudio updates mixer cleanly
    doc.dispatchEvent({
      type: A11Y_SETTINGS_CHANGE_EVENT_NAME,
      detail: { monoAudio: false },
    } as unknown as Event);
    expect(ctrl.getState().mono).toBe(false);
    expect(directorMono).toBe(false);

    // Toggling mono from mixer dispatches { monoAudio: true } on A11Y_SETTINGS_CHANGE_EVENT_NAME
    ctrl.setMono(true);
    expect(
      dispatched.some(
        (d) =>
          d.type === A11Y_SETTINGS_CHANGE_EVENT_NAME &&
          (d.detail as { monoAudio?: unknown })?.monoAudio === true,
      ),
    ).toBe(true);

    ctrl.stop();
    expect(listeners.get(A11Y_SETTINGS_EVENT_NAME)?.size ?? 0).toBe(0);
    expect(listeners.get(A11Y_SETTINGS_CHANGE_EVENT_NAME)?.size ?? 0).toBe(0);
    expect(listeners.get(AUDIO_DIRECTOR_STATUS_EVENT_NAME)?.size ?? 0).toBe(0);
  });

  it('guards Alt+Shift+4 and capture-phase Escape against IME/229, ARIA editable targets, modals, Clean View & throwing DOM stubs (#2707)', () => {
    expect(shouldToggleSoundMixer({ code: 'Digit4' })).toBe(false);
    expect(shouldToggleSoundMixer({ code: 'Digit4', shiftKey: true })).toBe(false);
    expect(shouldToggleSoundMixer({ code: 'Digit4', altKey: true, shiftKey: true })).toBe(true);
    expect(
      shouldToggleSoundMixer({ code: 'Digit4', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleSoundMixer({ code: 'Digit4', altKey: true, shiftKey: true, isComposing: true }),
    ).toBe(false);
    expect(
      shouldToggleSoundMixer({ code: 'Digit4', altKey: true, shiftKey: true, keyCode: 229 }),
    ).toBe(false);
    expect(
      shouldToggleSoundMixer({ code: 'Digit4', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleSoundMixer({
        code: 'Digit4',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT' }],
      }),
    ).toBe(false);
    // Non-text `<input type="range">` mixer sliders still permit Alt+Shift+4 and Escape.
    expect(
      shouldToggleSoundMixer({
        code: 'Digit4',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT', type: 'range' }],
      }),
    ).toBe(true);
    expect(
      shouldCloseSoundMixerOnEscape({
        code: 'Escape',
        composedPath: () => [{ tagName: 'INPUT', type: 'range' }],
      }),
    ).toBe(true);
    // ARIA editable roles, text-node parentElement, and contentEditable modes block both shortcuts.
    for (const role of ['textbox', 'searchbox', 'combobox']) {
      const ariaNode = {
        tagName: 'DIV',
        getAttribute: (k: string) => (k === 'role' ? role : null),
      };
      expect(
        shouldToggleSoundMixer({ code: 'Digit4', altKey: true, shiftKey: true, target: ariaNode }),
      ).toBe(false);
      expect(shouldCloseSoundMixerOnEscape({ code: 'Escape', target: ariaNode })).toBe(false);
    }
    const textInsideEditable = {
      nodeType: 3,
      parentElement: { contentEditable: 'plaintext-only' },
    };
    expect(
      shouldToggleSoundMixer({
        code: 'Digit4',
        altKey: true,
        shiftKey: true,
        target: textInsideEditable,
      }),
    ).toBe(false);
    expect(shouldCloseSoundMixerOnEscape({ code: 'Escape', target: textInsideEditable })).toBe(
      false,
    );

    // Clean View (`html.aw-clean`, `body.aw-clean`, and `.aw-ui.aw-clean`) and modals (`dialog[open]` and `[aria-modal="true"]`) block both.
    const cleanHudDoc = {
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ({} as Element) : null),
    };
    const cleanRootDoc = {
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
    };
    const cleanBodyDoc = {
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
    };
    const ariaModalDoc = {
      querySelector: (sel: string) =>
        sel === '[aria-modal="true"]:not([hidden])' ? ({} as Element) : null,
    };
    const dialogModalDoc = {
      querySelector: (sel: string) => (sel === 'dialog[open]' ? ({} as Element) : null),
    };
    expect(isSoundMixerCleanViewActive(cleanBodyDoc)).toBe(true);
    for (const guardedDoc of [
      cleanHudDoc,
      cleanRootDoc,
      cleanBodyDoc,
      ariaModalDoc,
      dialogModalDoc,
    ]) {
      expect(
        shouldToggleSoundMixer({ code: 'Digit4', altKey: true, shiftKey: true }, guardedDoc),
      ).toBe(false);
      expect(shouldCloseSoundMixerOnEscape({ code: 'Escape' }, guardedDoc)).toBe(false);
    }

    // NO_ACTIVE_DOC isolation: background text input outside ownRoot does NOT trap Escape,
    // whereas an input inside ownRoot still blocks Escape.
    const bgInput = { tagName: 'INPUT', type: 'text' };
    const ownInput = { tagName: 'INPUT', type: 'text' };
    const ownRoot = { contains: (node: unknown) => node === ownInput };
    expect(
      shouldCloseSoundMixerOnEscape({ code: 'Escape' }, { activeElement: bgInput }, ownRoot),
    ).toBe(true);
    expect(
      shouldCloseSoundMixerOnEscape({ code: 'Escape' }, { activeElement: ownInput }, ownRoot),
    ).toBe(false);

    // Bare Escape checks: defaultPrevented, repeat, modifiers, IME/229.
    expect(shouldCloseSoundMixerOnEscape({ code: 'Escape' })).toBe(true);
    expect(shouldCloseSoundMixerOnEscape({ code: 'Escape', defaultPrevented: true })).toBe(false);
    expect(shouldCloseSoundMixerOnEscape({ code: 'Escape', repeat: true })).toBe(false);
    expect(shouldCloseSoundMixerOnEscape({ code: 'Escape', shiftKey: true })).toBe(false);
    expect(shouldCloseSoundMixerOnEscape({ code: 'Escape', isComposing: true })).toBe(false);
    expect(shouldCloseSoundMixerOnEscape({ code: 'Escape', keyCode: 229 })).toBe(false);

    // Throwing composedPath / activeElement / classList getters never crash guards.
    const throwingDoc = {
      get activeElement() {
        throw new Error('blocked');
      },
      documentElement: {
        classList: {
          contains() {
            throw new Error('blocked');
          },
        },
      },
    };
    expect(
      shouldToggleSoundMixer(
        {
          code: 'Digit4',
          altKey: true,
          shiftKey: true,
          composedPath() {
            throw new Error('blocked');
          },
        },
        throwingDoc,
      ),
    ).toBe(true);
  });

  it('mounts off top-center .aw-lock-hint, calls preventDefault on capture Escape, skips hidden focus in Clean View, and lets KeyH bubble (#2707)', () => {
    const storage = makeMemoryStorage();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    let cleanView = false;
    let ariaModal = false;
    let pillFocused = false;
    const handlers: { rootKeydown: ((ev: Event) => void) | null } = { rootKeydown: null };
    const winKeyListeners = new Set<(ev: Event) => void>();
    const created: Array<{
      tag: string;
      id: string;
      className: string;
      textContent: string;
      dataset: Record<string, string>;
    }> = [];

    const makeNode = (tag: string) => {
      const node = {
        tag,
        id: '',
        type: '',
        className: '',
        textContent: '',
        hidden: false,
        htmlFor: '',
        min: '',
        max: '',
        step: '',
        value: '',
        dataset: {} as Record<string, string>,
        children: [] as unknown[],
        setAttribute() {},
        appendChild(c: unknown) {
          this.children.push(c);
          return c;
        },
        focus() {
          if (this.className === 'aw-sm-pill') pillFocused = true;
        },
        addEventListener(type: string, fn: (ev: Event) => void) {
          if (this.className === 'aw-sm-root' && type === 'keydown') handlers.rootKeydown = fn;
        },
        removeEventListener(type: string, fn: (ev: Event) => void) {
          if (
            this.className === 'aw-sm-root' &&
            type === 'keydown' &&
            handlers.rootKeydown === fn
          ) {
            handlers.rootKeydown = null;
          }
        },
        remove() {},
      };
      created.push(node);
      return node;
    };

    const doc = {
      head: makeNode('head'),
      body: makeNode('body'),
      documentElement: { classList: { contains: (c: string) => cleanView && c === 'aw-clean' } },
      activeElement: null,
      createElement: (tag: string) => makeNode(tag),
      getElementById: (id: string) => created.find((n) => n.id === id) ?? null,
      querySelector: (sel: string) =>
        ariaModal && sel === '[aria-modal="true"]:not([hidden])' ? ({} as Element) : null,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => true,
    } as unknown as Document;

    const win = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        if (type === 'keydown') winKeyListeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        if (type === 'keydown') winKeyListeners.delete(fn);
      },
    } as unknown as Window;

    const ctrl = attachSoundMixer({ spec } as unknown as App, { doc, win, storage });
    ctrl.setExpanded(true);

    // Style clears .aw-lock-hint (`top: 64px`), PERFORMANCE (`right: 14px`), and progressive #3053 bottom-center captions/toasts.
    const styleEl = created.find((n) => n.tag === 'style');
    expect(styleEl?.textContent).toBe(SOUND_MIXER_CSS);
    expect(styleEl?.textContent).toContain('bottom: 14px;');
    expect(styleEl?.textContent).toContain('bottom: 64px;');
    expect(styleEl?.textContent).toContain('bottom: 68px;');
    expect(styleEl?.textContent).toContain('bottom: 112px;');
    expect(styleEl?.textContent).toContain('bottom: 116px;');
    expect(styleEl?.textContent).toContain('bottom: 152px;');
    expect(styleEl?.textContent).toContain('bottom: 162px;');
    expect(styleEl?.textContent).toContain('bottom: 198px;');
    expect(styleEl?.textContent).toContain(
      'body:where(:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-sm-root',
    );
    expect(styleEl?.textContent).toContain('right: 372px;');
    expect(styleEl?.textContent).toContain('flex-direction: column-reverse;');
    expect(styleEl?.textContent).toContain('@media (forced-colors: active)');
    expect(styleEl?.textContent).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styleEl?.textContent).not.toContain('top: 60px;');
    expect(styleEl?.textContent).not.toContain('top: 112px;');
    expect(styleEl?.textContent).not.toContain('left: 50%;');

    const rootEl = created.find((n) => n.className === 'aw-sm-root');
    expect(rootEl?.dataset.panel).toBe('sound-mixer');

    const dispatchWinKey = (over: Record<string, unknown>) => {
      let prevented = false;
      const ev = {
        code: '',
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault() {
          prevented = true;
          this.defaultPrevented = true;
        },
        ...over,
      };
      for (const fn of winKeyListeners) fn(ev as unknown as Event);
      return prevented;
    };

    // Escape yields to [aria-modal="true"] and Clean View without focusing hidden pill.
    ariaModal = true;
    expect(dispatchWinKey({ code: 'Escape' })).toBe(false);
    expect(ctrl.expanded).toBe(true);
    ariaModal = false;

    cleanView = true;
    expect(dispatchWinKey({ code: 'Escape' })).toBe(false);
    expect(ctrl.expanded).toBe(true);
    expect(pillFocused).toBe(false);
    cleanView = false;

    // Plain Escape closes panel, calls preventDefault(), and focuses pill.
    expect(dispatchWinKey({ code: 'Escape' })).toBe(true);
    expect(ctrl.expanded).toBe(false);
    expect(pillFocused).toBe(true);

    // Plain KeyH bubbles through onRootKeyDown (Clean View shortcut stays responsive), while KeyW is stopped.
    expect(handlers.rootKeydown).not.toBeNull();
    let stoppedH = false;
    handlers.rootKeydown?.({
      code: 'KeyH',
      stopPropagation() {
        stoppedH = true;
      },
    } as unknown as Event);
    expect(stoppedH).toBe(false);

    let stoppedW = false;
    handlers.rootKeydown?.({
      code: 'KeyW',
      stopPropagation() {
        stoppedW = true;
      },
    } as unknown as Event);
    expect(stoppedW).toBe(true);

    ctrl.stop();
  });

  it('supports all 9 v5 acoustic mix presets (incl. Shelter Hearth & Orbital Cabin), Silent mute/unmute round-trip, live Option B even/odd habitat status, and director telemetry', () => {
    expect(SOUND_MIXER_PRESETS.map((p) => p.id)).toEqual([
      'balanced',
      'nature',
      'calm',
      'flight',
      'volcanic',
      'glacial',
      'shelter',
      'orbital',
      'silent',
    ]);
    expect(SOUND_MIXER_PRESETS.map((p) => p.label)).toEqual([
      'Explorer Balanced',
      'Nature Focus',
      'Calm Ambient',
      'Cinematic Flight',
      'Volcanic Caldera',
      'Glacial Sanctuary',
      'Shelter Hearth',
      'Orbital Cabin',
      'Silent',
    ]);
    expect(detectSoundMixerPreset(DEFAULT_SOUND_MIXER_STATE)).toBe('balanced');
    expect(applySoundMixerPreset({ ...DEFAULT_SOUND_MIXER_STATE, mono: true }, 'nature').mono).toBe(
      true,
    );

    // O'Neill Option B even (6) and odd (3) band counts both normalize identically to 3L+3W.
    const circM = 20_480;
    const stripLen = circM / 6;
    const bandedEven: RingSpec = {
      ...ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      ends: 'caps',
      bands: 6,
      circumferenceM: circM,
    };
    const bandedOdd: RingSpec = { ...bandedEven, bands: 3 };
    expect(resolveSoundMixerBandPairs(bandedEven)).toBe(3);
    expect(resolveSoundMixerBandPairs(bandedOdd)).toBe(3);

    const evenLand = classifySoundMixerHabitatStatus(bandedEven, { ts0: 0, s: stripLen * 0.5 });
    const oddLand = classifySoundMixerHabitatStatus(bandedOdd, { ts0: 0, s: stripLen * 0.5 });
    expect(evenLand.atmosphereLabel).toBe('Atmospheric');
    expect(evenLand.stripLabel).toBe('Land Strip 1/3');
    expect(evenLand.inOptionBWindow).toBe(false);
    expect(oddLand.stripLabel).toBe('Land Strip 1/3');

    const evenWin = classifySoundMixerHabitatStatus(bandedEven, { ts0: 0, s: stripLen * 1.5 });
    const oddWin = classifySoundMixerHabitatStatus(bandedOdd, { ts0: 0, s: stripLen * 1.5 });
    expect(evenWin.stripLabel).toBe('Glass Window Strip 1/3');
    expect(evenWin.inOptionBWindow).toBe(true);
    expect(oddWin.stripLabel).toBe('Glass Window Strip 1/3');
    expect(oddWin.inOptionBWindow).toBe(true);

    const airlessBanded: RingSpec = {
      ...bandedOdd,
      atmosphere: { ...bandedOdd.atmosphere, density: 0.01 },
    };
    const vacStatus = classifySoundMixerHabitatStatus(airlessBanded, { ts0: 0, s: stripLen * 0.5 });
    expect(vacStatus.atmosphereMode).toBe('vacuum');
    expect(vacStatus.atmosphereLabel).toBe('Airless Vacuum — Silent');
    expect(classifyAcousticEnvironment(airlessBanded).label).toBe('Airless Vacuum — Silent');

    const storage = makeMemoryStorage();
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const doc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: { type: string; detail?: unknown }) {
        for (const fn of listeners.get(ev.type) ?? []) fn(ev as unknown as Event);
        return true;
      },
    } as unknown as Document;

    const categories = new Map<string, number>();
    let masterVol = -1;
    let directorMuted = false;
    const bridge: AudioDirectorBridgeLike = {
      get muted() {
        return directorMuted;
      },
      setMuted(m) {
        directorMuted = m;
      },
      getStatus: () => ({
        muted: directorMuted,
        habitat: { active: true, isEnclosedCylinder: true, rt60S: 2.4 },
        traversal: { active: true, mode: 'glider' },
        storm: { active: false, precipitation: 'rain', intensity: 0 },
      }),
      director: {
        setMasterVolume(v) {
          masterVol = v;
        },
        setCategoryGain(c, g) {
          categories.set(c, g);
        },
        setMono() {},
      },
    };

    const viewListeners = new Set<
      (m: { pos: { ts0: number; s: number; u: number; h: number } }) => void
    >();
    const app = {
      spec: bandedOdd,
      sim: {
        on(
          type: string,
          fn: (m: { pos: { ts0: number; s: number; u: number; h: number } }) => void,
        ) {
          if (type === 'view') viewListeners.add(fn);
          return () => viewListeners.delete(fn);
        },
      },
    } as unknown as App;

    const ctrl = attachSoundMixer(app, {
      doc,
      win: null,
      storage,
      resolveDirector: () => bridge,
      mountHud: false,
    });

    // Live sim view updates Option B habitat status seamlessly
    expect(ctrl.getHabitatStatus().stripLabel).toBe('Land Strip 1/3');
    for (const fn of viewListeners) {
      fn({ pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 } });
    }
    expect(ctrl.getHabitatStatus().stripLabel).toBe('Glass Window Strip 1/3');
    expect(ctrl.getHabitatStatus().inOptionBWindow).toBe(true);

    // Initial telemetry read from bridge.getStatus()
    const initChips = ctrl.getTelemetry();
    expect(initChips.find((c) => c.id === 'habitat')?.active).toBe(true);
    expect(initChips.find((c) => c.id === 'habitat')?.detail).toBe('FDN 2.4s');
    expect(initChips.find((c) => c.id === 'traversal')?.detail).toBe('glider');
    expect(initChips.find((c) => c.id === 'storm')?.active).toBe(false);

    // Apply Nature Focus preset -> boosts habitat & weather buses and persists to storage
    const natureState = ctrl.applyPreset('nature');
    expect(natureState.preset).toBe('nature');
    expect(natureState.habitat).toBe(1);
    expect(natureState.weather).toBe(0.95);
    expect(masterVol).toBe(0.9 * DEFAULT_MASTER_VOLUME);
    expect(categories.get('soundscape')).toBe(DEFAULT_CATEGORY_GAINS.soundscape);
    expect(loadSoundMixerState(storage).preset).toBe('nature');

    // Apply Silent preset -> zeroes gains and mutes; applying Cinematic Flight restores audio cleanly
    const silentState = ctrl.applyPreset('silent');
    expect(silentState.preset).toBe('silent');
    expect(silentState.master).toBe(0);
    expect(silentState.muted).toBe(true);
    expect(directorMuted).toBe(true);

    const flightState = ctrl.applyPreset('flight');
    expect(flightState.preset).toBe('flight');
    expect(flightState.muted).toBe(false);
    expect(flightState.master).toBe(0.9);
    expect(directorMuted).toBe(false);

    // Manual slider edit transitions preset cleanly to 'custom'
    ctrl.setChannel('weather', 0.63);
    expect(ctrl.getState().preset).toBe('custom');

    // Live audio-director status event updates Storm Front, Shelter Hearth & Master Mute chips
    doc.dispatchEvent({
      type: AUDIO_DIRECTOR_STATUS_EVENT_NAME,
      detail: {
        muted: true,
        habitat: { active: true, isEnclosedCylinder: false, rt60S: 0 },
        traversal: { active: true, mode: 'sprint' },
        storm: { active: true, precipitation: 'snow', intensity: 0.78 },
        shelter: { active: true, enclosure: 0.85, hearthLit: true, pressurized: false },
      },
    } as unknown as Event);
    const liveChips = ctrl.getTelemetry();
    expect(liveChips.find((c) => c.id === 'storm')?.active).toBe(true);
    expect(liveChips.find((c) => c.id === 'storm')?.detail).toBe('snow 78%');
    expect(liveChips.find((c) => c.id === 'shelter')?.active).toBe(true);
    expect(liveChips.find((c) => c.id === 'shelter')?.detail).toBe('Hearth 85%');
    expect(liveChips.find((c) => c.id === 'mute')?.active).toBe(true);
    expect(extractDirectorTelemetry(null, false).every((c) => !c.active)).toBe(true);

    // Preset switching for M5 Shelter Hearth & M6 Orbital Cabin updates gains cleanly.
    const shelterState = applySoundMixerPreset(DEFAULT_SOUND_MIXER_STATE, 'shelter');
    expect(shelterState.preset).toBe('shelter');
    expect(shelterState.habitat).toBeGreaterThan(shelterState.weather);
    const orbitalState = applySoundMixerPreset(DEFAULT_SOUND_MIXER_STATE, 'orbital');
    expect(orbitalState.preset).toBe('orbital');
    expect(orbitalState.music).toBeGreaterThan(orbitalState.weather);

    ctrl.stop();
    expect(viewListeners.size).toBe(0);
  });

  it('inspects procedural audio layers across all 20 built-in generators, handles Wrecked Hulk & Option B window muting, and copies mix snapshots', async () => {
    const baseOpen = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const all20: ReadonlyArray<readonly [string, string]> = [
      ['ring-v1', 'biome-bed'],
      ['oneill-habitat-v1', 'cylinder-resonance'],
      ['oneill-banded-v1', 'cylinder-resonance'],
      ['volcanic-caldera-v1', 'volcanic-geothermal'],
      ['glacial-icecap-v1', 'alpine-glacier'],
      ['glacial-lagoons-v1', 'alpine-glacier'],
      ['alpine-fjord-v1', 'alpine-glacier'],
      ['braided-delta-v1', 'water-acoustics'],
      ['coral-atoll-v1', 'water-acoustics'],
      ['archipelago-v1', 'water-acoustics'],
      ['karst-towers-v1', 'water-acoustics'],
      ['canyon-rift-v1', 'desert-canyon'],
      ['cloud-forest-v1', 'water-acoustics'],
      ['salt-flats-v1', 'desert-canyon'],
      ['desert-dunes-v1', 'desert-canyon'],
      ['mesa-buttes-v1', 'desert-canyon'],
      ['badlands-hoodoos-v1', 'desert-canyon'],
      ['basalt-columns-v1', 'water-acoustics'],
      ['terraced-garden-v1', 'water-acoustics'],
      ['fist-of-god-v1', 'alpine-glacier'],
      ['sea-stacks-v1', 'water-acoustics'],
      ['limestone-cenotes-v1', 'water-acoustics'],
    ];
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(22);
    // Every curated soundscape generator exists in @arcward/worldgen, and future generators fall back cleanly (#3183).
    for (const [gen, expectedLayer] of all20) {
      expect(liveIds).toContain(gen);
      const sc = resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: gen });
      expect(sc.generatorId).toBe(gen);
      expect(sc.layers).toContain(expectedLayer);
      expect(sc.mutedReason).toBeNull();
    }
    // Forward-compatible curated entries for mangrove-deltas-v1 & obsidian-steppes-v1 + synthetic fallback.
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'mangrove-deltas-v1' }).layers,
    ).toContain('water-acoustics');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'obsidian-steppes-v1' })
        .layers,
    ).toContain('desert-canyon');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'future-ring-biome-v99' })
        .profileLabel,
    ).toBe('Open Ring Temperate');
    for (const id of liveIds) {
      expect(
        resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: id }).profileLabel.length,
      ).toBeGreaterThan(0);
    }
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'ring-v1' }).profileLabel,
    ).toBe('Open Ring Temperate');
    expect(shouldCloseSoundMixerOnEscape({ key: 'Escape' })).toBe(true);

    // Wrecked Hulk silences all layers cleanly.
    const wreckedSpec = {
      ...baseOpen,
      condition: 'wrecked' as const,
      generator: 'volcanic-caldera-v1',
    };
    const wreckedStatus = classifySoundMixerHabitatStatus(wreckedSpec);
    expect(wreckedStatus.isWrecked).toBe(true);
    expect(wreckedStatus.isSilent).toBe(true);
    expect(wreckedStatus.atmosphereLabel).toBe('Wrecked Hulk — Silent');
    expect(classifyAcousticEnvironment(wreckedSpec).kind).toBe('wrecked');
    const wreckedSoundscape = resolveSoundMixerGeneratorSoundscape(wreckedSpec, wreckedStatus);
    expect(wreckedSoundscape.layers).toEqual([]);
    expect(wreckedSoundscape.mutedReason).toBe('Wrecked Hulk — Silent');

    // O'Neill Option B glass window strip reports Glass Window · Muted and suppresses surface layers.
    const circM = 20_480;
    const stripLen = circM / 6;
    const bandedSpec = {
      ...ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 3,
      circumferenceM: circM,
      generator: 'oneill-banded-v1',
    };
    const winStatus = classifySoundMixerHabitatStatus(bandedSpec, { ts0: 0, s: stripLen * 1.5 });
    expect(winStatus.zoneStatusLabel).toBe('Glass Window · Muted');
    const winSoundscape = resolveSoundMixerGeneratorSoundscape(bandedSpec, winStatus);
    expect(winSoundscape.mutedReason).toBe('Glass Window · Muted');
    expect(winSoundscape.layers).toContain('cylinder-resonance');
    expect(winSoundscape.layers).not.toContain('fauna');

    // Volcanic Caldera & Glacial Sanctuary presets apply cleanly and round-trip via detectSoundMixerPreset.
    const storage = makeMemoryStorage();
    const copied: string[] = [];
    const volcSpec = { ...baseOpen, generator: 'volcanic-caldera-v1' };
    const ctrl = attachSoundMixer({ spec: volcSpec } as unknown as App, {
      doc: null,
      win: null,
      storage,
      mountHud: false,
      copyText: async (text) => {
        copied.push(text);
      },
    });
    expect(ctrl.getGeneratorSoundscape().layers).toContain('volcanic-geothermal');
    const volcState = ctrl.applyPreset('volcanic');
    expect(volcState.preset).toBe('volcanic');
    expect(detectSoundMixerPreset(volcState)).toBe('volcanic');
    const glacialState = ctrl.applyPreset('glacial');
    expect(glacialState.preset).toBe('glacial');
    expect(detectSoundMixerPreset(glacialState)).toBe('glacial');

    const snap = formatSoundMixerSnapshotText({
      state: glacialState,
      environment: ctrl.getEnvironment(),
      habitatStatus: ctrl.getHabitatStatus(),
      soundscape: ctrl.getGeneratorSoundscape(),
      telemetry: ctrl.getTelemetry(),
    });
    expect(snap).toContain(
      'Arcward Sound Mixer Snapshot — Volcanic Geothermal (volcanic-caldera-v1)',
    );
    expect(snap).toContain('Preset: Glacial Sanctuary');
    expect(snap).toContain('volcanic-geothermal');

    const ok = await ctrl.copyMixSnapshot();
    expect(ok).toBe(true);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toBe(ctrl.getMixSnapshotText());
    ctrl.stop();
  });

  it('Sound Mixer v6: normalizes defaulted oneill-banded-v1 (3L+3W), covers 100% of 26+ live generators, and surfaces live M4/M5/M6 AudioDirector telemetry chips', () => {
    const baseOpen = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const circM = 20_480;
    const stripLen = circM / 6;

    // 1. Defaulted O'Neill Option B (`ends: 'caps'`, `generator: 'oneill-banded-v1'`, omitted `bands`) -> 3 pairs (3L+3W),
    // while explicit `bands: 1` remains Option A Continuous Land (0 pairs).
    const defaultedBanded = {
      ...baseOpen,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: circM,
      generator: 'oneill-banded-v1',
    };
    expect(resolveSoundMixerBandPairs(defaultedBanded)).toBe(3);
    const defaultedWin = classifySoundMixerHabitatStatus(defaultedBanded, {
      ts0: 0,
      s: stripLen * 1.5,
    });
    expect(defaultedWin.inOptionBWindow).toBe(true);
    expect(defaultedWin.stripLabel).toBe('Glass Window Strip 1/3');

    const explicitOptionA = {
      ...baseOpen,
      ends: 'caps' as const,
      bands: 1,
      circumferenceM: circM,
      generator: 'oneill-banded-v1',
    };
    expect(resolveSoundMixerBandPairs(explicitOptionA)).toBe(0);
    expect(classifySoundMixerHabitatStatus(explicitOptionA).stripKind).toBe('continuous-land');

    // 2. 100% of live @arcward/worldgen generators (26+) resolve to curated non-fallback soundscape profiles.
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    for (const id of liveIds) {
      expect(hasCuratedSoundscapeProfile(id)).toBe(true);
      const sc = resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: id });
      expect(sc.generatorId).toBe(id);
      expect(sc.layers.length).toBeGreaterThanOrEqual(3);
    }
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'bioluminescent-fjords-v1' })
        .profileLabel,
    ).toBe('Bioluminescent Fjord Surf');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'redwood-calderas-v1' })
        .profileLabel,
    ).toBe('Redwood Caldera Canopy');

    // 3. Live M4/M5/M6 AudioDirector telemetry chips matching live AudioDirectorStatus wire contracts.
    const chips = extractDirectorTelemetry(
      {
        muted: false,
        habitat: { active: true, isEnclosedCylinder: false, rt60S: 0 },
        traversal: { active: true, mode: 'glider' },
        storm: { active: false, precipitation: 'rain', intensity: 0 },
        shelter: { active: false, enclosure: 0, hearthLit: false, pressurized: false },
        buildersGate: { active: true, gateProximity: 0.82, orbitalHush: 0.4, phase: 'docking' },
        maglev: { active: true, speedMps: 142.4 },
        soaringWind: {
          active: true,
          airspeedMps: 48,
          thermalLift: 0.72,
          cloudMoisture: 0.1,
          vacuumSilent: false,
        },
        excavation: { active: true, stratum: 'builder-alloy', digIntensity: 0.78 },
      },
      false,
    );
    expect(chips.find((c) => c.id === 'builders-gate')).toEqual({
      id: 'builders-gate',
      label: 'Builders Gate',
      active: true,
      detail: 'Gate docking',
    });
    expect(chips.find((c) => c.id === 'transit')).toEqual({
      id: 'transit',
      label: 'Maglev Transit',
      active: true,
      detail: '142 m/s',
    });
    expect(chips.find((c) => c.id === 'soaring')).toEqual({
      id: 'soaring',
      label: 'Soaring Wind',
      active: true,
      detail: 'Thermal',
    });
    expect(chips.find((c) => c.id === 'excavation')).toEqual({
      id: 'excavation',
      label: 'Excavation',
      active: true,
      detail: 'Alloy 78%',
    });

    // Live edge cases: `phase: 'idle'` + `orbitalHush` -> `'Orbital Hush'`; `cloudMoisture >= 0.5` -> `'Cloud'`;
    // `vacuumSilent: true` keeps soaring wind Standby even at high airspeed.
    const edgeChips = extractDirectorTelemetry(
      {
        buildersGate: { active: true, gateProximity: 0.1, orbitalHush: 0.55, phase: 'idle' },
        soaringWind: {
          active: true,
          airspeedMps: 60,
          thermalLift: 0,
          cloudMoisture: 0.65,
          vacuumSilent: false,
        },
      },
      false,
    );
    expect(edgeChips.find((c) => c.id === 'builders-gate')?.detail).toBe('Orbital Hush');
    expect(edgeChips.find((c) => c.id === 'soaring')?.detail).toBe('Cloud');

    const vacSoaringChips = extractDirectorTelemetry(
      {
        soaringWind: {
          active: true,
          airspeedMps: 180,
          thermalLift: 0.8,
          cloudMoisture: 0.8,
          vacuumSilent: true,
        },
      },
      false,
    );
    expect(vacSoaringChips.find((c) => c.id === 'soaring')?.active).toBe(false);
    expect(vacSoaringChips.find((c) => c.id === 'soaring')?.detail).toBe('Standby');

    // 4. 4-selector Clean View (`body.aw-clean`) + forced-colors `:disabled`/`forced-color-adjust` in CSS.
    expect(SOUND_MIXER_CSS).toContain('body.aw-clean .aw-sm-root');
    expect(SOUND_MIXER_CSS).toContain('forced-color-adjust: auto');
    expect(SOUND_MIXER_CSS).toContain('GrayText');
  });

  it('Sound Mixer v7: exposes live cave-drip & aurora-choir telemetry chips, vacuum/Option B honesty & generator layer parity', () => {
    const baseOpen = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;

    // 1. Generator soundscape layer parity for cave-drip, aurora-choir & tidal-estuary.
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'limestone-cenotes-v1' })
        .layers,
    ).toContain('cave-drip');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'karst-towers-v1' }).layers,
    ).toContain('cave-drip');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'bioluminescent-fjords-v1' })
        .layers,
    ).toContain('aurora-choir');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'glacial-icecap-v1' }).layers,
    ).toContain('aurora-choir');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'mangrove-deltas-v1' }).layers,
    ).toContain('tidal-estuary');

    // O'Neill Option B glass window preserves skyward `aurora-choir` while muting surface terrestrial layers.
    const bandedDefaulted = {
      ...ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    };
    const stripLen = 20_480 / 6;
    const winStatus = classifySoundMixerHabitatStatus(bandedDefaulted, {
      ts0: 0,
      s: stripLen * 1.5,
    });
    const winSc = resolveSoundMixerGeneratorSoundscape(bandedDefaulted, winStatus);
    expect(winSc.layers).toContain('aurora-choir');
    expect(winSc.layers).toContain('cylinder-resonance');
    expect(winSc.layers).not.toContain('water-acoustics');

    // 2. Live `caveDrip` & `auroraChoir` AudioDirectorStatus telemetry extraction.
    const activeChips = extractDirectorTelemetry(
      {
        caveDrip: {
          active: true,
          theme: 'metal-vault',
          enclosure: 0.86,
          undercroft: 0.9,
          inOptionBWindow: false,
          vacuumSilent: false,
        },
        auroraChoir: {
          active: true,
          mode: 'eclipse-corona',
          auroraIntensity: 0.7,
          eclipseDepth: 0.85,
          choirLevel: 0.34,
          inOptionBWindow: true,
          vacuumSilent: false,
        },
      },
      false,
    );
    expect(activeChips.find((c) => c.id === 'cave-drip')).toEqual({
      id: 'cave-drip',
      label: 'Cavern Acoustics',
      active: true,
      detail: 'Undercroft 86%',
    });
    expect(activeChips.find((c) => c.id === 'aurora-choir')).toEqual({
      id: 'aurora-choir',
      label: 'Aurora Choir',
      active: true,
      detail: 'Eclipse Corona · Skylight',
    });

    // Vacuum & Option B glass bay suppress cave-drip; vacuum suppresses aurora-choir.
    const silentChips = extractDirectorTelemetry(
      {
        caveDrip: {
          active: true,
          theme: 'karst-cenote',
          enclosure: 0.9,
          inOptionBWindow: true,
          vacuumSilent: false,
        },
        auroraChoir: {
          active: true,
          mode: 'polar-curtain',
          auroraIntensity: 0.9,
          choirLevel: 0.4,
          inOptionBWindow: false,
          vacuumSilent: true,
        },
      },
      false,
    );
    expect(silentChips.find((c) => c.id === 'cave-drip')?.active).toBe(false);
    expect(silentChips.find((c) => c.id === 'cave-drip')?.detail).toBe('Standby');
    expect(silentChips.find((c) => c.id === 'aurora-choir')?.active).toBe(false);
    expect(silentChips.find((c) => c.id === 'aurora-choir')?.detail).toBe('Standby');
  });

  it('Sound Mixer v8: exposes live tidal-estuary & redwood-canopy telemetry chips, vacuum/Option B honesty & generator layer parity', () => {
    const baseOpen = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;

    // 1. Generator soundscape layer parity for tidal-estuary & redwood-canopy.
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'braided-delta-v1' }).layers,
    ).toContain('tidal-estuary');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'limestone-cenotes-v1' })
        .layers,
    ).toContain('tidal-estuary');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'redwood-calderas-v1' })
        .layers,
    ).toContain('redwood-canopy');
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'cloud-forest-v1' }).layers,
    ).toContain('redwood-canopy');

    // 2. Live `tidalEstuary` & `redwoodCanopy` AudioDirectorStatus telemetry extraction.
    const activeChips = extractDirectorTelemetry(
      {
        tidalEstuary: {
          active: true,
          mode: 'mangrove-delta',
          wetlandPresence: 0.91,
          inOptionBWindow: false,
          vacuumSilent: false,
          optionBSilent: false,
        },
        redwoodCanopy: {
          active: true,
          mode: 'cloud-canopy',
          canopyDensity: 0.84,
          inOptionBWindow: false,
          vacuumSilent: false,
          optionBSilent: false,
        },
      },
      false,
    );
    expect(activeChips.find((c) => c.id === 'tidal-estuary')).toEqual({
      id: 'tidal-estuary',
      label: 'Tidal Estuary',
      active: true,
      detail: 'Mangrove 91%',
    });
    expect(activeChips.find((c) => c.id === 'redwood-canopy')).toEqual({
      id: 'redwood-canopy',
      label: 'Redwood Canopy',
      active: true,
      detail: 'Cloud Canopy 84%',
    });

    // Vacuum & Option B glass bays keep both terrestrial chips Standby.
    const silentChips = extractDirectorTelemetry(
      {
        tidalEstuary: {
          active: true,
          mode: 'cenote-basin',
          wetlandPresence: 0.9,
          inOptionBWindow: true,
          optionBSilent: true,
          vacuumSilent: false,
        },
        redwoodCanopy: {
          active: true,
          mode: 'redwood-grove',
          canopyDensity: 0.9,
          inOptionBWindow: false,
          optionBSilent: false,
          vacuumSilent: true,
        },
      },
      false,
    );
    expect(silentChips.find((c) => c.id === 'tidal-estuary')?.active).toBe(false);
    expect(silentChips.find((c) => c.id === 'tidal-estuary')?.detail).toBe('Standby');
    expect(silentChips.find((c) => c.id === 'redwood-canopy')?.active).toBe(false);
    expect(silentChips.find((c) => c.id === 'redwood-canopy')?.detail).toBe('Standby');
  });

  it('Sound Mixer v9: exposes live obsidian-steppe telemetry chip, vacuum/Option B honesty, generator layer parity & case-insensitive defaulted Option B normalization', () => {
    const baseOpen = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;

    // 1. Curated generator soundscape layer parity for obsidian-steppe across basalt/obsidian/sea-stack/mesa worlds.
    for (const gen of [
      'obsidian-steppes-v1',
      'basalt-columns-v1',
      'sea-stacks-v1',
      'mesa-buttes-v1',
    ]) {
      expect(
        resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: gen }).layers,
      ).toContain('obsidian-steppe');
    }

    // 2. Case-insensitive / non-finite defaulted Option B `oneill-banded-v1` resolves to 3 pairs, while explicit `bands: 1` stays Option A (0).
    expect(
      resolveSoundMixerBandPairs({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(
      resolveSoundMixerBandPairs({
        ends: 'caps',
        bands: 1,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(0);

    // 3. Live `obsidianSteppe` AudioDirectorStatus telemetry extraction across modes.
    const activeChips = extractDirectorTelemetry(
      {
        obsidianSteppe: {
          active: true,
          mode: 'obsidian-plain',
          steppePresence: 0.86,
          inOptionBWindow: false,
          vacuumSilent: false,
          optionBSilent: false,
        },
      },
      false,
    );
    expect(activeChips.find((c) => c.id === 'obsidian-steppe')).toEqual({
      id: 'obsidian-steppe',
      label: 'Obsidian Steppe',
      active: true,
      detail: 'Obsidian Plain 86%',
    });

    // Vacuum & Option B glass bays keep obsidian-steppe Standby.
    const optionBSilent = extractDirectorTelemetry(
      {
        obsidianSteppe: {
          active: true,
          mode: 'basalt-harp',
          steppePresence: 0.9,
          inOptionBWindow: true,
          optionBSilent: true,
          vacuumSilent: false,
        },
      },
      false,
    );
    expect(optionBSilent.find((c) => c.id === 'obsidian-steppe')?.active).toBe(false);
    expect(optionBSilent.find((c) => c.id === 'obsidian-steppe')?.detail).toBe('Standby');

    const vacSilent = extractDirectorTelemetry(
      {
        obsidianSteppe: {
          active: true,
          mode: 'sea-stack',
          steppePresence: 0.9,
          inOptionBWindow: false,
          optionBSilent: false,
          vacuumSilent: true,
        },
      },
      false,
    );
    expect(vacSilent.find((c) => c.id === 'obsidian-steppe')?.active).toBe(false);
    expect(vacSilent.find((c) => c.id === 'obsidian-steppe')?.detail).toBe('Standby');
  });

  it('Sound Mixer v10: exposes live coral-lagoon telemetry chip across all 4 reef modes, vacuum/Option B honesty & generator layer parity', () => {
    const baseOpen = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;

    // 1. Curated generator soundscape layer parity for coral-lagoon across atoll/archipelago/biolum worlds.
    for (const gen of ['coral-atoll-v1', 'archipelago-v1', 'bioluminescent-fjords-v1']) {
      expect(
        resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: gen }).layers,
      ).toContain('coral-lagoon');
    }

    // 2. Live `coralLagoon` AudioDirectorStatus telemetry extraction across modes.
    const modeChecks: ReadonlyArray<readonly [string, string]> = [
      ['atoll-reef', 'Atoll Reef 88%'],
      ['kelp-cove', 'Kelp Cove 88%'],
      ['tide-pool', 'Tide Pool 88%'],
      ['biolum-shoal', 'Biolum Shoal 88%'],
    ];
    for (const [mode, expectedDetail] of modeChecks) {
      const chips = extractDirectorTelemetry(
        {
          coralLagoon: {
            active: true,
            mode,
            lagoonPresence: 0.88,
            inOptionBWindow: false,
            vacuumSilent: false,
            optionBSilent: false,
          },
        },
        false,
      );
      expect(chips.find((c) => c.id === 'coral-lagoon')).toEqual({
        id: 'coral-lagoon',
        label: 'Coral Lagoon',
        active: true,
        detail: expectedDetail,
      });
    }

    // 3. Vacuum & O'Neill Option B glass bays keep coral-lagoon Standby.
    const optionBSilent = extractDirectorTelemetry(
      {
        coralLagoon: {
          active: true,
          mode: 'atoll-reef',
          lagoonPresence: 0.9,
          inOptionBWindow: true,
          optionBSilent: true,
          vacuumSilent: false,
        },
      },
      false,
    );
    expect(optionBSilent.find((c) => c.id === 'coral-lagoon')?.active).toBe(false);
    expect(optionBSilent.find((c) => c.id === 'coral-lagoon')?.detail).toBe('Standby');

    const vacSilent = extractDirectorTelemetry(
      {
        coralLagoon: {
          active: true,
          mode: 'kelp-cove',
          lagoonPresence: 0.9,
          inOptionBWindow: false,
          optionBSilent: false,
          vacuumSilent: true,
        },
      },
      false,
    );
    expect(vacSilent.find((c) => c.id === 'coral-lagoon')?.active).toBe(false);
    expect(vacSilent.find((c) => c.id === 'coral-lagoon')?.detail).toBe('Standby');
  });

  it('Sound Mixer v11: adds salar-saltflats telemetry & layer parity, fixes ts0 = 1e307 strip overflow, enforces Object.hasOwn/storage caps, walks full composedPath, and clamps mobile CSS', () => {
    const baseOpen = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;

    // 1. Generator soundscape layer parity for salar-saltflats on salt-flats-v1.
    expect(
      resolveSoundMixerGeneratorSoundscape({ ...baseOpen, generator: 'salt-flats-v1' }).layers,
    ).toContain('salar-saltflats');

    // 2. Live `salarSaltflats` AudioDirectorStatus telemetry extraction across all 4 modes.
    const modeChecks: ReadonlyArray<readonly [string, string]> = [
      ['mirror-basin', 'Mirror Basin 84%'],
      ['polygon-crust', 'Polygon Crust 84%'],
      ['brine-terrace', 'Brine Terrace 84%'],
      ['halite-spire', 'Halite Spire 84%'],
    ];
    for (const [mode, expectedDetail] of modeChecks) {
      const chips = extractDirectorTelemetry(
        {
          salarSaltflats: {
            active: true,
            mode,
            salarPresence: 0.84,
            inOptionBWindow: false,
            vacuumSilent: false,
            optionBSilent: false,
          },
        },
        false,
      );
      expect(chips.find((c) => c.id === 'salar-saltflats')).toEqual({
        id: 'salar-saltflats',
        label: 'Salar Salt Flats',
        active: true,
        detail: expectedDetail,
      });
    }
    expect(
      extractDirectorTelemetry(
        {
          salarSaltflats: {
            active: true,
            mode: 'mirror-basin',
            salarPresence: 0.9,
            inOptionBWindow: true,
          },
        },
        false,
      ).find((c) => c.id === 'salar-saltflats')?.active,
    ).toBe(false);

    // 3. Overflow-safe Option B strip classification at huge ts0 = 1e307 (no NaN strip!).
    const bandedSpec = {
      ...ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    };
    expect(Number.isFinite(wrapSoundMixerAbsS({ ts0: 1e307, s: 12 }, 20_480))).toBe(true);
    const hugePosStatus = classifySoundMixerHabitatStatus(bandedSpec, { ts0: 1e307, s: 12 });
    expect(Number.isFinite(hugePosStatus.stripNumber)).toBe(true);
    expect(hugePosStatus.stripLabel).not.toContain('NaN');

    // 4. Prototype-pollution & storage-size cap hardening.
    const protoState = Object.create({ master: 0.11, muted: true, mono: true });
    expect(normalizeSoundMixerState(protoState)).toEqual(DEFAULT_SOUND_MIXER_STATE);
    const oversizedStorage = {
      getItem: () => 'x'.repeat(MAX_SOUND_MIXER_STORAGE_BYTES + 1),
      setItem: () => {},
    };
    expect(loadSoundMixerState(oversizedStorage)).toEqual(DEFAULT_SOUND_MIXER_STATE);
    expect(
      extractDirectorTelemetry([] as unknown as Record<string, unknown>, false).every(
        (c) => !c.active,
      ),
    ).toBe(true);

    // 5. Full composedPath() walk catches nested non-editable span inside contenteditable ancestor.
    const editableAncestor = { isContentEditable: true };
    expect(
      shouldToggleSoundMixer({
        code: 'Digit4',
        altKey: true,
        shiftKey: true,
        target: { tagName: 'SPAN' },
        composedPath: () => [{ tagName: 'SPAN' }, editableAncestor],
      }),
    ).toBe(false);

    // 6. Null/array options on attachSoundMixer never crash & CSS includes 5th Clean View + mobile clamp.
    const nullCtrl = attachSoundMixer({ spec: baseOpen } as unknown as App, null);
    expect(nullCtrl.getState().preset).toBe('balanced');
    nullCtrl.stop();

    expect(SOUND_MIXER_CSS).toContain('html:has(.aw-ui.aw-clean) .aw-sm-root');
    expect(SOUND_MIXER_CSS).toContain('@media (max-width: 720px)');
    expect(SOUND_MIXER_CSS).toContain('100dvw');
  });

  it('never unmutes AudioDirector on status events and syncs bidirectionally with global mute (#5012)', () => {
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const doc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        const ce = ev as CustomEvent<unknown>;
        dispatched.push({ type: ev.type, detail: ce.detail });
        for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
    } as unknown as Document;

    let directorMuted = false;
    let setMutedCalls = 0;
    const bridge = {
      get muted() {
        return directorMuted;
      },
      setMuted(next: boolean) {
        setMutedCalls += 1;
        directorMuted = next;
      },
      director: {
        setMasterVolume() {},
        setCategoryGain() {},
        setMono() {},
      },
    };
    const storeMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
    };

    const ctrl = attachSoundMixer({ spec } as unknown as App, {
      doc,
      win: null,
      storage,
      mountHud: false,
      resolveDirector: () => bridge,
    });
    expect(ctrl.getState().muted).toBe(false);
    setMutedCalls = 0;

    // Director muted externally (e.g. Options or Option+Shift+D): sound-mixer must adopt muted=true
    // and MUST NOT call bridge.setMuted(false).
    directorMuted = true;
    doc.dispatchEvent({
      type: AUDIO_DIRECTOR_STATUS_EVENT_NAME,
      detail: { muted: true },
    } as unknown as Event);
    expect(setMutedCalls).toBe(0);
    expect(directorMuted).toBe(true);
    expect(ctrl.getState().muted).toBe(true);

    // HUD mute event unmutes cleanly without clobbering.
    doc.dispatchEvent({
      type: 'arcward:audio-mute-change',
      detail: { muted: false },
    } as unknown as Event);
    expect(ctrl.getState().muted).toBe(false);

    // Clicking Mute All in Sound Mixer publishes arcward:audio-mute-change & persists canonical key.
    ctrl.setMuted(true);
    expect(storeMap.get('arcward.audio.muted.v1')).toBe('muted');
    expect(
      dispatched.some(
        (d) =>
          d.type === 'arcward:audio-mute-change' &&
          (d.detail as { muted?: unknown })?.muted === true,
      ),
    ).toBe(true);

    ctrl.stop();
  });
});
