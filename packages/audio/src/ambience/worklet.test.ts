import { emptyViewState, SEQ_INDEX, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AMBIENCE_PROCESSOR, type AmbienceOut } from './protocol.ts';

interface WorkletInstance {
  port: {
    onmessage: ((ev: MessageEvent) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  };
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

describe('AmbienceProcessor snapshot sequence wraparound (#930)', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).AudioWorkletProcessor;
    delete (globalThis as Record<string, unknown>).registerProcessor;
    delete (globalThis as Record<string, unknown>).sampleRate;
    vi.resetModules();
  });

  it('continues applying live view updates across wrapped negative signed int32 sequences', async () => {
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
    const Ctor = registry.get(AMBIENCE_PROCESSOR);
    if (!Ctor) throw new Error('expected AmbienceProcessor registration');

    const { buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
    const writer = new SnapshotWriter(buffer, { name: 'view' });
    writer.write(writeView, {
      ...emptyViewState(),
      h: 2000,
      prevH: 2000,
      s: 1,
      prevS: 0,
    });
    // Force wrapped negative even sequence (as after 0x7ffffffe -> -0x80000000 -> -2).
    Atomics.store(new Int32Array(buffer), SEQ_INDEX, -2);

    const proc = new Ctor({
      processorOptions: {
        view: buffer,
        paramsBuffer: null,
        fixedStrength: 0,
      },
    } as AudioWorkletNodeOptions);

    const left = new Float32Array(128);
    const right = new Float32Array(128);
    for (let i = 0; i < 40; i++) {
      expect(proc.process([], [[left, right]])).toBe(true);
    }

    proc.port.onmessage?.({ data: { type: 'stats', id: 7 } } as MessageEvent);
    const statsCall = proc.port.postMessage.mock.calls.at(-1)?.[0] as AmbienceOut | undefined;
    expect(statsCall?.type).toBe('stats');
    // fixedStrength=0 keeps windBodyGain=0.04; live motion (h=2000, speed=60 m/s) raises it > 0.08.
    expect(statsCall?.windLevel).toBeGreaterThan(0.08);
  });

  it('falls back cleanly when processorOptions carries undersized/malformed view or paramsBuffer', async () => {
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
    const Ctor = registry.get(AMBIENCE_PROCESSOR);
    if (!Ctor) throw new Error('expected AmbienceProcessor registration');

    const proc = new Ctor({
      processorOptions: {
        view: new ArrayBuffer(8),
        paramsBuffer: new ArrayBuffer(12),
      },
    } as AudioWorkletNodeOptions);

    const left = new Float32Array(128);
    const right = new Float32Array(128);
    expect(proc.process([], [[left, right]])).toBe(true);
    proc.port.onmessage?.({ data: { type: 'stats', id: 8 } } as MessageEvent);
    const stats = proc.port.postMessage.mock.calls.at(-1)?.[0] as AmbienceOut | undefined;
    expect(stats?.sharedView).toBe(false);
    expect(stats?.sharedParams).toBe(false);
  });
});
