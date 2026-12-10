import { SEQ_INDEX } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFaunaAudioController } from './player.ts';
import { FAUNA_PROCESSOR, type FaunaWorkletOut } from './protocol.ts';
import {
  createFaunaBuffer,
  FAUNA_SNAPSHOT_BYTES,
  faunaViews,
  readFaunaParams,
  readFaunaSeq,
  writeFaunaParams,
} from './shared.ts';
import { emptyFaunaAudioParams } from './types.ts';

interface WorkletInstance {
  port: {
    onmessage: ((ev: MessageEvent) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  };
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

describe('fauna lock-free SAB seqlock transport', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).AudioWorkletProcessor;
    delete (globalThis as Record<string, unknown>).registerProcessor;
    delete (globalThis as Record<string, unknown>).sampleRate;
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('roundtrips all 17 FaunaAudioParams across signed int32 wraparound and guards truncated views', () => {
    expect(() => faunaViews(new ArrayBuffer(8))).toThrow(RangeError);
    expect(FAUNA_SNAPSHOT_BYTES).toBe(128);

    const { views } = createFaunaBuffer();
    const out = emptyFaunaAudioParams();
    expect(readFaunaParams(views, out)).toBe(false);

    // Force signed int32 wraparound boundary (-2 -> -1 -> +2, skipping 0).
    views.i32[SEQ_INDEX] = -2;
    writeFaunaParams(views, {
      ...emptyFaunaAudioParams(),
      faunaDensity: 0.75,
      birdActivity: 0.9,
      gliderPan: -0.5,
      heightM: 420,
      faunaGain: 1.5,
      mono: true,
    });
    expect(readFaunaSeq(views)).toBe(2);
    expect(readFaunaParams(views, out)).toBe(true);
    expect(out.faunaDensity).toBeCloseTo(0.75, 5);
    expect(out.birdActivity).toBeCloseTo(0.9, 5);
    expect(out.gliderPan).toBeCloseTo(-0.5, 5);
    expect(out.heightM).toBeCloseTo(420, 4);
    expect(out.faunaGain).toBeCloseTo(1.5, 5);
    expect(out.mono).toBe(true);

    const shortViews = {
      buffer: new ArrayBuffer(0),
      i32: new Int32Array(0),
      f32: new Float32Array(0),
    };
    expect(readFaunaSeq(shortViews)).toBe(0);
    expect(() => writeFaunaParams(shortViews, out)).not.toThrow();
    expect(readFaunaParams(shortViews, out)).toBe(false);
  });

  it('streams updates via SAB with zero params postMessage calls and polls cleanly inside FaunaProcessor', async () => {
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
        gain: { value: 0.65, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
    } as unknown as AudioContext;

    const ctrl = createFaunaAudioController(ctx);
    ctrl.unlock();
    ctrl.update({ birdActivity: 0.85, ecologyHealth: 0.9, airDensity: 1 }, 1_000);
    await ctrl.ready;
    ctrl.update({ birdActivity: 0.4, mono: true }, 2_000);

    expect(capturedOpts?.paramsBuffer).toBeInstanceOf(SharedArrayBuffer);
    expect(posted.filter((m) => (m as { type?: string }).type === 'params')).toHaveLength(0);

    const parsed = emptyFaunaAudioParams();
    expect(
      readFaunaParams(faunaViews(capturedOpts?.paramsBuffer as SharedArrayBuffer), parsed),
    ).toBe(true);
    expect(parsed.birdActivity).toBeCloseTo(0.4, 5);
    expect(parsed.mono).toBe(true);
    ctrl.dispose();

    // Verify FaunaProcessor reads SAB updates with sharedParams=true.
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
    const Ctor = registry.get(FAUNA_PROCESSOR);
    if (!Ctor) throw new Error('expected FaunaProcessor');

    const { buffer, views } = createFaunaBuffer();
    const proc = new Ctor({
      processorOptions: { paramsBuffer: buffer },
    } as AudioWorkletNodeOptions);
    writeFaunaParams(views, { ...emptyFaunaAudioParams(), birdActivity: 0.9, airDensity: 1 });
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    for (let i = 0; i < 8; i++) expect(proc.process([], [[left, right]])).toBe(true);
    proc.port.onmessage?.({ data: { type: 'stats', id: 1 } } as MessageEvent);
    const stats = proc.port.postMessage.mock.calls.at(-1)?.[0] as FaunaWorkletOut | undefined;
    expect(stats?.sharedParams).toBe(true);
  });
});
