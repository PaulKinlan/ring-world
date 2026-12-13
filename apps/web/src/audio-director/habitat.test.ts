import {
  createAudioDirector,
  type HabitatAcousticsHandle,
  type HabitatAcousticsParams,
  habitatProfileFromRing,
} from '@arcward/audio';
import type { LightSample } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector, type LightModuleLike } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_HABITAT_BASE_GAIN,
  deriveHabitatBiomeMix,
  ringSpecToHabitatRing,
  weatherDetailToStormIntensity,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live habitat-acoustics into AudioDirector with O’Neill FDN, >600 m AGL, daylight, storm, a11y, fallback & clean stop()', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const openSpec = makeSpec({ ends: 'rim', radiusM: 3e9, oceanFraction: 0.4 });
    const oneillSpec = makeSpec({
      name: 'island-three',
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      oceanFraction: 0.35,
    });
    const harness = createFakeApp(openSpec);
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    const paramUpdates: Array<Readonly<Partial<HabitatAcousticsParams>>> = [];
    const ringUpdates: Array<unknown> = [];
    let habitatStopped = 0;
    let currentProfile = habitatProfileFromRing(ringSpecToHabitatRing(openSpec));
    let connectedDest: AudioNode | null = null;

    const fakeLightMod: LightModuleLike = {
      createLightSample: () =>
        ({ sunVisible: 0.4, skyLight: 0.5, sunDir: [0, 1, 0], shade: 0 }) as unknown as LightSample,
      lightAtInto: (_spec, _s, _u, _t, out) => {
        out.sunVisible = 0.25;
        out.skyLight = 0.4;
        return out;
      },
    };

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: fakeLightMod,
      worldgenMod: null,
      startHabitat: (_ctx, dest, opts) => {
        connectedDest = dest;
        currentProfile = habitatProfileFromRing(opts.ring);
        if (opts.initialParams) paramUpdates.push({ ...opts.initialParams });
        const handle: HabitatAcousticsHandle = {
          ready: Promise.resolve(),
          get profile() {
            return currentProfile;
          },
          setParams(patch) {
            paramUpdates.push({ ...patch });
          },
          setRing(ring) {
            ringUpdates.push(ring);
            currentProfile = habitatProfileFromRing(ring);
            return currentProfile;
          },
          stats: async () => ({
            blocks: 1,
            isEnclosedCylinder: currentProfile.isEnclosedCylinder,
            rt60S: currentProfile.rt60S,
            activeChirps: 0,
            peakAbs: 0.1,
          }),
          stop() {
            habitatStopped++;
          },
        };
        return handle;
      },
    });

    // Unlock attaches habitat-acoustics to the director's ambience bus.
    ctrl.unlock();
    await Promise.resolve();
    expect(connectedDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().habitat.active).toBe(true);
    expect(ctrl.getStatus().habitat.isEnclosedCylinder).toBe(false);
    expect(ctrl.getStatus().habitat.rt60S).toBe(0);

    // Hot-swap into an enclosed O'Neill cylinder -> FDN reverb engages (`rt60S > 0`).
    harness.swapRing(oneillSpec);
    expect(ringUpdates).toHaveLength(1);
    expect(ctrl.getStatus().habitat.isEnclosedCylinder).toBe(true);
    expect(ctrl.getStatus().habitat.rt60S).toBeGreaterThan(1.2);

    // Climb above 600 m AGL & sample -> altitude whistle + twilight daylight propagate.
    harness.setLivePose({ ts0: 0, s: 100, u: 0, h: 820 }, [0, 0]);
    ctrl.sampleNow();
    const afterAltitude = paramUpdates[paramUpdates.length - 1];
    expect(afterAltitude?.aglM).toBeGreaterThan(600);
    expect(afterAltitude?.biome).toBe('alpine');
    expect(afterAltitude?.daylight).toBeCloseTo(0.75 * 0.25 + 0.25 * 0.4, 2);

    // Weather storm event propagates stormIntensity ducking cleanly.
    docTarget.emit('arcward:weather', { windSpeedMps: 20, severity: 'storm' });
    expect(ctrl.getStatus().habitat.stormIntensity).toBe(0.85);
    expect(paramUpdates[paramUpdates.length - 1]?.stormIntensity).toBe(0.85);

    // a11y mono + reducedMotion + ambienceGain + mute all sync into habitat-acoustics.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = paramUpdates[paramUpdates.length - 1];
    expect(afterA11y?.mono).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_HABITAT_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(paramUpdates[paramUpdates.length - 1]?.gain).toBe(0);

    // Helper coverage
    expect(weatherDetailToStormIntensity({ stormIntensity: 0.62 })).toBe(0.62);
    expect(weatherDetailToStormIntensity({ severity: 'gale' })).toBe(0.45);
    expect(deriveHabitatBiomeMix(4, 2, 0.4).biome).toBe('coast');
    expect(deriveHabitatBiomeMix(220, 2, 0.4).biome).toBe('meadow');

    // Clean idempotent stop() tears down habitat handle & reducedMotion listeners.
    ctrl.stop();
    ctrl.stop();
    expect(habitatStopped).toBe(1);
    expect(ctrl.habitat).toBeNull();
    expect(ctrl.getStatus().habitat.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects (headless/CSP): never throws!
    const fallbackCtrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        profile: habitatProfileFromRing(null),
        setParams() {},
        setRing: () => habitatProfileFromRing(null),
        stats: async () => ({
          blocks: 0,
          isEnclosedCylinder: false,
          rt60S: 0,
          activeChirps: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.habitat).toBeNull();
      expect(fallbackCtrl.getStatus().habitat.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
