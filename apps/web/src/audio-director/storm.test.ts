import {
  createAudioDirector,
  emptyWeatherAudioParams,
  type StormFrontAudioHandle,
  type WeatherAudioParams,
} from '@arcward/audio';
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import { attachAudioDirector } from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_STORM_BASE_GAIN,
  AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS,
  extractStormWeatherSample,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('wires live storm-audio into weather bus on unlock, reacts to window/doc weather + coupled storms + flashes, enforces vacuum silence, a11y/mute & graceful fallback', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const airlessSpec = makeSpec({
      name: 'airless-storm-ring',
      atmosphere: { density: 0, tintRGB: [0.6, 0.8, 1], haze: 0 },
    });
    const earthSpec = makeSpec({
      name: 'stormy-ring',
      oceanFraction: 0.5,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });
    const harness = createFakeApp(earthSpec);
    let closedCount = 0;
    const closeCount = () => closedCount;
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
    let now = 20_000;
    const director = createAudioDirector({
      context: fakeCtx,
      nowMs: () => now,
    });
    let startedDest: AudioNode | null = null;
    const paramUpdates: Array<Partial<WeatherAudioParams>> = [];
    const thunderTriggers: Array<{ distanceM: number; azimuthRad: number; intensity: number }> = [];
    let resetCalls = 0;
    let stopCalls = 0;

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
      startStorm: (_ctx, destination, options): StormFrontAudioHandle => {
        startedDest = destination;
        if (options.initialParams) paramUpdates.push({ ...options.initialParams });
        const cur = emptyWeatherAudioParams();
        return {
          ready: Promise.resolve(),
          params: cur,
          setParams(patch) {
            paramUpdates.push({ ...patch });
          },
          triggerThunder(distanceM, azimuthRad = 0, intensity = 1) {
            thunderTriggers.push({ distanceM, azimuthRad, intensity });
            return distanceM / 343;
          },
          reset() {
            resetCalls++;
          },
          stats: async () => ({
            blocks: 0,
            activeThunder: 0,
            pendingThunder: 0,
            precipEnvelope: 0,
            peakAbs: 0,
          }),
          stop() {
            stopCalls++;
          },
        };
      },
    });

    // Not started before gesture unlock.
    expect(ctrl.storm).toBeNull();
    expect(ctrl.getStatus().storm.active).toBe(false);

    // 1. Unlock connects storm-audio straight into director.categoryInput('weather').
    ctrl.unlock();
    expect(ctrl.storm).not.toBeNull();
    expect(ctrl.getStatus().storm.active).toBe(true);
    expect(startedDest).toBe(director.categoryInput('weather'));

    // 2. Live WeatherHudSnapshot on window drives precipitation ('snow'), wind, stormCellDistM & airDensity.
    winTarget.emit('arcward:weather', {
      precipKind: 'snow',
      precipRate: 0.72,
      windSpeedMps: 19,
      stormCellDistM: 12_000,
      airDensity: 0.92,
      severity: 'watch',
    });
    const afterSnow = paramUpdates[paramUpdates.length - 1];
    expect(afterSnow?.precipitation).toBe('snow');
    expect(afterSnow?.intensity).toBeCloseTo(0.72, 2);
    expect(afterSnow?.windSpeedMps).toBeCloseTo(19, 1);
    expect(afterSnow?.airDensity).toBeCloseTo(0.92, 2);
    expect(ctrl.getStatus().storm.precipitation).toBe('snow');

    // Explicit precipKind: 'none' enforces calm silence (intensity = 0).
    expect(
      extractStormWeatherSample({ precipKind: 'none', precipRate: 0, windSpeedMps: 4 }, 1)
        .intensity,
    ).toBe(0);

    // 3. Live WeatherCoupledDetail on doc extracts dust storm wind vector & triggers distance-delayed thunder on cooldown.
    docTarget.emit('arcward:weather-coupled', {
      stormIntensity: 0.9,
      stormAzRad: Math.PI * 0.5,
      sample: {
        precipKind: 'dust',
        precipRate: 0.84,
        windS_mps: 24,
        windU_mps: 10,
        stormCellDistM: 3_430,
        airDensity: 1,
        stormAzRad: Math.PI * 0.5,
      },
    });
    const afterCoupled = paramUpdates[paramUpdates.length - 1];
    expect(afterCoupled?.precipitation).toBe('dust');
    expect(afterCoupled?.intensity).toBeCloseTo(0.84, 2);
    expect(afterCoupled?.windSpeedMps).toBeCloseTo(26, 1);
    expect(thunderTriggers.length).toBe(1);
    expect(thunderTriggers[0]?.distanceM).toBe(3_430);
    expect(thunderTriggers[0]?.azimuthRad).toBeCloseTo(Math.PI * 0.5, 2);

    // Cooldown suppresses immediate duplicate auto-thunder.
    now += 2_000;
    docTarget.emit('arcward:weather-coupled', {
      stormIntensity: 0.9,
      sample: {
        precipKind: 'dust',
        precipRate: 0.86,
        windS_mps: 24,
        windU_mps: 10,
        stormCellDistM: 3_200,
        airDensity: 1,
      },
    });
    expect(thunderTriggers.length).toBe(1);

    // After cooldown expires, next coupled storm pulse fires rolling thunder again.
    now += AUDIO_DIRECTOR_THUNDER_COOLDOWN_MS;
    docTarget.emit('arcward:weather-coupled', {
      stormIntensity: 0.9,
      sample: {
        precipKind: 'dust',
        precipRate: 0.86,
        windS_mps: 24,
        windU_mps: 10,
        stormCellDistM: 3_200,
        airDensity: 1,
      },
    });
    expect(thunderTriggers.length).toBe(2);

    // 4. Lightning flash event on window triggers immediate thunder with exact pan->azimuth mapping (and dedupes bubbling).
    const flashEv = {
      type: 'arcward:weather-flash',
      detail: { distanceM: 1_029, pan: 0.5, intensity: 0.9 },
    } as unknown as Event;
    winTarget.dispatchEvent(flashEv);
    docTarget.dispatchEvent(flashEv);
    expect(thunderTriggers.length).toBe(3);
    expect(thunderTriggers[2]?.distanceM).toBe(1_029);
    expect(Math.sin(thunderTriggers[2]?.azimuthRad ?? 0)).toBeCloseTo(0.5, 3);

    // 5. Cave shelter muffles storm audio cleanly.
    docTarget.emit('arcward:underground-cave-acoustics', { enclosure: 0.8 });
    expect(paramUpdates[paramUpdates.length - 1]?.shelter).toBeCloseTo(0.8, 2);

    // 6. a11y-settings sync (monoAudio, effectsGain, reducedMotion) + mute.
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      effectsGain: 0.5,
      reducedMotion: true,
    });
    const afterA11y = paramUpdates[paramUpdates.length - 1];
    expect(afterA11y?.mono).toBe(true);
    expect(afterA11y?.reducedMotion).toBe(true);
    expect(afterA11y?.gain).toBeCloseTo(AUDIO_DIRECTOR_STORM_BASE_GAIN * 0.5, 2);

    ctrl.setMuted(true);
    expect(paramUpdates[paramUpdates.length - 1]?.gain).toBe(0);
    // Flash while muted does not trigger thunder.
    winTarget.emit('arcward:weather-flash', { distanceM: 500, pan: 0, intensity: 1 });
    expect(thunderTriggers.length).toBe(3);
    ctrl.setMuted(false);

    // 7. Ring swap into airless ring resets storm handle & enforces strict vacuum silence (airDensity = 0, intensity = 0).
    harness.swapRing(airlessSpec);
    expect(resetCalls).toBe(1);
    expect(paramUpdates[paramUpdates.length - 1]?.airDensity).toBe(0);
    expect(paramUpdates[paramUpdates.length - 1]?.intensity).toBe(0);
    winTarget.emit('arcward:weather', {
      precipKind: 'rain',
      precipRate: 1,
      windSpeedMps: 30,
      stormCellDistM: 1_000,
      airDensity: 1,
    });
    expect(ctrl.getStatus().storm.airDensity).toBe(0);
    expect(ctrl.getStatus().storm.intensity).toBe(0);
    winTarget.emit('arcward:weather-flash', { distanceM: 500, pan: 0, intensity: 1 });
    expect(thunderTriggers.length).toBe(3);

    // 8. Clean idempotent stop() tears down handle, detaches BOTH window and doc weather listeners, and never closes ctx.
    ctrl.stop();
    ctrl.stop();
    expect(stopCalls).toBe(1);
    expect(closeCount()).toBe(0);
    expect(ctrl.storm).toBeNull();
    expect(ctrl.getStatus().storm.active).toBe(false);
    expect(winTarget.listeners.get('arcward:weather')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:weather-coupled')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('arcward:weather-flash')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:weather')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:weather-coupled')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:weather-flash')?.size ?? 0).toBe(0);

    // 9. Graceful fallback when AudioWorklet `ready` rejects.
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
      startStorm: () => ({
        ready: Promise.reject(new Error('AudioWorklet blocked')),
        params: emptyWeatherAudioParams(),
        setParams() {},
        triggerThunder: () => -1,
        reset() {},
        stats: async () => ({
          blocks: 0,
          activeThunder: 0,
          pendingThunder: 0,
          precipEnvelope: 0,
          peakAbs: 0,
        }),
        stop() {},
      }),
    });
    fallbackCtrl.unlock();
    await vi.waitFor(() => {
      expect(fallbackCtrl.storm).toBeNull();
      expect(fallbackCtrl.getStatus().storm.active).toBe(false);
    });
    fallbackCtrl.stop();
    director.dispose();
  });
});
