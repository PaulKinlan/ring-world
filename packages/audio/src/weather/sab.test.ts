import { SEQ_INDEX } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WEATHER_PROCESSOR, type WeatherOut } from './protocol.ts';
import {
  createWeatherBuffer,
  readWeatherParams,
  readWeatherSeq,
  WEATHER_SNAPSHOT_BYTES,
  weatherViews,
  writeWeatherParams,
} from './shared.ts';
import { startWeatherAudio } from './start.ts';
import { emptyWeatherParams } from './types.ts';

interface WorkletInstance {
  port: {
    onmessage: ((ev: MessageEvent) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  };
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

describe('weather lock-free SAB seqlock transport', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).AudioWorkletProcessor;
    delete (globalThis as Record<string, unknown>).registerProcessor;
    delete (globalThis as Record<string, unknown>).sampleRate;
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('streams setParams over SAB with zero params postMessage calls and handles int32 wraparound', async () => {
    expect(() => weatherViews(new ArrayBuffer(8))).toThrow(RangeError);
    expect(WEATHER_SNAPSHOT_BYTES).toBe(64);

    let capturedOpts: { paramsBuffer?: SharedArrayBuffer | null } | undefined;
    const posted: unknown[] = [];
    class FakeNode {
      port = {
        onmessage: null,
        postMessage: vi.fn((m: unknown) => posted.push(m)),
        close: vi.fn(),
      };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor(
        _ctx: unknown,
        _name: string,
        opts?: { processorOptions?: { paramsBuffer?: SharedArrayBuffer | null } },
      ) {
        capturedOpts = opts?.processorOptions;
      }
    }
    vi.stubGlobal('AudioWorkletNode', FakeNode);
    const ctx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      audioWorklet: { addModule: vi.fn(async () => {}) },
      createGain: () => ({
        gain: { value: 0.6, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
    } as unknown as BaseAudioContext;

    const handle = startWeatherAudio(ctx);
    await handle.ready;
    handle.setParams({ rainIntensity: 0.85, shelter: 0.25, mono: true });
    expect(capturedOpts?.paramsBuffer).toBeInstanceOf(SharedArrayBuffer);
    expect(posted.filter((m) => (m as { type?: string }).type === 'params')).toHaveLength(0);

    const views = weatherViews(capturedOpts?.paramsBuffer as SharedArrayBuffer);
    const out = emptyWeatherParams();
    expect(readWeatherParams(views, out)).toBe(true);
    expect(out.rainIntensity).toBeCloseTo(0.85, 5);
    expect(out.shelter).toBeCloseTo(0.25, 5);
    expect(out.mono).toBe(true);

    // Signed int32 wraparound (-2 -> -1 -> +2) never exposes virgin seq === 0.
    views.i32[SEQ_INDEX] = -2;
    writeWeatherParams(views, { ...out, rainIntensity: 0.4 });
    expect(readWeatherSeq(views)).toBe(2);
    handle.stop();

    // Verify WeatherProcessor polls SAB and reports sharedParams=true.
    type WorkletCtor = new (options: AudioWorkletNodeOptions) => WorkletInstance;
    const registry = new Map<string, WorkletCtor>();
    class BaseProcessor {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
      };
    }
    (globalThis as Record<string, unknown>).AudioWorkletProcessor = BaseProcessor;
    (globalThis as Record<string, unknown>).sampleRate = 48_000;
    (globalThis as Record<string, unknown>).registerProcessor = (
      name: string,
      ctor: WorkletCtor,
    ) => {
      registry.set(name, ctor);
    };
    vi.resetModules();
    await import('./worklet.ts');
    const Ctor = registry.get(WEATHER_PROCESSOR);
    if (!Ctor) throw new Error('expected WeatherProcessor');

    const { buffer, views: procViews } = createWeatherBuffer();
    const proc = new Ctor({
      processorOptions: { paramsBuffer: buffer },
    } as AudioWorkletNodeOptions);
    writeWeatherParams(procViews, { ...emptyWeatherParams(), rainIntensity: 0.9 });
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    for (let i = 0; i < 8; i++) expect(proc.process([], [[left, right]])).toBe(true);
    proc.port.onmessage?.({ data: { type: 'stats', id: 1 } } as MessageEvent);
    const stats = proc.port.postMessage.mock.calls.at(-1)?.[0] as WeatherOut | undefined;
    expect(stats?.type === 'stats' && stats.sharedParams).toBe(true);
  });
});
