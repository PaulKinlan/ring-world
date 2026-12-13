import {
  createAudioDirector,
  emptyTraversalAudioParams,
  type TraversalAudioHandle,
  type TraversalAudioParams,
  type TraversalCadenceInput,
} from '@arcward/audio';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN,
  classifyTraversalMode,
  resolveTraversalSurfaceForPose,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live traversal-audio into AudioDirector with 120 Hz-safe velocity, O’Neill metal mullions, glider/fly, vacuum, a11y & clean stop()', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const openSpec = makeSpec({
      ends: 'rim',
      radiusM: 3e9,
      circumferenceM: 18_849_555_921,
      oceanFraction: 0.4,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const oneillBanded = makeSpec({
      name: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      oceanFraction: 0.3,
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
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

    const paramUpdates: Array<Readonly<Partial<TraversalAudioParams>>> = [];
    const cadenceCalls: TraversalCadenceInput[] = [];
    let connectedDest: AudioNode | null = null;
    let resetCalls = 0;
    let stopCalls = 0;
    let now = 1_000;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: (_ctx, dest, opts) => {
        connectedDest = dest;
        if (opts.initialParams) paramUpdates.push({ ...opts.initialParams });
        const handle: TraversalAudioHandle = {
          ready: Promise.resolve(),
          params: emptyTraversalAudioParams(),
          setParams(patch) {
            paramUpdates.push({ ...patch });
          },
          trigger() {},
          advanceCadence(input) {
            cadenceCalls.push(input);
            return null;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({ blocks: 1, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 }),
          stop() {
            stopCalls++;
          },
        };
        return handle;
      },
    });

    ctrl.unlock();
    await Promise.resolve();
    expect(connectedDest).toBe(director.categoryInput('footsteps'));
    expect(ctrl.getStatus().traversal.active).toBe(true);

    // 1. Prime baseline at h = 12.5 m (agl ~ 0.5 m grounded), then sprint at ~9.5 m/s across 120 Hz (8 ms) frames!
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 10, u: 0, h: 12.5 },
      look: [0, 0],
      mode: 'walk',
      timeS: 1,
    });
    for (let i = 1; i <= 4; i++) {
      now += 8;
      harness.emitSim('view', {
        type: 'view',
        pos: { ts0: 0, s: 10 + i * 0.076, u: 0, h: 12.5 },
        look: [0, 0],
        mode: 'walk',
        timeS: 1 + i * 0.008,
      });
    }
    expect(ctrl.getStatus().traversal.mode).toBe('sprint');
    expect(ctrl.getStatus().traversal.speedMps).toBeCloseTo(9.5, 0);
    expect(cadenceCalls.length).toBeGreaterThanOrEqual(2);

    // 2. Airborne glide descent -> 'glider' mode with negative verticalSpeedMps.
    now += 40;
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 11.1, u: 0, h: 42 },
      look: [0.1, -0.1],
      mode: 'walk',
      timeS: 2,
    });
    now += 50;
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 12.1, u: 0, h: 41.2 },
      look: [0.2, -0.15],
      mode: 'walk',
      timeS: 2.05,
    });
    expect(ctrl.getStatus().traversal.mode).toBe('glider');
    expect(ctrl.getStatus().traversal.grounded).toBe(false);
    expect(ctrl.getStatus().traversal.verticalSpeedMps).toBeLessThan(-10);

    // 3. Surface classification across O'Neill Option B metal mullions & Ringworld biomes.
    expect(
      resolveTraversalSurfaceForPose(oneillBanded, { ts0: 80, s: 0, u: 0, h: 5 }, 5, 0), // 5120 / 20480 = 0.25 -> window strip 1!
    ).toBe('metal');
    // Defaulted `oneill-banded-v1` cylinder omits `bands` (`generate.ts` omits `DEFAULT_RING_BANDS`),
    // yet must still classify window strips & mullions as `metal` and land interior as terrain (#5323).
    const oneillDefaulted = makeSpec({
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: undefined,
      circumferenceM: 20_480,
      oceanFraction: 0,
    });
    expect(
      resolveTraversalSurfaceForPose(oneillDefaulted, { ts0: 80, s: 0, u: 0, h: 5 }, 5, 0), // 5120 / 20480 = 0.25 -> window strip 1
    ).toBe('metal');
    expect(
      resolveTraversalSurfaceForPose(oneillDefaulted, { ts0: 26, s: 0, u: 0, h: 5 }, 5, 0), // 1664 / 20480 = 0.08125 -> land strip 0 center
    ).toBe('grass');
    expect(
      resolveTraversalSurfaceForPose(oneillDefaulted, { ts0: 0, s: 20, u: 0, h: 5 }, 5, 0), // frac < 0.025 -> mullion border
    ).toBe('metal');
    // Odd `bands: 3` (= 3 pairs = 6 strips) aligns strip 1 (5120 m) as window `metal` and strip 2 (8500 m) as land.
    const oneillOdd = { ...oneillDefaulted, bands: 3 };
    expect(resolveTraversalSurfaceForPose(oneillOdd, { ts0: 80, s: 0, u: 0, h: 5 }, 5, 0)).toBe(
      'metal',
    );
    expect(resolveTraversalSurfaceForPose(oneillOdd, { ts0: 0, s: 8_500, u: 0, h: 5 }, 5, 0)).toBe(
      'grass',
    );
    // Continuous Option A cylinder (`oneill-habitat-v1`) with omitted `bands` remains normal terrain.
    const oneillOptionA = makeSpec({
      ends: 'caps',
      generator: 'oneill-habitat-v1',
      bands: undefined,
      circumferenceM: 20_480,
      oceanFraction: 0,
    });
    expect(resolveTraversalSurfaceForPose(oneillOptionA, { ts0: 80, s: 0, u: 0, h: 5 }, 5, 0)).toBe(
      'grass',
    );
    expect(resolveTraversalSurfaceForPose(openSpec, { ts0: 0, s: 0, u: 0, h: 1 }, 0.8, 0.2)).toBe(
      'shallow_water',
    );
    expect(resolveTraversalSurfaceForPose(openSpec, { ts0: 0, s: 0, u: 0, h: 4 }, 4, 0)).toBe(
      'sand',
    );
    expect(resolveTraversalSurfaceForPose(openSpec, { ts0: 0, s: 0, u: 0, h: 500 }, 500, 0)).toBe(
      'snow',
    );
    expect(resolveTraversalSurfaceForPose(openSpec, { ts0: 0, s: 0, u: 0, h: 240 }, 240, 0)).toBe(
      'rock',
    );
    expect(classifyTraversalMode('walk', true, 15.0, 0)).toBe('dash');
    expect(classifyTraversalMode('fly', false, 60, 0)).toBe('fly');

    // 4. Ring swap into vacuum O'Neill cylinder resets cadence & sends airDensity = 0.
    harness.swapRing(oneillBanded);
    expect(resetCalls).toBe(1);
    expect(paramUpdates[paramUpdates.length - 1]?.airDensity).toBe(0);

    // 5. a11y-settings sync (`monoAudio`, `effectsGain`, `reducedMotion`) + mute.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      effectsGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = paramUpdates[paramUpdates.length - 1];
    expect(afterA11y?.mono).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(paramUpdates[paramUpdates.length - 1]?.gain).toBe(0);

    // 6. Clean idempotent stop() tears down traversal handle.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(ctrl.traversal).toBeNull();
    expect(ctrl.getStatus().traversal.active).toBe(false);

    // 7. Graceful fallback when AudioWorklet `ready` rejects.
    const fallbackCtrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        params: emptyTraversalAudioParams(),
        setParams() {},
        trigger() {},
        advanceCadence: () => null,
        reset() {},
        stats: async () => ({ blocks: 0, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.traversal).toBeNull();
      expect(fallbackCtrl.getStatus().traversal.active).toBe(false);
    });
    fallbackCtrl.stop();

    // 8. Uphill walking on a 10° slope with EYE_HEIGHT_M = 1.65 m stays grounded cleanly without 500 ms polling.
    const uphillCadence: TraversalCadenceInput[] = [];
    let uphillNow = 5_000;
    const uphillCtrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => uphillNow,
      pollMs: 0,
      lightMod: null,
      worldgenMod: {
        ringContext: () => ({}) as unknown as import('@arcward/worldgen').RingContext,
        heightAt: (_ctx, _ts0, s) => 10 + 0.2 * s,
      },
      startHabitat: null,
      startTraversal: () => ({
        ready: Promise.resolve(),
        params: emptyTraversalAudioParams(),
        setParams() {},
        trigger() {},
        advanceCadence(input) {
          uphillCadence.push(input);
          return null;
        },
        reset() {},
        stats: async () => ({ blocks: 0, activeVoices: 0, aeroEnvelope: 0, peakAbs: 0 }),
        stop() {},
      }),
    });
    uphillCtrl.unlock();
    for (let step = 0; step <= 6; step++) {
      const sPos = step * 1.5; // Climbs +1.8 m total across 6 steps (> old 1.8 m stale margin!)
      const groundAtS = 10 + 0.2 * sPos;
      if (step > 0) uphillNow += 150;
      harness.emitSim('view', {
        type: 'view',
        pos: { ts0: 0, s: sPos, u: 0, h: groundAtS + 1.65 },
        look: [0, 0],
        mode: 'walk',
        timeS: 10 + step * 0.15,
      });
    }
    expect(uphillCadence.length).toBe(6);
    expect(uphillCadence.every((c) => c.grounded)).toBe(true);
    uphillCtrl.stop();
    director.dispose();
  });
});
