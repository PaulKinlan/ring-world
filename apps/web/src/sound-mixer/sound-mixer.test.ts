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
  type AudioDirectorBridgeLike,
  classifyAcousticEnvironment,
  DEFAULT_SOUND_MIXER_STATE,
  loadSoundMixerState,
  normalizeSoundMixerState,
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
});
