// Deterministic TDD unit, SAB seqlock concurrency, lifecycle teardown, and CPU budget tests
// for procedural wind chimes (`docs/tasks/physical-artifacts.md`, #194).
import { Worker } from 'node:worker_threads';
import { SEQ_INDEX } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHIME_MATERIALS,
  CHIME_SCALES,
  CHIME_SNAPSHOT_BYTES,
  ChimeVoice,
  chimeViews,
  computeChimeTargets,
  createChimeBuffer,
  emptyChimeParams,
  emptyChimeTargets,
  readChimeParams,
  sanitizeChimeParams,
  scaleFrequenciesHz,
  startChimeAudio,
  writeChimeParams,
} from '../index.ts';
import { type ChimeParams, fillScaleFrequenciesHz, mergeChimeParams } from './params.ts';

describe('audio/chimes — params, closed scales, and harmonic bounds (#194)', () => {
  it('generates deterministic 5-tube frequencies inside [330, 1480] Hz across all scales and seeds', () => {
    for (const scale of CHIME_SCALES) {
      const a = scaleFrequenciesHz(scale, 42);
      const b = scaleFrequenciesHz(scale, 42);
      expect(a).toEqual(b);
      expect(a).toHaveLength(5);
      for (const hz of a) {
        expect(Number.isFinite(hz)).toBe(true);
        expect(hz).toBeGreaterThanOrEqual(330);
        expect(hz).toBeLessThanOrEqual(1480);
      }
      for (let i = 1; i < a.length; i++) {
        expect(a[i] ?? 0).toBeGreaterThan(a[i - 1] ?? 0);
      }
    }
    expect(scaleFrequenciesHz('pentatonic', 1)).not.toEqual(scaleFrequenciesHz('dorian', 1));
    expect(scaleFrequenciesHz('lydian', 7)).not.toEqual(scaleFrequenciesHz('harmonic', 7));
  });

  it('sanitizes non-finite inputs cleanly and differentiates all 4 material timbres', () => {
    const out = sanitizeChimeParams(
      {
        scaleId: Number.NaN,
        materialId: 99,
        gain: Number.POSITIVE_INFINITY,
        pan: -5,
        windStrength: -1,
        gustStrength: Number.NaN,
        seed: 0,
        mono: true,
      },
      emptyChimeParams(),
    );
    expect(out.scaleId).toBe(0);
    expect(out.materialId).toBe(CHIME_MATERIALS.length - 1);
    expect(out.gain).toBe(0);
    expect(sanitizeChimeParams({ gain: 5 }, emptyChimeParams()).gain).toBe(1);
    expect(out.pan).toBe(-1);
    expect(out.windStrength).toBe(0);
    expect(out.gustStrength).toBe(0);
    expect(out.seed).toBeGreaterThanOrEqual(1);
    expect(out.mono).toBe(true);

    const profiles = CHIME_MATERIALS.map((_m, id) => {
      const t = emptyChimeTargets();
      computeChimeTargets({ ...emptyChimeParams(), materialId: id, windStrength: 0.7 }, t);
      return t;
    });
    expect(new Set(profiles.map((p) => p.overtoneRatio)).size).toBe(4);
    expect(new Set(profiles.map((p) => p.decayS)).size).toBe(4);
  });
});

