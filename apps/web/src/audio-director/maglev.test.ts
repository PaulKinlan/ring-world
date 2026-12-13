import {
  computeTransitMaglevTargets,
  createAudioDirector,
  emptyTransitMaglevSample,
  mergeTransitMaglevSample,
  type TransitMaglevHandle,
  type TransitMaglevSampleInput,
} from '@arcward/audio';
import { describe, expect, it, vi } from 'vitest';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
  buildTransitMaglevSample,
  resolveAudioDirectorMaglevStatus,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live M4 maglev-transit AudioWorklet to arcward:transit-ride, arcward:transit-relay-repaired, vacuum & teardown', async () => {
    const temperateSpec = makeSpec();
    const airlessSpec = makeSpec({
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    });

    // 1. Pure sample/status mapping: idle zero-speed silent, under-floor tube cruising active,
    //    pressurized rim-wall car in vacuum keeps coil hum with 0 exterior rim wind shear.
    const idleSample = buildTransitMaglevSample({
      spec: temperateSpec,
      speedMps: 0,
      gain: AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const idleStatus = resolveAudioDirectorMaglevStatus(true, idleSample);
    expect(idleStatus.coilHum).toBe(0);
    expect(idleStatus.tubeWhoosh).toBe(0);

    const vacRimSample = buildTransitMaglevSample({
      spec: airlessSpec,
      lineMode: 'rim-wall',
      speedMps: 450,
      braking: 0.4,
      cabinPressurized: true,
      gain: AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
      reducedMotion: false,
      monoAudio: false,
    });
    const vacRimStatus = resolveAudioDirectorMaglevStatus(true, vacRimSample);
    expect(vacRimStatus.airDensity).toBe(0);
    expect(vacRimStatus.coilHum).toBeGreaterThan(0.2);
    expect(vacRimStatus.brakeWhine).toBeGreaterThan(0.05);
    expect(vacRimStatus.rimWindShear).toBe(0);

    // 2. Live AudioDirector controller wiring: craft bus routing, arcward:transit-ride doc->win dedup,
    //    station arrival detent, relay-repaired online detent (ignoring damaged), ring swap & teardown.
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
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const harness = createFakeApp(temperateSpec);

    const maglevUpdates: TransitMaglevSampleInput[] = [];
    const detentCalls: Array<{ strength: number; pan: number }> = [];
    let maglevDest: AudioNode | null = null;
    let maglevResets = 0;
    let maglevStops = 0;

    const ctrl = attachAudioDirector(harness.app, {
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
      startMaglev: (_ctx, dest, opts): TransitMaglevHandle => {
        maglevDest = dest;
        const cur = mergeTransitMaglevSample(emptyTransitMaglevSample(), opts.initialSample);
        let curTargets = computeTransitMaglevTargets(cur);
        return {
          ready: Promise.resolve(),
          get sample() {
            return cur;
          },
          get targets() {
            return curTargets;
          },
          setSample(patch) {
            maglevUpdates.push(patch);
            mergeTransitMaglevSample(cur, patch);
            curTargets = computeTransitMaglevTargets(cur);
            return curTargets;
          },
          triggerStationDetent(strength = 0.85, pan = 0) {
            detentCalls.push({ strength, pan });
          },
          reset() {
            maglevResets++;
          },
          stats: async () => ({
            blocks: 0,
            activeDetents: 0,
            detentCount: detentCalls.length,
            coilEnv: 0,
            tubeEnv: 0,
            rimEnv: 0,
            peakAbs: 0,
          }),
          stop() {
            maglevStops++;
          },
        };
      },
    });

    expect(ctrl.maglev).toBeNull();
    expect(ctrl.getStatus().maglev.active).toBe(false);

    ctrl.unlock();
    expect(ctrl.maglev).not.toBeNull();
    expect(maglevDest).toBe(director.categoryInput('craft'));
    expect(ctrl.getStatus().maglev.active).toBe(true);
    expect(ctrl.getStatus().maglev.speedMps).toBe(0);

    // Cruising under-floor tube ride (`phase: 'tube-cruise'`, `speedKms: 0.35 -> 350 m/s`, doc->win deduped).
    const cruiseEv = {
      type: 'arcward:transit-ride',
      detail: {
        active: true,
        ride: {
          phase: 'tube-cruise',
          speedKms: 0.35,
          progress: 0.25,
          rimWeightless: false,
        },
      },
    } as unknown as Event;
    docTarget.dispatchEvent(cruiseEv);
    winTarget.dispatchEvent(cruiseEv);
    expect(ctrl.getStatus().maglev.lineMode).toBe('under-floor-tube');
    expect(ctrl.getStatus().maglev.speedMps).toBeCloseTo(350, 1);
    expect(ctrl.getStatus().maglev.coilHum).toBeGreaterThan(0.2);
    expect(ctrl.getStatus().maglev.tubeWhoosh).toBeGreaterThan(0.1);
    expect(detentCalls.length).toBe(0);

    // Live `rim-ascend` engages 'rim-wall' mode even before weightless cruise (`rimWeightless: false`).
    docTarget.emit('arcward:transit-ride', {
      active: true,
      ride: {
        phase: 'rim-ascend',
        speedKms: 0.42,
        progress: 0.55,
        rimWeightless: false,
      },
    });
    expect(ctrl.getStatus().maglev.lineMode).toBe('rim-wall');
    expect(ctrl.getStatus().maglev.rimWindShear).toBeGreaterThan(0.1);
    expect(detentCalls.length).toBe(0);

    // Live `rim-cruise` maintains 'rim-wall' mode.
    docTarget.emit('arcward:transit-ride', {
      active: true,
      ride: {
        phase: 'rim-cruise',
        speedKms: 0.65,
        progress: 0.72,
        rimWeightless: true,
      },
    });
    expect(ctrl.getStatus().maglev.lineMode).toBe('rim-wall');
    expect(detentCalls.length).toBe(0);

    // Live `arriving` deceleration ramps brake whine AND fires 1 station arrival detent chime (deduped).
    const arrivingEv = {
      type: 'arcward:transit-ride',
      detail: {
        active: true,
        ride: {
          phase: 'arriving',
          speedKms: 0.18,
          progress: 0.88,
          rimWeightless: true,
        },
      },
    } as unknown as Event;
    docTarget.dispatchEvent(arrivingEv);
    winTarget.dispatchEvent(arrivingEv);
    expect(ctrl.getStatus().maglev.brakeWhine).toBeGreaterThan(0.1);
    expect(detentCalls.length).toBe(1);

    // Subsequent `ride: null` completion settles speed to 0 without double-firing the arrival detent.
    docTarget.emit('arcward:transit-ride', {
      active: true,
      ride: null,
    });
    expect(ctrl.getStatus().maglev.speedMps).toBe(0);
    expect(ctrl.getStatus().maglev.brakeWhine).toBe(0);
    expect(detentCalls.length).toBe(1);

    // Transit relay repair ignores 'damaged' and fires chime detent on 'online'.
    docTarget.emit('arcward:transit-relay-repaired', { stationId: 's1', stage: 'damaged' });
    expect(detentCalls.length).toBe(1);
    const onlineEv = {
      type: 'arcward:transit-relay-repaired',
      detail: { stationId: 's1', status: 'online' },
    } as unknown as Event;
    docTarget.dispatchEvent(onlineEv);
    winTarget.dispatchEvent(onlineEv);
    expect(detentCalls.length).toBe(2);

    // Ring swap resets maglev state & handle.
    harness.swapRing(airlessSpec);
    expect(maglevResets).toBe(1);
    expect(ctrl.getStatus().maglev.lineMode).toBe('under-floor-tube');
    expect(ctrl.getStatus().maglev.speedMps).toBe(0);

    ctrl.stop();
    expect(maglevStops).toBe(1);
    expect(ctrl.maglev).toBeNull();
    expect(ctrl.getStatus().maglev.active).toBe(false);
    expect(maglevUpdates.length).toBeGreaterThan(2);
    expect(docTarget.listeners.get('arcward:transit-ride')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:transit-ride')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:transit-relay-repaired')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:transit-relay-repaired')?.size ?? 0).toBe(0);

    // Rejected `ready` degrades cleanly.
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
      startBeacons: null,
      startWater: null,
      startCylinder: null,
      startVolcanic: null,
      startGlacier: null,
      startDesert: null,
      startShelter: null,
      startBuildersGate: null,
      startMaglev: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        sample: emptyTransitMaglevSample(),
        targets: computeTransitMaglevTargets(emptyTransitMaglevSample()),
        setSample: () => computeTransitMaglevTargets(emptyTransitMaglevSample()),
        triggerStationDetent() {},
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeDetents: 0,
          detentCount: 0,
          coilEnv: 0,
          tubeEnv: 0,
          rimEnv: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.maglev).toBeNull();
      expect(fallbackCtrl.getStatus().maglev.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
