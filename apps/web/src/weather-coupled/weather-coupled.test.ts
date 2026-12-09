// Unit tests for ?flags=weather-coupled flag, render bridge, storm azimuth gradient, and boot runtime.
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import weatherCoupledFlag, { WEATHER_COUPLED_FLAG } from '../flags/weather-coupled.ts';
import { buildRing } from '../world.ts';
import {
  attachWeatherCoupled,
  estimateStormFrontAzimuthRad,
  resolveStormPreviewMode,
} from './boot.ts';
import {
  attachWeatherCoupledRenderBridge,
  createWeatherCoupledRenderSender,
  sanitizeWeatherCoupledSample,
  WEATHER_COUPLED_PORT_FLAG,
  type WeatherCoupledSample,
} from './render-bridge.ts';

describe('web weather-coupled flag & living storms runtime', () => {
  const baseSpec = buildRing('velvet-ridge', {}).spec;
  const rk = ringKey(baseSpec);

  it('registers ?flags=weather-coupled, composes worker flags, and respects no-weather-precip opt-out', () => {
    expect(weatherCoupledFlag.name).toBe(WEATHER_COUPLED_FLAG);

    const opts = {
      location: { pathname: '/', search: '?flags=weather-coupled&storm=squall', hash: '' },
      workerFlags: ['render-sky'],
    } as unknown as AppOptions;
    const undo = weatherCoupledFlag.configure?.(opts);
    expect(opts.workerFlags).toContain('weather-precip');
    expect(opts.workerFlags).toContain('weather-coupled');
    undo?.();

    const optedOut = {
      location: { pathname: '/', search: '?flags=weather-coupled,no-weather-precip', hash: '' },
      workerFlags: ['no-weather-precip'],
    } as unknown as AppOptions;
    const undoOut = weatherCoupledFlag.configure?.(optedOut);
    expect(optedOut.workerFlags).not.toContain('weather-precip');
    expect(optedOut.workerFlags).toContain('weather-coupled');
    undoOut?.();

    // Regression (#2541): resolveSkeletonDefaultFlags strips opt-outs before boot.workerFlags is
    // passed to configure(), so no-weather-precip / -weather-precip in location.search must still suppress weather-precip.
    for (const optOutToken of ['no-weather-precip', '-weather-precip']) {
      const strippedOptOut = {
        location: {
          pathname: '/',
          search: `?flags=weather-coupled,${optOutToken}`,
          hash: '',
        },
        workerFlags: [],
      } as unknown as AppOptions;
      const undoStripped = weatherCoupledFlag.configure?.(strippedOptOut);
      expect(strippedOptOut.workerFlags).not.toContain('weather-precip');
      expect(strippedOptOut.workerFlags).toContain('weather-coupled');
      undoStripped?.();
    }
  });

  it('parses ?storm= preview modes safely and computes finite storm-front azimuth from worldgen', () => {
    expect(resolveStormPreviewMode('')).toBe('live');
    expect(resolveStormPreviewMode('?storm=squall')).toBe('squall');
    expect(resolveStormPreviewMode('?storm=rain')).toBe('squall');
    expect(resolveStormPreviewMode('?storm=SNOW')).toBe('snow');
    expect(resolveStormPreviewMode('?storm=dust')).toBe('dust');
    expect(resolveStormPreviewMode('?storm=unknown')).toBe('live');

    const ctx = ringContext(baseSpec);
    const az = estimateStormFrontAzimuthRad(ctx, { ts0: 0, s: 1_200, u: 4_000, h: 20 }, 1_800);
    expect(Number.isFinite(az)).toBe(true);
    expect(az).toBeGreaterThanOrEqual(-Math.PI);
    expect(az).toBeLessThanOrEqual(Math.PI);
  });

  it('sanitizes untrusted coupled payloads and forwards them via the auto-discovered render bridge', async () => {
    expect(sanitizeWeatherCoupledSample(null)).toBeNull();
    expect(sanitizeWeatherCoupledSample({ precipKind: 'lava' })).toBeNull();
    const clean = sanitizeWeatherCoupledSample({
      precipKind: 'rain',
      precipRate: 1.5,
      windS_mps: 45,
      windU_mps: -12,
      cloudCover: 0.9,
      visibilityM: 1_200,
      stormCellDistM: 2_400,
      seasonPhase: 0.4,
      tempC: 11,
      airDensity: 1,
      stormAzRad: 1.25,
      coupledStrength: 1,
    });
    expect(clean?.precipRate).toBe(1);
    expect(clean?.stormAzRad).toBe(1.25);
    expect(clean?.coupledStrength).toBe(1);

    const listeners: Array<(ev: MessageEvent) => void> = [];
    const scope = {
      addEventListener: (_type: string, fn: (ev: MessageEvent) => void) => {
        listeners.push(fn);
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;
    const hooks = attachWeatherCoupledRenderBridge(scope);
    const seenSamples: Array<WeatherCoupledSample | null> = [];
    const seenEnabled: boolean[] = [];
    const fakePass: RenderPass & {
      setWeatherSample(s: WeatherCoupledSample | null): void;
      setCoupledStorms(enabled: boolean): void;
    } = {
      name: 'weather',
      order: 330,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setWeatherSample(s) {
        seenSamples.push(s);
      },
      setCoupledStorms(enabled) {
        seenEnabled.push(enabled);
      },
    };

    hooks.onRing?.(baseSpec);
    hooks.onPasses?.([fakePass], baseSpec);

    const ch = new MessageChannel();
    for (const fn of listeners) {
      fn({ data: { [WEATHER_COUPLED_PORT_FLAG]: true, port: ch.port2 } } as MessageEvent);
    }
    const sender = createWeatherCoupledRenderSender(ch.port1);
    sender.send(rk, clean as WeatherCoupledSample);
    await new Promise((r) => setTimeout(r, 15));

    expect(seenEnabled.at(-1)).toBe(true);
    expect(seenSamples.at(-1)?.stormAzRad).toBeCloseTo(1.25, 5);

    // Switching ring clears stale sample cleanly.
    const otherSpec: RingSpec = buildRing('amber-hollow', {}).spec;
    hooks.onRing?.(otherSpec);
    expect(seenSamples.at(-1)).toBeNull();
    sender.close();
  });

  it('streams live and preview coupled storm samples and cleans up timers/sender on stop()', () => {
    const sent: Array<{ rk: string; sample: WeatherCoupledSample }> = [];
    const enabledCalls: boolean[] = [];
    const cleared: Array<string | undefined> = [];
    let closed = false;
    const mockSender = {
      send(ringK: string, sample: WeatherCoupledSample) {
        sent.push({ rk: ringK, sample });
      },
      setEnabled(enabled: boolean) {
        enabledCalls.push(enabled);
      },
      clear(ringK?: string) {
        cleared.push(ringK);
      },
      close() {
        closed = true;
      },
    };

    const app = {
      spec: baseSpec,
      readCurrentView: () => ({
        pos: { ts0: 0, s: 500, u: 0, h: 25 },
        look: [0.4, 0.1] as const,
        timeS: 900,
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachWeatherCoupled(app, {
      sender: mockSender,
      search: '?flags=weather-coupled&storm=squall',
      pollMs: 10_000,
      document: undefined,
      reducedMotion: false,
    });
    expect(ctrl.previewMode).toBe('squall');
    expect(enabledCalls).toEqual([true]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.sample.precipKind).toBe('rain');
    expect(sent[0]?.sample.stormAzRad).toBeCloseTo(0.4, 5);
    expect(sent[0]?.sample.coupledStrength).toBe(1);

    ctrl.setPreviewMode('snow');
    expect(sent).toHaveLength(2);
    expect(sent[1]?.sample.precipKind).toBe('snow');

    ctrl.stop();
    expect(closed).toBe(true);
    expect(enabledCalls.at(-1)).toBe(false);
    expect(cleared).toContain(rk);

    // Post-stop preview changes are ignored.
    ctrl.setPreviewMode('dust');
    expect(sent).toHaveLength(2);
  });
});