describe('audio/chimes — lock-free SAB seqlock concurrency (#194)', () => {
  it('reads zero torn snapshots under active cross-thread SharedArrayBuffer contention', async () => {
    const { shared, buffer, views } = createChimeBuffer();
    expect(shared).toBe(true);
    expect(buffer.byteLength).toBe(CHIME_SNAPSHOT_BYTES);

    const stopSab = new SharedArrayBuffer(4);
    const stopFlag = new Int32Array(stopSab);

    const workerSrc = `
      const { workerData } = require('node:worker_threads');
      const i32 = new Int32Array(workerData.sab);
      const f32 = new Float32Array(workerData.sab);
      const stop = new Int32Array(workerData.stopSab);
      const SEQ_INDEX = ${SEQ_INDEX};
      let k = 1;
      while (Atomics.load(stop, 0) === 0) {
        const v = (k & 15) / 16;
        const seed = (0x9e3779b9 ^ k) >>> 0 || 1;
        Atomics.add(i32, SEQ_INDEX, 1);
        i32[1] = seed | 0;
        f32[2] = k % 4;
        f32[3] = (k + 1) % 4;
        f32[4] = v;
        f32[5] = v * 2 - 1;
        f32[6] = v;
        f32[7] = 1 - v;
        f32[8] = k & 1;
        const prevOdd = Atomics.add(i32, SEQ_INDEX, 1);
        if (prevOdd === -1) Atomics.add(i32, SEQ_INDEX, 2);
        k++;
      }
    `;

    const worker = new Worker(workerSrc, {
      eval: true,
      workerData: { sab: buffer, stopSab },
    });
    const out = emptyChimeParams();
    let reads = 0;
    let torn = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        worker.once('online', () => resolve());
        worker.once('error', reject);
      });
      const deadline = Date.now() + 200;
      const hardDeadline = deadline + 5_000;
      while ((Date.now() < deadline || reads < 1_000) && Date.now() < hardDeadline) {
        if (readChimeParams(views, out)) {
          reads++;
          if (
            Math.abs(out.pan - (out.gain * 2 - 1)) > 1e-5 ||
            Math.abs(out.windStrength - out.gain) > 1e-5 ||
            Math.abs(out.gustStrength - (1 - out.gain)) > 1e-5 ||
            out.materialId !== (out.scaleId + 1) % 4
          ) {
            torn++;
          }
        }
      }
      expect(reads).toBeGreaterThan(200);
      expect(torn).toBe(0);
    } finally {
      Atomics.store(stopFlag, 0, 1);
      await worker.terminate();
    }
  });

  it('preserves full uint32 seeds cleanly across writeChimeParams / readChimeParams', () => {
    const { buffer } = createChimeBuffer();
    const views = chimeViews(buffer);
    const seed = 0xdead_beef >>> 0;
    writeChimeParams(views, {
      ...emptyChimeParams(),
      scaleId: 2,
      materialId: 1,
      gain: 0.75,
      pan: 0.5,
      windStrength: 0.6,
      gustStrength: 0.4,
      seed,
      mono: false,
    });
    const out = emptyChimeParams();
    expect(readChimeParams(views, out)).toBe(true);
    expect(out.seed).toBe(seed);
    expect(out.scaleId).toBe(2);
    expect(out.materialId).toBe(1);
    expect(out.gain).toBeCloseTo(0.75, 5);
    expect(out.pan).toBeCloseTo(0.5, 5);
  });
});

