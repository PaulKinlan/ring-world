import {
  type BeaconChimeParams,
  type BeaconChimesHandle,
  createAudioDirector,
  emptyBeaconChimeParams,
} from '@arcward/audio';
import type { RingPos } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_BEACON_BASE_GAIN,
  type BeaconLandmarkCandidate,
  buildBeaconChimeParams,
  generateDeterministicBeaconCandidates,
  isPoseInOptionBWindow,
  resolveNearbyBeaconChimeSources,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live beacon-chimes into ui bus on unlock, resolves wrap-safe azimuth & flyby Doppler, Option B strip safety, airless silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const circM = 20_480;
    const openSpec = makeSpec({
      name: 'beacon-ring',
      seed: 0x1122_3344_5566_7788n,
      ends: 'rim',
      circumferenceM: circM,
      radiusM: 3_259,
      widthM: 32_000,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const oneillOddSpec = makeSpec({
      name: 'oneill-beacons-3bands',
      seed: 0xdead_beef_cafe_1234n,
      ends: 'caps',
      bands: 3,
      circumferenceM: circM,
      radiusM: 3_200,
      widthM: 32_000,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });
    const airlessSpec = makeSpec({
      name: 'airless-beacons',
      atmosphere: { density: 0.01, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });

    // 1. Pure wrap-safe distance across s = 0 / circM seam, camera-relative azimuth, and flyby Doppler.
    const wrapCandidates: BeaconLandmarkCandidate[] = [
      // Across seam: listener at s = 20,440 m, beacon at s = 30 m -> ds = +70 m ahead (+s).
      { id: 101, category: 'portal', pos: { ts0: 0, s: 30, u: 0, h: 12 }, strength: 1 },
      // To the right (+u = +120 m) when facing +s (yaw = 0) -> azimuth = +pi/2.
      { id: 102, category: 'ruin', pos: { ts0: 319, s: 24, u: 120, h: 12 }, strength: 0.9 },
      // To the left (-u = -160 m) -> azimuth = -pi/2.
      { id: 103, category: 'cairn', pos: { ts0: 319, s: 24, u: -160, h: 12 }, strength: 0.8 },
      // 4th near source.
      { id: 104, category: 'station', pos: { ts0: 319, s: 24, u: 250, h: 12 }, strength: 0.8 },
      // 5th source (capped to 4 nearest).
      { id: 105, category: 'ruin', pos: { ts0: 319, s: 24, u: 350, h: 12 }, strength: 0.7 },
      // Out of range (>= 600 m).
      { id: 106, category: 'portal', pos: { ts0: 319, s: 24, u: 700, h: 12 }, strength: 1 },
    ];
    // 319 * 64 + 24 = 20,440 m (40 m before wrap seam).
    const nearSeamPos: RingPos = { ts0: 319, s: 24, u: 0, h: 12 };
    const resolved = resolveNearbyBeaconChimeSources({
      spec: openSpec,
      pos: nearSeamPos,
      listenerYawRad: 0,
      velS: 45, // flying +s directly toward portal 101 -> approaching (-45 m/s)
      velU: 0,
      velH: 0,
      candidates: wrapCandidates,
    });
    expect(resolved).toHaveLength(4);
    expect(resolved[0]?.id).toBe(101);
    expect(resolved[0]?.distanceM).toBeCloseTo(70, 2);
    expect(resolved[0]?.azimuthRad).toBeCloseTo(0, 3);
    expect(resolved[0]?.radialVelocityMps).toBeCloseTo(-45, 2);
    expect(resolved[1]?.id).toBe(102);
    expect(resolved[1]?.azimuthRad).toBeCloseTo(Math.PI * 0.5, 3);
    expect(resolved[2]?.id).toBe(103);
    expect(resolved[2]?.azimuthRad).toBeCloseTo(-Math.PI * 0.5, 3);
    expect(resolved[3]?.id).toBe(104);

    // Turning yaw = +pi/2 faces +u directly, placing beacon 102 straight ahead (azimuth = 0).
    const turned = resolveNearbyBeaconChimeSources({
      spec: openSpec,
      pos: nearSeamPos,
      listenerYawRad: Math.PI * 0.5,
      velS: -45, // receding from portal 101 -> +45 m/s
      velU: 0,
      velH: 0,
      candidates: wrapCandidates,
    });
    const b102 = turned.find((s) => s.id === 102);
    const b101 = turned.find((s) => s.id === 101);
    expect(b102?.azimuthRad).toBeCloseTo(0, 3);
    expect(b101?.radialVelocityMps).toBeCloseTo(45, 2);

    // 2. Option B glass window strip exclusion on odd bands=3 (6 total strips) + axial dock allowance.
    const stripLen = circM / 6;
    const windowSurfacePos: RingPos = { ts0: 0, s: stripLen * 1.5, u: 0, h: 12 };
    const landSurfacePos: RingPos = { ts0: 0, s: stripLen * 0.5, u: 0, h: 12 };
    const axialDockPos: RingPos = { ts0: 0, s: stripLen * 1.5, u: 0, h: 3_200 };
    const optBSources = resolveNearbyBeaconChimeSources({
      spec: oneillOddSpec,
      pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 2_900 },
      listenerYawRad: 0,
      candidates: [
        { id: 201, category: 'ruin', pos: windowSurfacePos },
        { id: 202, category: 'station', pos: axialDockPos, isAxialDock: true },
      ],
    });
    expect(optBSources.map((s) => s.id)).toEqual([202]);

    // Deterministic generator never places surface beacons on Option B window strips, and emits axial docks aloft.
    const detHighAxial = generateDeterministicBeaconCandidates(oneillOddSpec, {
      ts0: 0,
      s: stripLen * 1.5,
      u: 0,
      h: 2_800,
    });
    expect(detHighAxial.some((c) => c.isAxialDock && c.category === 'station')).toBe(true);
    for (const c of detHighAxial) {
      if (!c.isAxialDock) {
        expect(isPoseInOptionBWindow(oneillOddSpec, c.pos)).toBe(false);
      }
    }
    const detLand = generateDeterministicBeaconCandidates(oneillOddSpec, landSurfacePos);
    for (const c of detLand) {
      expect(isPoseInOptionBWindow(oneillOddSpec, c.pos)).toBe(false);
    }

    // 3. Airless vacuum ring (density <= 0.02) enforces exact airDensity = 0 and empty sources.
    const airlessParams = buildBeaconChimeParams({
      spec: airlessSpec,
      pos: nearSeamPos,
      listenerYawRad: 0,
      gain: 0.52,
      reducedMotion: false,
      monoAudio: false,
      candidates: wrapCandidates,
    });
    expect(airlessParams.airDensity).toBe(0);
    expect(airlessParams.sources).toEqual([]);

    // 4. BigInt RingSpec seed determinism.
    const seedParamsA = buildBeaconChimeParams({
      spec: openSpec,
      pos: nearSeamPos,
      listenerYawRad: 0,
      gain: 0.5,
      reducedMotion: false,
      monoAudio: false,
      candidates: [],
    });
    const seedParamsB = buildBeaconChimeParams({
      spec: oneillOddSpec,
      pos: nearSeamPos,
      listenerYawRad: 0,
      gain: 0.5,
      reducedMotion: false,
      monoAudio: false,
      candidates: [],
    });
    expect(seedParamsA.seed).toBe(0x5566_7788);
    expect(seedParamsB.seed).toBe(0xcafe_1234);

    // 5. Live attachAudioDirector integration: ui bus routing, flyby Doppler, teleport zeroing, a11y, mute, ring reset & fallback.
    let now = 1_000;
    const harness = createFakeApp(openSpec);
    let closedCount = 0;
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
      close: () => {
        closedCount++;
      },
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });

    let startedDest: AudioNode | null = null;
    const paramUpdates: Array<Partial<BeaconChimeParams>> = [];
    let resetCalls = 0;
    let stopCalls = 0;

    const liveCandidate: BeaconLandmarkCandidate[] = [
      { id: 301, category: 'portal', pos: { ts0: 0, s: 250, u: 0, h: 12 }, strength: 1 },
    ];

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
      startTraversal: null,
      startStorm: null,
      startBiome: null,
      resolveBeaconCandidates: () => liveCandidate,
      startBeacons: (_ctx, destination, options): BeaconChimesHandle => {
        startedDest = destination;
        const cur = { ...emptyBeaconChimeParams(), ...options.initialParams };
        if (options.initialParams) paramUpdates.push({ ...options.initialParams });
        return {
          ready: Promise.resolve(),
          params: cur,
          setParams(patch) {
            Object.assign(cur, patch);
            paramUpdates.push({ ...patch });
          },
          setSources(sources) {
            cur.sources = sources;
            paramUpdates.push({ sources });
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeSources: cur.sources.length,
            ringingChimes: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    expect(ctrl.beacons).toBeNull();
    expect(ctrl.getStatus().beacons.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.beacons).not.toBeNull();
    expect(ctrl.getStatus().beacons.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('ui'));

    // Fly toward portal 301 (+s at 50 m/s): approaching radial velocity < 0.
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 100, u: 0, h: 12 },
      look: [0, 0],
      mode: 'fly',
      timeS: 1,
    });
    now += 1_000;
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 150, u: 0, h: 12 },
      look: [0, 0],
      mode: 'fly',
      timeS: 2,
    });
    const flybyUpdate = paramUpdates[paramUpdates.length - 1];
    expect(flybyUpdate?.sources?.[0]?.id).toBe(301);
    expect(flybyUpdate?.sources?.[0]?.distanceM).toBeCloseTo(100, 1);
    expect(flybyUpdate?.sources?.[0]?.radialVelocityMps).toBeCloseTo(-50, 1);
    expect(ctrl.getStatus().beacons.activeSources).toBe(1);
    expect(ctrl.getStatus().beacons.nearestCategory).toBe('portal');

    // Teleport jump > 500 m zeroes Doppler velocity instead of spiking.
    now += 100;
    harness.emitSim('view', {
      type: 'view',
      pos: { ts0: 0, s: 200, u: 520, h: 12 },
      look: [0, 0],
      mode: 'fly',
      timeS: 2.1,
    });
    const afterTeleport = paramUpdates[paramUpdates.length - 1];
    expect(afterTeleport?.sources?.[0]?.radialVelocityMps).toBe(0);

    // a11y-settings (monoAudio, uiGain, reducedMotion) & master mute sync.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      uiGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = paramUpdates[paramUpdates.length - 1];
    expect(afterA11y?.monoAudio).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_BEACON_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(paramUpdates[paramUpdates.length - 1]?.gain).toBe(0);
    ctrl.setMuted(false);

    // Ring swap resets beacon-chimes & enforces airless vacuum silence.
    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(1);
    expect(paramUpdates[paramUpdates.length - 1]?.airDensity).toBe(0);
    expect(ctrl.getStatus().beacons.activeSources).toBe(0);

    // Idempotent stop() tears down beacon handle without closing caller ctx.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closedCount).toBe(0);
    expect(ctrl.beacons).toBeNull();
    expect(ctrl.getStatus().beacons.active).toBe(false);

    // Graceful fallback when AudioWorklet `ready` rejects.
    const fallbackCtrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      startHabitat: null,
      startTraversal: null,
      startStorm: null,
      startBiome: null,
      startBeacons: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        params: emptyBeaconChimeParams(),
        setParams() {},
        setSources() {},
        reset() {},
        stats: async () => ({ blocks: 0, activeSources: 0, ringingChimes: 0, peakAbs: 0 }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.beacons).toBeNull();
      expect(fallbackCtrl.getStatus().beacons.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
