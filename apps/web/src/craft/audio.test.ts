// Deterministic Node unit tests for lazy `?flags=craft` Web Audio bridge (`#1099` PR 2/2).
import type { CraftAudioController } from '@arcward/audio';
import type { CraftTelemetry } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_A11Y_STORAGE_KEY } from '../audio/a11y-bridge.ts';
import { attachCraftAudio, CRAFT_AUDIO_BASE_VOLUME } from './audio.ts';
import { publishCraftTelemetry } from './bridge.ts';

function makeFakeWin() {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(new Event(type));
    },
    count(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function makeFakeController(): CraftAudioController & {
  readonly unlockSpy: ReturnType<typeof vi.fn>;
  readonly updateSpy: ReturnType<typeof vi.fn>;
  readonly updateTelemetrySpy: ReturnType<typeof vi.fn>;
  readonly disposeSpy: ReturnType<typeof vi.fn>;
} {
  const unlockSpy = vi.fn();
  const updateSpy = vi.fn(() => ({
    engineLevel: 0,
    slipstreamLevel: 0,
    boostLevel: 0,
    outputLevel: 0,
  }));
  const updateTelemetrySpy = vi.fn(() => ({
    engineLevel: 0.25,
    slipstreamLevel: 0.15,
    boostLevel: 0,
    outputLevel: 0.35,
  }));
  const disposeSpy = vi.fn();
  return {
    ready: Promise.resolve(),
    disposed: false,
    unlocked: false,
    unlock: unlockSpy,
    update: updateSpy,
    updateTelemetry: updateTelemetrySpy,
    setVolume: vi.fn(),
    getFrame: () => ({ engineLevel: 0, slipstreamLevel: 0, boostLevel: 0, outputLevel: 0 }),
    dispose: disposeSpy,
    unlockSpy,
    updateSpy,
    updateTelemetrySpy,
    disposeSpy,
  };
}

const SAMPLE_FLYCYCLE: CraftTelemetry = {
  tier: 'flycycle',
  mounted: true,
  speedMps: 45,
  velS: 45,
  velU: 0,
  velH: 0,
  altAglM: 1.8,
  energy: 0.85,
  boostActive: false,
  overWater: false,
  grounded: false,
  airDensity: 1,
  effectiveG: 1,
  rollRad: 0.08,
  reducedMotion: false,
};

describe('web/craft/audio — attachCraftAudio lazy gesture, telemetry & ring reset (#1099)', () => {
  it('waits for first user gesture to unlock, streams CraftTelemetry, resets on ring switch, and disposes cleanly', () => {
    const win = makeFakeWin();
    const ctrl = makeFakeController();
    const ringListeners = new Set<() => void>();
    const app = {
      onRingChange: (fn: () => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const handle = attachCraftAudio(app, {
      win,
      createController: () => ctrl,
    });

    expect(ctrl.unlockSpy).not.toHaveBeenCalled();
    expect(win.count('pointerdown')).toBe(1);
    expect(win.count('touchend')).toBe(1);
    expect(win.count('click')).toBe(1);
    expect(win.count('keydown')).toBe(1);

    // Streams CraftTelemetry published on the shared bridge.
    publishCraftTelemetry(app, SAMPLE_FLYCYCLE);
    expect(ctrl.updateTelemetrySpy).toHaveBeenCalledTimes(1);
    expect(ctrl.updateTelemetrySpy).toHaveBeenCalledWith(SAMPLE_FLYCYCLE);

    // First pointerdown attempts unlock and keeps touchend/click/keydown armed for iOS WebKit (#4781).
    win.dispatch('pointerdown');
    expect(ctrl.unlockSpy).toHaveBeenCalledTimes(1);
    expect(win.count('pointerdown')).toBe(0);
    expect(win.count('touchend')).toBe(1);
    expect(win.count('click')).toBe(1);
    expect(win.count('keydown')).toBe(1);

    // touchend retries unlock (iOS Safari activation) while keeping click/keydown for scroll guard.
    win.dispatch('touchend');
    expect(ctrl.unlockSpy).toHaveBeenCalledTimes(2);
    expect(win.count('touchend')).toBe(0);
    expect(win.count('click')).toBe(1);
    expect(win.count('keydown')).toBe(1);

    // click settles and detaches all remaining gesture listeners cleanly.
    win.dispatch('click');
    expect(ctrl.unlockSpy).toHaveBeenCalledTimes(3);
    expect(win.count('click')).toBe(0);
    expect(win.count('keydown')).toBe(0);

    // Subsequent keydown does not re-unlock once settled.
    win.dispatch('keydown');
    expect(ctrl.unlockSpy).toHaveBeenCalledTimes(3);

    // Switching rings resets craft audio cleanly to silent idle.
    for (const fn of ringListeners) fn();
    expect(ctrl.updateSpy).toHaveBeenCalledWith({
      tier: 'none',
      mounted: false,
      speedMps: 0,
      boostActive: false,
    });

    // Idempotent stop disposes controller and detaches all listeners.
    handle.stop();
    handle.stop();
    expect(ctrl.disposeSpy).toHaveBeenCalledTimes(1);
    expect(ringListeners.size).toBe(0);

    // Telemetry published after stop is ignored.
    publishCraftTelemetry(app, { ...SAMPLE_FLYCYCLE, speedMps: 80, boostActive: true });
    expect(ctrl.updateTelemetrySpy).toHaveBeenCalledTimes(1);
  });

  it('removes gesture listeners cleanly if stopped before any user gesture occurs', () => {
    const win = makeFakeWin();
    const ctrl = makeFakeController();
    const app = {} as unknown as App;

    const handle = attachCraftAudio(app, {
      win,
      createController: () => ctrl,
    });
    expect(win.count('pointerdown')).toBe(1);
    expect(win.count('keydown')).toBe(1);

    handle.stop();
    expect(win.count('pointerdown')).toBe(0);
    expect(win.count('keydown')).toBe(0);
    expect(ctrl.unlockSpy).not.toHaveBeenCalled();
    expect(ctrl.disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('hydrates and live-syncs ?flags=a11y-settings monoAudio and effectsGain (#1824)', () => {
    const win = makeFakeWin();
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const doc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        docListeners.get(type)?.delete(fn);
      },
      dispatch(type: string, detail: unknown) {
        const ev = new CustomEvent(type, { detail });
        for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
      },
    };
    const storage = {
      getItem: (key: string) =>
        key === AUDIO_A11Y_STORAGE_KEY
          ? JSON.stringify({ monoAudio: true, ambienceGain: 1, effectsGain: 0.4, uiGain: 1 })
          : null,
    };
    const ctrl = makeFakeController();
    const handle = attachCraftAudio({} as unknown as App, {
      win,
      doc,
      storage,
      createController: () => ctrl,
    });

    expect(ctrl.setVolume).toHaveBeenLastCalledWith(CRAFT_AUDIO_BASE_VOLUME * 0.4);
    expect(ctrl.updateSpy).toHaveBeenLastCalledWith({ mono: true });

    doc.dispatch(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: false,
      ambienceGain: 1,
      effectsGain: 0.8,
      uiGain: 1,
    });
    expect(ctrl.setVolume).toHaveBeenLastCalledWith(CRAFT_AUDIO_BASE_VOLUME * 0.8);
    expect(ctrl.updateSpy).toHaveBeenLastCalledWith({ mono: false });

    handle.stop();
    expect(docListeners.get(AUDIO_A11Y_CHANGE_EVENT)?.size ?? 0).toBe(0);
  });

  it('isolates throwing listener removal and ring teardown so ctrl.dispose() always runs', () => {
    const ctrl = makeFakeController();
    const throwingWin = {
      addEventListener() {},
      removeEventListener() {
        throw new Error('removeEventListener failed');
      },
    };
    const app = {
      onRingChange: () => () => {
        throw new Error('offRing failed');
      },
    } as unknown as App;
    const handle = attachCraftAudio(app, {
      win: throwingWin,
      createController: () => ctrl,
    });
    expect(() => handle.stop()).not.toThrow();
    expect(ctrl.disposeSpy).toHaveBeenCalledTimes(1);
    expect(() => attachCraftAudio(null as unknown as App).stop()).not.toThrow();
  });

  it('unlocks immediately on attach and retains iOS gesture retry listeners when unlockOnAttach is true (#4765, #4781)', () => {
    const win = makeFakeWin();
    const ctrl = makeFakeController();
    const app = {} as App;
    const handle = attachCraftAudio(app, {
      win,
      createController: () => ctrl,
      unlockOnAttach: true,
    });
    expect(ctrl.unlockSpy).toHaveBeenCalledTimes(1);
    // Async import() may land outside iOS WebKit activation; retry listeners remain until settled or stop().
    expect(win.count('touchend')).toBe(1);
    expect(win.count('click')).toBe(1);
    expect(win.count('keydown')).toBe(1);
    win.dispatch('click');
    expect(ctrl.unlockSpy).toHaveBeenCalledTimes(2);
    expect(win.count('pointerdown')).toBe(0);
    expect(win.count('touchend')).toBe(0);
    expect(win.count('click')).toBe(0);
    expect(win.count('keydown')).toBe(0);
    handle.stop();
  });
});