describe('audio/chimes — ChimeVoice synthesis, silence, pan, peak ceiling & CPU budget (#194)', () => {
  it('outputs exact 0.0 when gain === 0 or calm wind (< 0.03)', () => {
    const left = new Float32Array(256);
    const right = new Float32Array(256);

    const muted = new ChimeVoice(48_000, { ...emptyChimeParams(), gain: 0, windStrength: 0.9 });
    muted.render(left, right, 256, muted.paramsSnapshot());
    for (let i = 0; i < 256; i++) {
      expect(Object.is(left[i], 0)).toBe(true);
      expect(Object.is(right[i], 0)).toBe(true);
    }

    const calm = new ChimeVoice(48_000, { ...emptyChimeParams(), gain: 1, windStrength: 0.02 });
    calm.render(left, right, 256, calm.paramsSnapshot());
    for (let i = 0; i < 256; i++) {
      expect(Object.is(left[i], 0)).toBe(true);
      expect(Object.is(right[i], 0)).toBe(true);
    }
  });

  it('produces finite, peak-bounded (<= 0.5) output across all 4 scales x 4 materials with stereo pan and mono collapse', () => {
    const left = new Float32Array(128);
    const right = new Float32Array(128);

    for (let scaleId = 0; scaleId < CHIME_SCALES.length; scaleId++) {
      for (let materialId = 0; materialId < CHIME_MATERIALS.length; materialId++) {
        const params = {
          scaleId,
          materialId,
          gain: 1,
          pan: 0,
          windStrength: 0.95,
          gustStrength: 0.85,
          seed: 100 + scaleId * 10 + materialId,
          mono: false,
        };
        const v = new ChimeVoice(48_000, params);
        let peak = 0;
        for (let b = 0; b < 40; b++) {
          v.render(left, right, 128, params);
          for (let i = 0; i < 128; i++) {
            const lv = left[i] ?? 0;
            const rv = right[i] ?? 0;
            expect(Number.isFinite(lv) && Number.isFinite(rv)).toBe(true);
            peak = Math.max(peak, Math.abs(lv), Math.abs(rv));
          }
        }
        expect(peak).toBeGreaterThan(0.01);
        expect(peak).toBeLessThanOrEqual(0.5);
      }
    }

    // Hard right pan vs mono collapse.
    const rightParams = {
      scaleId: 1,
      materialId: 1,
      gain: 1,
      pan: 1,
      windStrength: 0.9,
      gustStrength: 0.6,
      seed: 777,
      mono: false,
    };
    const vRight = new ChimeVoice(48_000, rightParams);
    let engL = 0;
    let engR = 0;
    for (let b = 0; b < 32; b++) {
      vRight.render(left, right, 128, rightParams);
      for (let i = 0; i < 128; i++) {
        const l = left[i] ?? 0;
        const r = right[i] ?? 0;
        engL += l * l;
        engR += r * r;
      }
    }
    expect(engR).toBeGreaterThan(engL * 20);

    const monoParams = { ...rightParams, mono: true };
    const vMono = new ChimeVoice(48_000, monoParams);
    for (let b = 0; b < 8; b++) {
      vMono.render(left, right, 128, monoParams);
      for (let i = 0; i < 128; i++) {
        expect(left[i]).toBe(right[i]);
      }
    }
  });

  it('meets < 0.15 ms per 128-frame quantum budget (10x CI cap)', async () => {
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const params = {
      scaleId: 2,
      materialId: 0,
      gain: 1,
      pan: 0.25,
      windStrength: 0.85,
      gustStrength: 0.7,
      seed: 98765,
      mono: false,
    };
    const voice = new ChimeVoice(48_000, params);
    const N = 2_000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          voice.render(left, right, 128, params);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawUs = (m.ms / N) * 1000;
    const normMs = m.normalisedMs / N;
    console.info(
      `[physical-artifacts/audio] ChimeVoice quantum(128): raw=${rawUs.toFixed(2)} us, norm=${(normMs * 1000).toFixed(2)} us (runner ${m.runnerFactor.toFixed(2)}x, budget 150 us)`,
    );
    // Real budget: < 0.15 ms per 128-frame quantum; test guard at 10x (AGENTS.md rule 9).
    expect(normMs).toBeLessThan(1.5);
  });
});

