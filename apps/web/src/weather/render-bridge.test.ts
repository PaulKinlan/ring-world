import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  attachWeatherRenderBridge,
  createWeatherRenderSender,
  isWeatherPortMessage,
  sanitizeWeatherSample,
  WEATHER_PORT_FLAG,
  type WeatherRenderSample,
} from './render-bridge.ts';

function makeSample(overrides: Partial<WeatherRenderSample> = {}): WeatherRenderSample {
  return {
    precipKind: 'rain',
    precipRate: 0.72,
    windS_mps: 11.5,
    windU_mps: -4.2,
    cloudCover: 0.85,
    visibilityM: 3200,
    stormCellDistM: 1800,
    seasonPhase: 0.35,
    tempC: 14.2,
    airDensity: 0.98,
    ...overrides,
  };
}

function makeFakePass(): RenderPass & {
  samples: Array<WeatherRenderSample | null>;
  setWeatherSample(sample: WeatherRenderSample | null): void;
} {
  const samples: Array<WeatherRenderSample | null> = [];
  return {
    name: 'weather',
    order: 330,
    samples,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setWeatherSample(sample: WeatherRenderSample | null) {
      samples.push(sample);
    },
  };
}

async function flushPort(): Promise<void> {
  await new Promise((r) => setTimeout(r, 15));
}

describe('apps/web/weather/render-bridge', () => {
  it('validates port handoff messages and sanitizes/clamps weather samples strictly', () => {
    const ch = new MessageChannel();
    expect(isWeatherPortMessage({ [WEATHER_PORT_FLAG]: true, port: ch.port2 })).toBe(true);
    expect(isWeatherPortMessage({ [WEATHER_PORT_FLAG]: true, port: null })).toBe(false);
    expect(isWeatherPortMessage([ch.port2])).toBe(false);
    expect(isWeatherPortMessage(null)).toBe(false);
    const protoMsg = Object.assign(Object.create({ [WEATHER_PORT_FLAG]: true }), {
      port: ch.port2,
    });
    expect(isWeatherPortMessage(protoMsg)).toBe(false);
    ch.port1.close();
    ch.port2.close();

    expect(sanitizeWeatherSample(null)).toBeNull();
    expect(sanitizeWeatherSample([])).toBeNull();
    expect(sanitizeWeatherSample({ precipKind: 'toString' })).toBeNull();
    expect(sanitizeWeatherSample({ precipKind: 'hail' })).toBeNull();

    const clamped = sanitizeWeatherSample({
      precipKind: 'snow',
      precipRate: 2.5,
      windS_mps: -999,
      windU_mps: Number.NaN,
      cloudCover: -1,
      visibilityM: Number.POSITIVE_INFINITY,
      stormCellDistM: -50,
      seasonPhase: 4,
      tempC: -500,
      airDensity: 99,
    });
    expect(clamped).toEqual({
      precipKind: 'snow',
      precipRate: 1,
      windS_mps: -300,
      windU_mps: 0,
      cloudCover: 0,
      visibilityM: Number.POSITIVE_INFINITY,
      stormCellDistM: Number.POSITIVE_INFINITY,
      seasonPhase: 1,
      tempC: -273.15,
      airDensity: 20,
    });
  });

  it('relays weather samples over MessagePort, replays on device recovery, and clears on ring switch & stop', async () => {
    const scope = new EventTarget();
    const baseInit = vi.fn();
    const baseRing = vi.fn();
    const basePasses = vi.fn();

    const hooks = attachWeatherRenderBridge(scope as unknown as WorkerScope, {
      onInit: baseInit,
      onRing: baseRing,
      onPasses: basePasses,
    });

    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('cobalt-arch', { ringClass: 'ringlet' }).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const ch = new MessageChannel();
    const sender = createWeatherRenderSender(ch.port1);
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [WEATHER_PORT_FLAG]: true, port: ch.port2 },
      }),
    );

    // Pre-pass sample buffered and replayed on onPasses.
    const sampleA = makeSample();
    sender.send(keyA, sampleA);
    await flushPort();

    const pass1 = makeFakePass();
    hooks.onRing?.(specA);
    hooks.onPasses?.([pass1], specA);
    expect(baseRing).toHaveBeenCalledWith(specA);
    expect(basePasses).toHaveBeenCalledWith([pass1], specA);
    expect(pass1.samples.at(-1)).toEqual(sampleA);

    // Live update arrives on port -> delivered immediately.
    const sampleA2 = makeSample({ precipKind: 'dust', precipRate: 0.4 });
    sender.send(keyA, sampleA2);
    await flushPort();
    expect(pass1.samples.at(-1)).toEqual(sampleA2);

    // Device recovery mounts fresh WeatherPass -> replays latest sample immediately.
    const passRecovered = makeFakePass();
    hooks.onPasses?.([passRecovered], specA);
    expect(passRecovered.samples).toEqual([sampleA2]);

    // Ring switch clears pass immediately to null and ignores stale ringA samples.
    hooks.onRing?.(specB);
    expect(passRecovered.samples.at(-1)).toBeNull();

    sender.send(keyA, makeSample({ precipKind: 'snow' }));
    await flushPort();
    expect(passRecovered.samples.at(-1)).toBeNull();

    // New ringB sample delivers cleanly, then clear() resets back to null.
    const sampleB = makeSample({ precipKind: 'snow', tempC: -4 });
    sender.send(keyB, sampleB);
    await flushPort();
    expect(passRecovered.samples.at(-1)).toEqual(sampleB);

    sender.clear(keyB);
    await flushPort();
    expect(passRecovered.samples.at(-1)).toBeNull();

    sender.close();
    ch.port2.close();
  });

  it('dedupes duplicate bindPort, isolates non-array passes & malformed payloads, and continues baseHooks', async () => {
    const scope = new EventTarget();
    const baseRing = vi.fn();
    const basePasses = vi.fn();
    const hooks = attachWeatherRenderBridge(scope as unknown as WorkerScope, {
      onRing: baseRing,
      onPasses: basePasses,
    });

    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const ch = new MessageChannel();
    const sender = createWeatherRenderSender(ch.port1);

    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [WEATHER_PORT_FLAG]: true, port: ch.port2 },
      }),
    );
    // Duplicate post of same port must not double-subscribe.
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [WEATHER_PORT_FLAG]: true, port: ch.port2 },
      }),
    );

    const pass = makeFakePass();
    hooks.onRing?.(spec);
    hooks.onPasses?.([pass], spec);
    pass.samples.length = 0;

    sender.send(key, makeSample());
    await flushPort();
    expect(pass.samples).toHaveLength(1);

    // Malformed payloads arriving directly on the port are ignored.
    ch.port1.postMessage(['bad']);
    ch.port1.postMessage({
      type: 'setWeatherSample',
      ringKey: key,
      sample: { precipKind: 'evil' },
    });
    await flushPort();
    expect(pass.samples).toHaveLength(1);

    // Non-array passes & malformed RingSpec must not throw.
    const badSpec = null as unknown as typeof spec;
    const badPasses = null as unknown as readonly RenderPass[];
    expect(() => hooks.onRing?.(badSpec)).not.toThrow();
    expect(() => hooks.onPasses?.(badPasses, badSpec)).not.toThrow();
    expect(baseRing).toHaveBeenCalledWith(badSpec);
    expect(basePasses).toHaveBeenCalledWith(badPasses, badSpec);

    sender.close();
    ch.port2.close();
  });
});
