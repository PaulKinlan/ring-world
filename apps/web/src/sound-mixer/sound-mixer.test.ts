// Deterministic unit tests for `?flags=sound-mixer` (persistence, AudioDirector bus sync,
// acoustic environment badge classification, a11y mono sync, and Alt+Shift+4 hotkey guards).
import type { RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import flag, { SOUND_MIXER_FLAG } from '../flags/sound-mixer.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachSoundMixer } from './boot.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT_NAME,
  A11Y_SETTINGS_EVENT_NAME,
  AUDIO_DIRECTOR_STATUS_EVENT_NAME,
  type AudioDirectorBridgeLike,
  applySoundMixerPreset,
  classifyAcousticEnvironment,
  DEFAULT_SOUND_MIXER_STATE,
  detectSoundMixerPreset,
  extractDirectorTelemetry,
  loadSoundMixerState,
  normalizeSoundMixerState,
  SOUND_MIXER_PRESETS,
  SOUND_MIXER_STORAGE_KEY,
  type StorageLike,
  shouldToggleSoundMixer,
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

  it("classifies Open Ringworld, O'Neill Enclosed FDN Hall, and Vacuum Silence accurately", () => {
    const open = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    expect(classifyAcousticEnvironment(open).kind).toBe('open-ring');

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

    expect(applied.master).toBe(0.6);
    expect(applied.categories.get('ambience')).toBe(0.4);
    expect(applied.mono).toBe(true);
    expect(ctrl.getEnvironment().kind).toBe('open-ring');

    ctrl.setChannel('weather', 0.25);
    expect(applied.categories.get('weather')).toBe(0.25);
    expect(loadSoundMixerState(storage).weather).toBe(0.25);

    ctrl.setMuted(true);
    expect(applied.muted).toBe(true);
    expect(ctrl.getState().muted).toBe(true);

    ctrl.resetDefaults();
    expect(ctrl.getState()).toEqual(DEFAULT_SOUND_MIXER_STATE);
    expect(applied.master).toBe(DEFAULT_SOUND_MIXER_STATE.master);
    expect(applied.muted).toBe(false);

    // Hot-swap into O'Neill Cylinder updates acoustic environment badge
    currentSpec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    for (const fn of ringListeners) fn({ spec: currentSpec } as unknown as AppRingUpdate);
    expect(ctrl.getEnvironment().kind).toBe('oneill-hall');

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

  it('guards collision-free Alt+Shift+4 against bare Digit4, Shift+4, modifiers, IME, inputs, modals & Clean View', () => {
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
    expect(
      shouldToggleSoundMixer(
        { code: 'Digit4', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ({} as Element) : null) },
      ),
    ).toBe(false);
  });

  it('supports all 5 curated 1-click acoustic presets, custom detection, persistence, and live audio-director engine telemetry', () => {
    expect(SOUND_MIXER_PRESETS.map((p) => p.id)).toEqual([
      'balanced',
      'flight',
      'storm',
      'oneill',
      'study',
    ]);
    expect(detectSoundMixerPreset(DEFAULT_SOUND_MIXER_STATE)).toBe('balanced');
    expect(applySoundMixerPreset({ ...DEFAULT_SOUND_MIXER_STATE, mono: true }, 'storm').mono).toBe(
      true,
    );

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
    const bridge: AudioDirectorBridgeLike = {
      getStatus: () => ({
        muted: false,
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

    const spec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const ctrl = attachSoundMixer({ spec } as unknown as App, {
      doc,
      win: null,
      storage,
      resolveDirector: () => bridge,
      mountHud: false,
    });

    // Initial telemetry read from bridge.getStatus()
    const initChips = ctrl.getTelemetry();
    expect(initChips.find((c) => c.id === 'habitat')?.active).toBe(true);
    expect(initChips.find((c) => c.id === 'habitat')?.detail).toBe('FDN 2.4s');
    expect(initChips.find((c) => c.id === 'traversal')?.detail).toBe('glider');
    expect(initChips.find((c) => c.id === 'storm')?.active).toBe(false);

    // Apply Storm Immersion preset -> updates Weather & Ambience buses and persists to storage
    const stormState = ctrl.applyPreset('storm');
    expect(stormState.preset).toBe('storm');
    expect(stormState.weather).toBe(1);
    expect(masterVol).toBe(0.92);
    expect(categories.get('weather')).toBe(1);
    expect(loadSoundMixerState(storage).preset).toBe('storm');

    // Manual slider edit transitions preset cleanly to 'custom'
    ctrl.setChannel('weather', 0.63);
    expect(ctrl.getState().preset).toBe('custom');

    // Live audio-director status event updates Storm Front & Master Mute chips
    doc.dispatchEvent({
      type: AUDIO_DIRECTOR_STATUS_EVENT_NAME,
      detail: {
        muted: true,
        habitat: { active: true, isEnclosedCylinder: false, rt60S: 0 },
        traversal: { active: true, mode: 'sprint' },
        storm: { active: true, precipitation: 'snow', intensity: 0.78 },
      },
    } as unknown as Event);
    const liveChips = ctrl.getTelemetry();
    expect(liveChips.find((c) => c.id === 'storm')?.active).toBe(true);
    expect(liveChips.find((c) => c.id === 'storm')?.detail).toBe('snow 78%');
    expect(liveChips.find((c) => c.id === 'mute')?.active).toBe(true);
    expect(extractDirectorTelemetry(null, false).every((c) => !c.active)).toBe(true);

    ctrl.stop();
  });
});