describe('audio/chimes — startChimeAudio teardown lifecycle (#194)', () => {
  let restoreWorklet: (() => void) | null = null;
  afterEach(() => {
    restoreWorklet?.();
    restoreWorklet = null;
    vi.restoreAllMocks();
  });

  it('cleans up node, port, output, and pending stats idempotently on processorerror and stop()', async () => {
    const created: {
      port: {
        onmessage: ((ev: MessageEvent) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      };
      onprocessorerror: ((ev: Event) => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    const original = globalThis.AudioWorkletNode;
    class FakeNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        created.push(this);
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: () => output,
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
    } as unknown as BaseAudioContext;

    const handle = startChimeAudio(ctx, { forceCopyParams: true });
    await handle.ready;
    const pending = handle.stats();
    const node = created[0];
    expect(node).toBeDefined();
    node?.onprocessorerror?.(new Event('processorerror'));
    node?.onprocessorerror?.(new Event('processorerror'));

    await expect(pending).rejects.toThrow('audio processor error');
    await expect(handle.stats()).rejects.toThrow('not running');
    expect(node?.disconnect).toHaveBeenCalledTimes(1);
    expect(node?.port.close).toHaveBeenCalledTimes(1);
    expect(output.disconnect).toHaveBeenCalledTimes(1);
    handle.stop();
    expect(output.disconnect).toHaveBeenCalledTimes(1);
  });

  it('sends stop to worklet on connect() throw, guards setVolume, validates seqlock wrap/size, and clears ChimeVoice state (#1014)', async () => {
    // 1. chimeViews enforces full CHIME_SNAPSHOT_BYTES and 4-byte alignment.
    expect(() => chimeViews(new ArrayBuffer(36))).toThrow(RangeError);
    expect(() => chimeViews(new ArrayBuffer(CHIME_SNAPSHOT_BYTES + 1))).toThrow(RangeError);

    // 2. writeChimeParams wraps signed int32 seq from -2 directly to 2 in one release.
    const { buffer } = createChimeBuffer();
    const views = chimeViews(buffer);
    Atomics.store(views.i32, SEQ_INDEX, -2);
    writeChimeParams(views, { ...emptyChimeParams(), gain: 0.6, windStrength: 0.5, seed: 77 });
    expect(Atomics.load(views.i32, SEQ_INDEX)).toBe(2);
    const readOut = emptyChimeParams();
    expect(readChimeParams(views, readOut)).toBe(true);
    expect(readOut.seed).toBe(77);

    // 3. ChimeVoice clears stale resonator state on gain === 0 and clamps fundamental at low sampleRate.
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const v = new ChimeVoice(48_000, {
      ...emptyChimeParams(),
      gain: 1,
      windStrength: 0.95,
      gustStrength: 0.8,
      seed: 42,
    });
    for (let b = 0; b < 16; b++) {
      v.render(left, right, 128, v.paramsSnapshot());
    }
    expect(v.chimeLevel).toBeGreaterThan(0.01);
    // Drop gain to 0 -> exact silence AND resonator state cleared.
    v.render(left, right, 128, { ...v.paramsSnapshot(), gain: 0 });
    expect(v.chimeLevel).toBe(0);
    // Return gain to 1 with calm wind (< 0.03): must remain silent (no phantom stale burst).
    v.render(left, right, 128, {
      ...v.paramsSnapshot(),
      gain: 1,
      windStrength: 0,
      gustStrength: 0,
    });
    for (let i = 0; i < 128; i++) {
      expect(left[i]).toBe(0);
      expect(right[i]).toBe(0);
    }

    const lowSrVoice = new ChimeVoice(1_000, {
      ...emptyChimeParams(),
      scaleId: 3,
      gain: 1,
      windStrength: 0.9,
      seed: 12,
    });
    for (let b = 0; b < 8; b++) {
      lowSrVoice.render(left, right, 128, lowSrVoice.paramsSnapshot());
      for (let i = 0; i < 128; i++) {
        const l = left[i] ?? 0;
        const r = right[i] ?? 0;
        expect(Number.isFinite(l) && Number.isFinite(r)).toBe(true);
        expect(Math.abs(l)).toBeLessThanOrEqual(0.5);
        if (l !== 0) expect(Math.abs(l)).toBeGreaterThanOrEqual(1e-20);
      }
    }

    // 4. startChimeAudio sends `{ type: 'stop' }` if workletNode.connect(output) throws and guards setVolume.
    const posted: unknown[] = [];
    const original = globalThis.AudioWorkletNode;
    class FailingConnectNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn((m: unknown) => {
          posted.push(m);
        }),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn(() => {
        throw new Error('connect boom');
      });
      disconnect = vi.fn();
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FailingConnectNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const output = {
      gain: {
        value: 1,
        setTargetAtTime: vi.fn(() => {
          throw new Error('closed context');
        }),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      sampleRate: 48_000,
      currentTime: Number.NaN,
      destination: {},
      createGain: () => output,
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
    } as unknown as BaseAudioContext;

    const handle = startChimeAudio(ctx, { forceCopyParams: true });
    expect(() => handle.setVolume(0.5)).not.toThrow();
    await expect(handle.ready).rejects.toThrow('connect boom');
    expect(posted).toContainEqual({ type: 'stop' });
    expect(output.disconnect).toHaveBeenCalledTimes(1);
  });

  it('recovers underrun telemetry when playbackStats.underrunEvents starts as NaN (#1243)', async () => {
    const original = globalThis.AudioWorkletNode;
    const created: {
      port: {
        onmessage: ((ev: MessageEvent) => void) | null;
        postMessage: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      };
      onprocessorerror: ((ev: Event) => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    class OkNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        created.push(this);
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = OkNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const playbackStats = { underrunEvents: Number.NaN };
    const output = {
      gain: { value: 1, setTargetAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      playbackStats,
      createGain: () => output,
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
    } as unknown as BaseAudioContext;

    const handle = startChimeAudio(ctx, { forceCopyParams: true });
    await handle.ready;
    playbackStats.underrunEvents = 3;
    const p = handle.stats();
    const last = created[0]?.port.postMessage.mock.calls.at(-1)?.[0] as { id?: number } | undefined;
    created[0]?.port.onmessage?.({
      data: {
        type: 'stats',
        id: last?.id,
        blocks: 1,
        paramReads: 0,
        failedParamReads: 0,
        chimeLevel: 0,
        sharedParams: false,
      },
    } as MessageEvent);
    expect((await p).underruns).toBe(3);
    handle.stop();
  });

  it('preserves hard-right wind chimes on right === null mono outputs (#1694)', () => {
    const base = {
      ...emptyChimeParams(),
      scaleId: 1,
      materialId: 0,
      gain: 1,
      windStrength: 0.9,
      gustStrength: 0.7,
      seed: 99,
    };
    const vRight = new ChimeVoice(48_000, { ...base, pan: 1, mono: false });
    const vMono = new ChimeVoice(48_000, { ...base, pan: 0, mono: true });
    const outRight = new Float32Array(256);
    const outMono = new Float32Array(256);
    let peak = 0;
    for (let b = 0; b < 8; b++) {
      vRight.render(outRight, null, 256, { ...base, pan: 1, mono: false });
      vMono.render(outMono, null, 256, { ...base, pan: 0, mono: true });
      for (let i = 0; i < 256; i++) {
        expect(outRight[i]).toBe(outMono[i]);
        peak = Math.max(peak, Math.abs(outRight[i] ?? 0));
      }
    }
    expect(peak).toBeGreaterThan(0.01);
  });

  it('coalesces pending params, preserves stats, rejects detached-port stats, and falls back in setVolume (#1694)', async () => {
    const original = globalThis.AudioWorkletNode;
    let throwOnPost = false;
    const posted: unknown[] = [];
    class QueuedNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn((m: unknown) => {
          if (throwOnPost) throw new Error('detached port');
          posted.push(m);
        }),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
    }
    let lastNode: QueuedNode | null = null;
    class TrackingNode extends QueuedNode {
      constructor() {
        super();
        lastNode = this;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = TrackingNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    const resolvers: Array<() => void> = [];
    const output = {
      gain: {
        value: 0.7,
        setTargetAtTime: vi.fn(() => {
          throw new Error('immutable');
        }),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: () => output,
      audioWorklet: {
        addModule: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolvers.push(resolve);
            }),
        ),
      },
    } as unknown as BaseAudioContext;

    const handle = startChimeAudio(ctx, { forceCopyParams: true });
    // Multiple setParams during addModule must coalesce into a single latest params entry.
    handle.setParams({ gain: 0.2, windStrength: 0.3 });
    handle.setParams({ gain: 0.5, windStrength: 0.6 });
    handle.setParams({ gain: 0.9, windStrength: 0.8 });
    const queuedStats = handle.stats();

    // setVolume falls back to gain.value when setTargetAtTime throws.
    handle.setVolume(0.45);
    expect(output.gain.value).toBe(0.45);

    for (const r of resolvers) r();
    await handle.ready;

    const paramsMsgs = posted.filter(
      (m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'params',
    );
    expect(paramsMsgs).toHaveLength(1);
    expect((paramsMsgs[0] as { params: { gain: number } }).params.gain).toBe(0.9);

    const statsMsg = posted.find(
      (m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'stats',
    ) as { id: number } | undefined;
    expect(statsMsg).toBeDefined();
    (lastNode as QueuedNode | null)?.port.onmessage?.({
      data: {
        type: 'stats',
        id: statsMsg?.id,
        blocks: 2,
        paramReads: 1,
        failedParamReads: 0,
        chimeLevel: 0.1,
        sharedParams: false,
      },
    } as MessageEvent);
    expect((await queuedStats).blocks).toBe(2);

    // Detached port must reject stats() immediately instead of leaking an unresolved promise.
    throwOnPost = true;
    await expect(handle.stats()).rejects.toThrow(/port closed/);
    handle.stop();
  });

  it('guards nullish params/buffers/port messages and readonly gain.value fallback (#2115)', async () => {
    expect(sanitizeChimeParams(null as unknown as ChimeParams, emptyChimeParams()).seed).toBe(1);
    expect(mergeChimeParams(emptyChimeParams(), null as unknown as ChimeParams).seed).toBe(1);
    expect(computeChimeTargets(null as unknown as ChimeParams, emptyChimeTargets()).gain).toBe(0);
    expect(() =>
      fillScaleFrequenciesHz('pentatonic', 1, null as unknown as Float64Array),
    ).not.toThrow();
    expect(() => fillScaleFrequenciesHz('pentatonic', 1, new Float64Array(2))).not.toThrow();

    const voice = new ChimeVoice(48_000);
    expect(() =>
      voice.render(null as unknown as Float32Array, null, 128, null as unknown as ChimeParams),
    ).not.toThrow();

    const original = globalThis.AudioWorkletNode;
    let lastNode: { port: { onmessage: ((ev: MessageEvent) => void) | null } } | null = null;
    class MinimalNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() {
        lastNode = this;
      }
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = MinimalNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    let failGainSet = false;
    let gainVal = 0.7;
    const output = {
      gain: {
        setTargetAtTime: () => {
          throw new Error('immutable');
        },
        get value() {
          return gainVal;
        },
        set value(v: number) {
          if (failGainSet) throw new Error('readonly');
          gainVal = v;
        },
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const ctx = {
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: () => output,
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
    } as unknown as BaseAudioContext;

    const handle = startChimeAudio(ctx, null as unknown as Parameters<typeof startChimeAudio>[1]);
    await handle.ready;
    failGainSet = true;
    expect(() => handle.setVolume(0.3)).not.toThrow();
    expect(() => handle.setParams(null as unknown as Partial<ChimeParams>)).not.toThrow();
    expect(() => lastNode?.port.onmessage?.(null as unknown as MessageEvent)).not.toThrow();
    expect(() => lastNode?.port.onmessage?.({ data: null } as MessageEvent)).not.toThrow();
    handle.stop();
  });

  it('short-circuits closed contexts, ramps click-free with cancelAndHoldAtTime & >= 0 currentTime, and isolates throwing obs', async () => {
    const { obs } = await import('@arcward/obs');
    const original = globalThis.AudioWorkletNode;
    class OkNode {
      readonly port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror = null;
      connect = vi.fn();
      disconnect = vi.fn();
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = OkNode;
    restoreWorklet = () => {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    };

    // 1. Closed context rejects ready before calling addModule and skips setVolume.
    const addModuleClosed = vi.fn(() => Promise.resolve());
    const setTargetClosed = vi.fn();
    const closedCtx = {
      state: 'closed',
      sampleRate: 48_000,
      currentTime: 0,
      destination: {},
      createGain: () => ({
        gain: { value: 0.7, setTargetAtTime: setTargetClosed },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
      audioWorklet: { addModule: addModuleClosed },
    } as unknown as BaseAudioContext;
    const closedHandle = startChimeAudio(closedCtx, null);
    closedHandle.setVolume(0.4);
    await expect(closedHandle.ready).rejects.toThrow(/closed/i);
    expect(addModuleClosed).not.toHaveBeenCalled();
    expect(setTargetClosed).not.toHaveBeenCalled();

    // 2. Active context clamps negative currentTime to 0, invokes cancelAndHoldAtTime, and isolates throwing obs.
    const cancelAndHoldAtTime = vi.fn();
    const setTargetAtTime = vi.fn();
    const ctx = {
      state: 'running',
      sampleRate: 48_000,
      currentTime: -4,
      destination: {},
      createGain: () => ({
        gain: { value: 0.7, cancelAndHoldAtTime, setTargetAtTime },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
      audioWorklet: { addModule: vi.fn(() => Promise.resolve()) },
    } as unknown as BaseAudioContext;

    vi.spyOn(obs, 'event').mockImplementation(() => {
      throw new Error('obs event down');
    });
    vi.spyOn(obs, 'error').mockImplementation(() => {
      throw new Error('obs error down');
    });

    const handle = startChimeAudio(ctx, { forceCopyParams: true });
    await handle.ready;
    handle.setVolume(0.55);
    expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
    expect(setTargetAtTime).toHaveBeenCalledWith(0.55, 0, 0.05);
    expect(() => handle.stop()).not.toThrow();
  });
});
