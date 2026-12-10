import { emptyViewState, SEQ_INDEX, VIEW_SNAPSHOT_BYTES, writeView } from '@arcward/core';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOUNDSCAPE_PROCESSOR, type SoundscapeOut } from './protocol.ts';

interface WorkletInstance {
  port: {
    onmessage: ((ev: MessageEvent) => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
  };
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

describe('SoundscapeProcessor snapshot sequence & motion guards (#998)', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).AudioWorkletProcessor;
    delete (globalThis as Record<string, unknown>).registerProcessor;
    delete (globalThis as Record<string, unknown>).sampleRate;
    vi.resetModules();
  });

  it('continues updating windLevel across wrapped negative signed int32 sequences and ignores non-finite motion', async () => {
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
    const Ctor = registry.get(SOUNDSCAPE_PROCESSOR);
    if (!Ctor) throw new Error('expected SoundscapeProcessor registration');

    const { buffer } = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
    const writer = new SnapshotWriter(buffer, { name: 'view' });
    writer.write(writeView, {
      ...emptyViewState(),
      h: 2000,
      prevH: 2000,
      s: 1,
      prevS: 0,
    });
    // Force wrapped negative even sequence (after 0x7ffffffe -> -0x80000000 -> -2).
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

    proc.port.onmessage?.({ data: { type: 'stats', id: 1 } } as MessageEvent);
    const statsA = proc.port.postMessage.mock.calls.at(-1)?.[0] as SoundscapeOut | undefined;
    expect(statsA?.type).toBe('stats');
    expect(statsA?.windLevel).toBeGreaterThan(0.08);

    // Non-finite view motion does not clobber valid latched motion.
    writer.write(writeView, {
      ...emptyViewState(),
      h: Number.NaN,
      prevH: Number.NaN,
      s: 0,
      prevS: 0,
    });
    Atomics.store(new Int32Array(buffer), SEQ_INDEX, -4);
    for (let i = 0; i < 8; i++) {
      expect(proc.process([], [[left, right]])).toBe(true);
    }
    proc.port.onmessage?.({ data: { type: 'stats', id: 2 } } as MessageEvent);
    const statsB = proc.port.postMessage.mock.calls.at(-1)?.[0] as SoundscapeOut | undefined;
    expect(statsB?.windLevel).toBeGreaterThan(0.08);
  });

  it('updates altitude and speed via motion messages when view is null without squaring airDensity (#1131)', async () => {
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
    const Ctor = registry.get(SOUNDSCAPE_PROCESSOR);
    if (!Ctor) throw new Error('expected SoundscapeProcessor registration');

    const proc = new Ctor({
      processorOptions: {
        view: null,
        paramsBuffer: null,
        fixedStrength: 0,
        initialHeightM: 20,
        initialSpeedMps: 0,
      },
    } as AudioWorkletNodeOptions);

    const left = new Float32Array(128);
    const right = new Float32Array(128);
    // Stream high-speed flight motion over message port.
    proc.port.onmessage?.({
      data: { type: 'motion', heightM: 600, speedMps: 300 },
    } as MessageEvent);
    for (let i = 0; i < 160; i++) {
      expect(proc.process([], [[left, right]])).toBe(true);
    }
    proc.port.onmessage?.({ data: { type: 'stats', id: 3 } } as MessageEvent);
    const statsFast = proc.port.postMessage.mock.calls.at(-1)?.[0] as SoundscapeOut | undefined;
    expect(statsFast?.craftLevel).toBeGreaterThan(0.05);

    // Non-finite motion message is ignored safely.
    proc.port.onmessage?.({
      data: { type: 'motion', heightM: Number.NaN, speedMps: Number.POSITIVE_INFINITY },
    } as MessageEvent);
    for (let i = 0; i < 8; i++) {
      expect(proc.process([], [[left, right]])).toBe(true);
    }
    proc.port.onmessage?.({ data: { type: 'stats', id: 4 } } as MessageEvent);
    const statsAfterBad = proc.port.postMessage.mock.calls.at(-1)?.[0] as SoundscapeOut | undefined;
    expect(statsAfterBad?.craftLevel).toBeGreaterThan(0.05);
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
    const Ctor = registry.get(SOUNDSCAPE_PROCESSOR);
    if (!Ctor) throw new Error('expected SoundscapeProcessor registration');

    const proc = new Ctor({
      processorOptions: {
        view: new ArrayBuffer(8),
        paramsBuffer: new ArrayBuffer(16),
      },
    } as AudioWorkletNodeOptions);

    const left = new Float32Array(128);
    const right = new Float32Array(128);
    expect(proc.process([], [[left, right]])).toBe(true);
    proc.port.onmessage?.({ data: { type: 'stats', id: 5 } } as MessageEvent);
    const stats = proc.port.postMessage.mock.calls.at(-1)?.[0] as SoundscapeOut | undefined;
    expect(stats?.sharedView).toBe(false);
    expect(stats?.sharedParams).toBe(false);

    // Mismatched stereo & surround channel lengths never throw RangeError, and stop zeros dirty buffers.
    const l128 = new Float32Array(128).fill(0.5);
    const r64 = new Float32Array(64).fill(0.5);
    const s32 = new Float32Array(32).fill(0.5);
    expect(proc.process([], [[l128, r64, s32]])).toBe(true);
    expect(l128[127]).toBe(0);

    const callCountBeforeBadStats = proc.port.postMessage.mock.calls.length;
    proc.port.onmessage?.({ data: { type: 'stats', id: Number.NaN } } as MessageEvent);
    expect(proc.port.postMessage.mock.calls.length).toBe(callCountBeforeBadStats);

    proc.port.onmessage?.({ data: { type: 'stop' } } as MessageEvent);
    l128.fill(0.75);
    r64.fill(-0.75);
    expect(proc.process([], [[l128, r64]])).toBe(false);
    expect(l128.every((v) => v === 0)).toBe(true);
    expect(r64.every((v) => v === 0)).toBe(true);
  });
});
