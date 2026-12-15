import {
  computeSalarSaltflatsTargets,
  createAudioDirector,
  emptySalarSaltflatsSample,
  mergeSalarSaltflatsSample,
  type SalarSaltflatsHandle,
  type SalarSaltflatsSampleInput,
} from '@arcward/audio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { extractDirectorTelemetry } from '../sound-mixer/model.ts';
import { attachAudioDirector } from './boot.ts';
import { AUDIO_DIRECTOR_IDLE_STOP_MS } from './runtime/context.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_SALAR_CRACKLE_COOLDOWN_MS,
  AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN,
  buildSalarSaltflatsSample,
  resolveAudioDirectorSalarSaltflatsStatus,
  resolveSalarSaltflatsMode,
} from './types.ts';

describe('apps/web/src/audio-director salar-saltflats (#6452)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('maps salt-flats-v1 modes, enforces vacuum/wrecked/Option-B silence, routes live events + idle-stop teardown, and matches Sound Mixer telemetry', async () => {
    const salarSpec = makeSpec({
      generator: 'salt-flats-v1',
      atmosphere: { density: 1, tintRGB: [0.92, 0.94, 0.98], haze: 0.1 },
    });
    const nonSalarSpec = makeSpec({
      generator: 'desert-dunes-v1',
      atmosphere: { density: 1, tintRGB: [0.9, 0.85, 0.7], haze: 0.15 },
    });
    const oneillSalarSpec = makeSpec({
      generator: 'salt-flats-v1',
      ends: 'caps',
      bands: 6,
      circumferenceM: 12_000,
      atmosphere: { density: 1, tintRGB: [0.92, 0.94, 0.98], haze: 0.1 },
    });
    const airlessSalarSpec = makeSpec({
      generator: 'salt-flats-v1',
      atmosphere: { density: 0, tintRGB: [0.92, 0.94, 0.98], haze: 0 },
    });
    const wreckedSalarSpec = makeSpec({
      generator: 'salt-flats-v1',
      condition: 'wrecked',
      atmosphere: { density: 1, tintRGB: [0.92, 0.94, 0.98], haze: 0.1 },
    });

    // 1. Generator mode resolution.
    expect(resolveSalarSaltflatsMode(salarSpec)).toBe('mirror-basin');
    expect(resolveSalarSaltflatsMode({ generator: '  SALT-FLATS-V1 ' })).toBe('mirror-basin');
    expect(resolveSalarSaltflatsMode(nonSalarSpec)).toBeNull();
    expect(resolveSalarSaltflatsMode(null)).toBeNull();

    // 2. Pure active salt-flat sample + Sound Mixer status parity.
    const activeSample = buildSalarSaltflatsSample({
      spec: salarSpec,
      pos: { ts0: 0, s: 1_200, u: 0, h: 6 },
      groundH: 4,
      aglM: 2,
      heightM: 6,
      daylight: 0.85,
      windSpeedMps: 9,
      gain: AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const activeStatus = resolveAudioDirectorSalarSaltflatsStatus(true, activeSample);
    expect(activeStatus.active).toBe(true);
    expect(activeStatus.mode).toBe('mirror-basin');
    expect(activeStatus.salarPresence).toBeGreaterThan(0.85);
    expect(activeStatus.vacuumSilent).toBe(false);
    expect(activeStatus.optionBSilent).toBe(false);
    expect(activeStatus.shimmerLevel).toBeGreaterThan(0);
    expect(activeStatus.humLevel).toBeGreaterThan(0);
    expect(activeStatus.crackleRateHz).toBeGreaterThan(0);
    expect(activeStatus.chimeRateHz).toBeGreaterThan(0);

    const mixerChip = extractDirectorTelemetry({ salarSaltflats: activeStatus }, false).find(
      (c) => c.id === 'salar-saltflats',
    );
    expect(mixerChip).toEqual({
      id: 'salar-saltflats',
      label: 'Salar Salt Flats',
      active: true,
      detail: `Mirror Basin ${Math.round(activeStatus.salarPresence * 100)}%`,
    });

    // 3. O'Neill Option B glass skylight bays, vacuum, wrecked & deep submerged silence.
    const optionBGlassSample = buildSalarSaltflatsSample({
      spec: oneillSalarSpec,
      pos: { ts0: 0, s: 2_500, u: 0, h: 4 },
      groundH: 2,
      aglM: 2,
      heightM: 4,
      daylight: 0.7,
      windSpeedMps: 10,
      gain: AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const optionBGlassStatus = resolveAudioDirectorSalarSaltflatsStatus(true, optionBGlassSample);
    expect(optionBGlassStatus.inOptionBWindow).toBe(true);
    expect(optionBGlassStatus.optionBSilent).toBe(true);
    expect(optionBGlassStatus.salarPresence).toBe(0);
    expect(optionBGlassStatus.shimmerLevel).toBe(0);
    expect(optionBGlassStatus.humLevel).toBe(0);

    const airlessSample = buildSalarSaltflatsSample({
      spec: airlessSalarSpec,
      pos: { ts0: 0, s: 1_200, u: 0, h: 4 },
      groundH: 2,
      aglM: 2,
      heightM: 4,
      daylight: 0.8,
      windSpeedMps: 8,
      gain: AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorSalarSaltflatsStatus(true, airlessSample).vacuumSilent).toBe(true);
    expect(resolveAudioDirectorSalarSaltflatsStatus(true, airlessSample).shimmerLevel).toBe(0);

    const wreckedSample = buildSalarSaltflatsSample({
      spec: wreckedSalarSpec,
      pos: { ts0: 0, s: 1_200, u: 0, h: 4 },
      groundH: 2,
      aglM: 2,
      heightM: 4,
      daylight: 0.8,
      windSpeedMps: 8,
      gain: AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(resolveAudioDirectorSalarSaltflatsStatus(true, wreckedSample).vacuumSilent).toBe(true);
    expect(resolveAudioDirectorSalarSaltflatsStatus(true, wreckedSample).shimmerLevel).toBe(0);

    const submergedSample = buildSalarSaltflatsSample({
      spec: salarSpec,
      pos: { ts0: 0, s: 1_200, u: 0, h: -6 },
      groundH: -8,
      aglM: 2,
      heightM: -6,
      daylight: 0.8,
      windSpeedMps: 8,
      gain: AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(submergedSample.salarPresence).toBe(0);

    // 4. Live attachAudioDirector wiring, bus routing, weather/cave/bloom/a11y propagation,
    // idle-stop teardown on ring leave + re-entry restart, and graceful ready rejection fallback.
    vi.useFakeTimers();
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const fakeCtx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: () => ({
        gain: { value: 1, setTargetAtTime() {} },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: () => {},
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx });
    const harness = createFakeApp(salarSpec, {
      pos: { ts0: 0, s: 1_200, u: 0, h: 6 },
    });

    let salarStarts = 0;
    let salarDest: AudioNode | null = null;
    const salarUpdates: SalarSaltflatsSampleInput[] = [];
    const crackleCalls: number[] = [];
    const chimeCalls: number[] = [];
    let salarResets = 0;
    let salarStops = 0;
    let fakeNowMs = 50_000;

    const ctrl = attachAudioDirector(harness.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      nowMs: () => fakeNowMs,
      lightMod: {
        createLightSample: () =>
          ({ sunVisible: 0.9, skyLight: 0.9, sunDir: [0, 1, 0], shade: 0 }) as never,
        lightAtInto: (_spec, _s, _u, _t, out) => {
          (out as { sunVisible: number }).sunVisible = 0.9;
          (out as { skyLight: number }).skyLight = 0.9;
          return out;
        },
      },
      worldgenMod: {
        ringContext: () => ({}) as never,
        heightAt: () => 4,
      },
      startHabitat: null,
      startTraversal: null,
      startStorm: null,
      startBiome: null,
      startBeacons: null,
      startWater: null,
      startCylinder: null,
      startVolcanic: null,
      startGlacier: null,
      startDesert: null,
      startShelter: null,
      startBuildersGate: null,
      startMaglev: null,
      startSoaringWind: null,
      startExcavation: null,
      startCaveDrip: null,
      startAuroraChoir: null,
      startTidalEstuary: null,
      startRedwoodCanopy: null,
      startObsidianSteppe: null,
      startCoralLagoon: null,
      startSalarSaltflats: (_ctx, dest, options): SalarSaltflatsHandle => {
        salarStarts++;
        salarDest = dest;
        const sample = emptySalarSaltflatsSample();
        mergeSalarSaltflatsSample(sample, options?.initialSample);
        let targets = computeSalarSaltflatsTargets(sample);
        if (options?.initialSample) salarUpdates.push({ ...options.initialSample });
        return {
          ready: Promise.resolve(),
          get sample() {
            return { ...sample };
          },
          get targets() {
            return targets;
          },
          setSample: (patch) => {
            salarUpdates.push(patch);
            mergeSalarSaltflatsSample(sample, patch);
            targets = computeSalarSaltflatsTargets(sample);
            return targets;
          },
          triggerCrustCrackle: (strength = 0.7) => {
            crackleCalls.push(strength);
          },
          triggerBrineChime: (strength = 0.7) => {
            chimeCalls.push(strength);
          },
          reset: () => {
            salarResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeVoices: 0,
            crackleCount: crackleCalls.length,
            chimeCount: chimeCalls.length,
            shimmerEnv: 0,
            humEnv: 0,
            peakAbs: 0,
          }),
          stop: () => {
            salarStops++;
          },
        };
      },
    });

    expect(ctrl.salarSaltflats).toBeNull();
    expect(ctrl.getStatus().salarSaltflats.active).toBe(false);

    ctrl.unlock();
    expect(salarStarts).toBe(1);
    expect(ctrl.salarSaltflats).not.toBeNull();
    expect(salarDest).toBe(director.categoryInput('ambience'));
    expect(ctrl.getStatus().salarSaltflats.active).toBe(true);
    expect(ctrl.getStatus().salarSaltflats.mode).toBe('mirror-basin');
    expect(ctrl.getStatus().salarSaltflats.salarPresence).toBeGreaterThan(0.8);

    // Live weather wind updates modulate shimmer & hum.
    winTarget.emit('arcward:weather', {
      windSpeedMps: 16,
      stormIntensity: 0.25,
      precipKind: 'clear',
    });
    expect(ctrl.getStatus().salarSaltflats.windSpeedMps).toBe(16);
    expect(ctrl.getStatus().salarSaltflats.shimmerLevel).toBeGreaterThan(0);

    // Earned dawn bloom inside active salt-flats triggers brine chime.
    expect(ctrl.triggerBloom('dawn')).toBe(true);
    expect(chimeCalls.length).toBe(1);

    // Cave occlusion damps presence; emerging back onto the flat triggers arrival crust crackle.
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0.95,
      depthBelowM: 40,
      dripActivity: 0.8,
      caveTheme: 'karst-grotto',
    });
    expect(ctrl.getStatus().salarSaltflats.salarPresence).toBeLessThan(0.2);

    fakeNowMs += AUDIO_DIRECTOR_SALAR_CRACKLE_COOLDOWN_MS + 1_000;
    docTarget.emit('arcward:underground-cave-acoustics', {
      enclosure: 0,
      depthBelowM: 0,
      dripActivity: 0,
    });
    expect(ctrl.getStatus().salarSaltflats.salarPresence).toBeGreaterThan(0.8);
    expect(crackleCalls.length).toBe(1);

    // Reduced-motion a11y propagation.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, { reducedMotion: true });
    expect(salarUpdates[salarUpdates.length - 1]?.reducedMotion).toBe(true);

    // Leaving salt-flats-v1 arms 5,000 ms grace idle-stop teardown; re-entering restarts cleanly.
    harness.swapRing(nonSalarSpec);
    expect(salarResets).toBe(1);
    expect(ctrl.getStatus().salarSaltflats.salarPresence).toBe(0);
    vi.advanceTimersByTime(AUDIO_DIRECTOR_IDLE_STOP_MS - 1);
    expect(salarStops).toBe(0);
    vi.advanceTimersByTime(1);
    expect(salarStops).toBe(1);
    expect(ctrl.salarSaltflats).toBeNull();
    expect(ctrl.getStatus().salarSaltflats.active).toBe(false);

    harness.swapRing(salarSpec);
    expect(salarStarts).toBe(2);
    expect(ctrl.salarSaltflats).not.toBeNull();
    expect(ctrl.getStatus().salarSaltflats.active).toBe(true);

    // Switching to airless salt-flats enforces vacuum silence.
    harness.swapRing(airlessSalarSpec);
    expect(ctrl.getStatus().salarSaltflats.vacuumSilent).toBe(true);
    expect(ctrl.getStatus().salarSaltflats.shimmerLevel).toBe(0);

    ctrl.stop();
    expect(salarStops).toBe(2);
    expect(ctrl.salarSaltflats).toBeNull();
    expect(ctrl.getStatus().salarSaltflats.active).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    // Rejected AudioWorklet ready falls back gracefully.
    const fallbackCtrl = attachAudioDirector(createFakeApp(salarSpec).app, {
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
      startBeacons: null,
      startWater: null,
      startCylinder: null,
      startVolcanic: null,
      startGlacier: null,
      startDesert: null,
      startShelter: null,
      startBuildersGate: null,
      startMaglev: null,
      startSoaringWind: null,
      startExcavation: null,
      startCaveDrip: null,
      startAuroraChoir: null,
      startTidalEstuary: null,
      startRedwoodCanopy: null,
      startObsidianSteppe: null,
      startCoralLagoon: null,
      startSalarSaltflats: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptySalarSaltflatsSample(),
        targets: computeSalarSaltflatsTargets(emptySalarSaltflatsSample()),
        setSample: () => computeSalarSaltflatsTargets(emptySalarSaltflatsSample()),
        triggerCrustCrackle() {},
        triggerBrineChime() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeVoices: 0,
          crackleCount: 0,
          chimeCount: 0,
          shimmerEnv: 0,
          humEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackCtrl.salarSaltflats).toBeNull();
    expect(fallbackCtrl.getStatus().salarSaltflats.active).toBe(false);
    fallbackCtrl.stop();
    director.dispose();
  });
});
