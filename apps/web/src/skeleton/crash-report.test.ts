import type { RingSpec } from '@arcward/core';
import { resetCrashReport } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { recordAppRenderReady } from '../perf-profiler/device.ts';
import { attachSkeletonCrashReportTags, crashReportHabitatForSpec } from './crash-report.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  resetCrashReport();
});

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    gen: '1',
    name: 'amber-reach',
    seed: 1n,
    ringClass: 'great',
    radiusM: 1,
    widthM: 1,
    circumferenceM: 1,
    gravityG: 1,
    spinMps: 1,
    rotationS: 1,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 1, 1],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.4, dayLengthS: 86_400, phase: 0 } },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.5, 0.7, 1], haze: 0.1 },
    condition: 'pristine',
    rimWallHeightM: 1000,
    ...overrides,
  };
}

describe('skeleton crash-report diagnostic tags (#4796)', () => {
  it('classifies bounded habitat tags across open-ring, cylinder, cylinder-banded, and topopolis', () => {
    expect(crashReportHabitatForSpec(undefined)).toBe('unknown');
    expect(crashReportHabitatForSpec(makeSpec())).toBe('open-ring');
    expect(crashReportHabitatForSpec(makeSpec({ ends: 'caps', bands: 1 }))).toBe('cylinder');
    expect(crashReportHabitatForSpec(makeSpec({ ends: 'caps', bands: 6 }))).toBe('cylinder-banded');
    expect(crashReportHabitatForSpec(makeSpec({ generator: 'topopolis-v1' }))).toBe('topopolis');
  });

  it('publishes initial world/GPU tags and updates them on quality, ring, view, and render.ready events', async () => {
    const tags = new Map<string, string>();
    vi.stubGlobal('crashReport', {
      initialize: () => Promise.resolve(),
      set(k: string, v: string) {
        tags.set(k, v);
      },
    });

    const qualityListeners: Array<() => void> = [];
    const ringListeners: Array<(u: AppRingUpdate) => void> = [];
    const viewListeners: Array<(m: { mode: 'walk' | 'fly' }) => void> = [];
    const renderReadyListeners: Array<
      (m: { adapter: { vendor: string; architecture: string } }) => void
    > = [];

    const app = {
      hub: { telemetry: true },
      spec: makeSpec({ ringClass: 'small', ends: 'caps', bands: 6 }),
      quality: 'high',
      qualityPreset: 'high',
      readCurrentView: () => ({ mode: 'walk' }),
      onQualityChange: (fn: () => void) => {
        qualityListeners.push(fn);
        return () => {
          const i = qualityListeners.indexOf(fn);
          if (i >= 0) qualityListeners.splice(i, 1);
        };
      },
      onRingChange: (fn: (u: AppRingUpdate) => void) => {
        ringListeners.push(fn);
        return () => {
          const i = ringListeners.indexOf(fn);
          if (i >= 0) ringListeners.splice(i, 1);
        };
      },
      sim: {
        on: (_type: string, fn: (m: { mode: 'walk' | 'fly' }) => void) => {
          viewListeners.push(fn);
          return () => {
            const i = viewListeners.indexOf(fn);
            if (i >= 0) viewListeners.splice(i, 1);
          };
        },
      },
      render: {
        on: (
          _type: string,
          fn: (m: { adapter: { vendor: string; architecture: string } }) => void,
        ) => {
          renderReadyListeners.push(fn);
          return () => {
            const i = renderReadyListeners.indexOf(fn);
            if (i >= 0) renderReadyListeners.splice(i, 1);
          };
        },
      },
    } as unknown as App & { qualityPreset: string };

    // Pre-recorded adapter state (e.g. render.ready fired before app.started resolved)
    recordAppRenderReady(app, {
      vendor: 'apple',
      architecture: 'metal-3',
      description: 'Apple M3',
    });

    const stop = attachSkeletonCrashReportTags(app, 18);
    await Promise.resolve();

    expect(Object.fromEntries(tags)).toEqual({
      ringClass: 'small',
      habitat: 'cylinder-banded',
      qualityTier: 'high',
      mode: 'walk',
      activeFlagCount: '18',
      gpuVendor: 'apple',
      gpuArch: 'metal-3',
    });

    // Live quality tier switch
    app.qualityPreset = 'medium';
    for (const fn of qualityListeners) fn();
    expect(tags.get('qualityTier')).toBe('medium');

    // Live locomotion mode switch
    for (const fn of viewListeners) fn({ mode: 'fly' });
    expect(tags.get('mode')).toBe('fly');

    // Live ring-class / habitat hot-swap
    for (const fn of ringListeners) {
      fn({
        spec: makeSpec({ ringClass: 'orbital', generator: 'topopolis-v1' }),
        mode: 'walk',
      } as unknown as AppRingUpdate);
    }
    expect(tags.get('ringClass')).toBe('orbital');
    expect(tags.get('habitat')).toBe('topopolis');
    expect(tags.get('mode')).toBe('walk');

    // Late render.ready adapter update
    for (const fn of renderReadyListeners) {
      fn({ adapter: { vendor: 'nvidia', architecture: 'ada' } });
    }
    expect(tags.get('gpuVendor')).toBe('nvidia');
    expect(tags.get('gpuArch')).toBe('ada');

    // Teardown detaches all listeners cleanly
    stop();
    expect(qualityListeners).toHaveLength(0);
    expect(ringListeners).toHaveLength(0);
    expect(viewListeners).toHaveLength(0);
    expect(renderReadyListeners).toHaveLength(0);
  });

  it('suppresses crashReport tagging when app.hub.telemetry is false', async () => {
    const initSpy = vi.fn();
    const setSpy = vi.fn();
    vi.stubGlobal('crashReport', { initialize: initSpy, set: setSpy });

    const app = {
      hub: { telemetry: false },
      spec: makeSpec(),
      quality: 'high',
      onQualityChange: () => () => {},
    } as unknown as App;

    const stop = attachSkeletonCrashReportTags(app, 5);
    await Promise.resolve();
    expect(initSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
    stop();
  });
});
