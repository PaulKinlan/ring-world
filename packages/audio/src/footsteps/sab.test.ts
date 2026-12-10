import { SEQ_INDEX } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FOOTSTEP_PROCESSOR, type FootstepOut } from './protocol.ts';
import {
  createFootstepBuffer,
  FOOTSTEP_SNAPSHOT_BYTES,
  footstepViews,
  readFootstepParams,
  readFootstepSeq,
  writeFootstepParams,
} from './shared.ts';
import { startFootstepAudio } from './start.ts';
import { emptyFootstepParams } from './types.ts';

interface WorkletInstance {
  port: {
    onmessage: ((ev: MessageEvent) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  };
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

describe('footsteps lock-free SAB seqlock transport', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).AudioWorkletProcessor;
    delete (globalThis as Record<string, unknown>).registerProcessor;
    delete (globalThis as Record<string, unknown>).sampleRate;
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('streams setParams over SAB with zero params postMessage calls and polls inside FootstepProcessor', async () => {
    expect(() => footstepViews(new ArrayBuffer(8))).toThrow(RangeError);
    expect(FOOTSTEP_SNAPSHOT_BYTES).toBe(64);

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
        gain: { value: 0.55, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
    } as unknown as BaseAudioContext;

    const handle = startFootstepAudio(ctx);
    await handle.ready;
    handle.setParams({ airDensity: 0.5, heightM: 1200, gain: 1.4, mono: true });
    expect(capturedOpts?.paramsBuffer).toBeInstanceOf(SharedArrayBuffer);
    expect(posted.filter((m) => (m as { type?: string }).type === 'params')).toHaveLength(0);

    const views = footstepViews(capturedOpts?.paramsBuffer as SharedArrayBuffer);
    const out = emptyFootstepParams();
    expect(readFootstepParams(views, out)).toBe(true);
    expect(out.airDensity).toBeCloseTo(0.5, 5);
    expect(out.heightM).toBeCloseTo(1200, 4);
    expect(out.gain).toBeCloseTo(1.4, 5);
    expect(out.mono).toBe(true);

    views.i32[SEQ_INDEX] = -2;
    writeFootstepParams(views, { ...out, gain: 0.8 });
    expect(readFootstepSeq(views)).toBe(2);
    handle.stop();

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
    const Ctor = registry.get(FOOTSTEP_PROCESSOR);
    if (!Ctor) throw new Error('expected FootstepProcessor');

    const { buffer, views: procViews } = createFootstepBuffer();
    const proc = new Ctor({
      processorOptions: { paramsBuffer: buffer },
    } as AudioWorkletNodeOptions);
    writeFootstepParams(procViews, { ...emptyFootstepParams(), gain: 1.2 });
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    for (let i = 0; i < 8; i++) expect(proc.process([], [[left, right]])).toBe(true);
    proc.port.onmessage?.({ data: { type: 'stats', id: 1 } } as MessageEvent);
    const stats = proc.port.postMessage.mock.calls.at(-1)?.[0] as FootstepOut | undefined;
    expect(stats?.sharedParams).toBe(true);
  });
});
