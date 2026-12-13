import type { ObsPortMessage, ObsRecord } from '@arcward/core';
import { flushAll, initObs, stopObs } from '@arcward/obs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GpuTimer, MAX_PASS_WRITES, MAX_SEGMENTS, TIME_EVERY } from './gpu-timer.ts';

// Full WebGPU usage/map constants installed per-test via `vi.stubGlobal` so shared-worker
// (`nodeIsolate: false`, #4625/#4627) tests that mutate partial `GPUBufferUsage` cannot drop
// `MAP_READ` or `QUERY_RESOLVE`.
const g = globalThis as unknown as {
  GPUBufferUsage?: Record<string, number>;
  GPUMapMode?: Record<string, number>;
};
const GPU_TIMER_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
  QUERY_RESOLVE: 0x0200,
} as const;
const GPU_TIMER_MAP_MODE = { READ: 0x0001, WRITE: 0x0002 } as const;

interface FakePassCall {
  kind: 'render' | 'compute';
  timestampWrites?: GPURenderPassTimestampWrites | GPUComputePassTimestampWrites;
  label?: string;
}

interface FakeBuffer {
  size: number;
  usage: number;
  label?: string;
  data: ArrayBuffer;
  mapped: boolean;
  destroyed: boolean;
  pendingResolve: (() => void) | null;
  pendingReject: ((e: unknown) => void) | null;
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

function createFakeGpu(manualMap = false) {
  const buffers: FakeBuffer[] = [];
  let querySetCount = 0;
  let querySetDestroyed = false;
  const querySet = {
    type: 'timestamp' as const,
    get count() {
      return querySetCount;
    },
    destroy() {
      querySetDestroyed = true;
    },
  } as unknown as GPUQuerySet;

  const device = {
    createQuerySet(desc: GPUQuerySetDescriptor) {
      querySetCount = desc.count;
      return querySet;
    },
    createBuffer(desc: GPUBufferDescriptor) {
      const buf: FakeBuffer = {
        size: desc.size,
        usage: desc.usage,
        label: desc.label,
        data: new ArrayBuffer(desc.size),
        mapped: false,
        destroyed: false,
        pendingResolve: null,
        pendingReject: null,
        mapAsync() {
          if (manualMap) {
            return new Promise<void>((resolve, reject) => {
              buf.pendingResolve = () => {
                buf.mapped = true;
                resolve();
              };
              buf.pendingReject = reject;
            });
          }
          buf.mapped = true;
          return Promise.resolve();
        },
        getMappedRange(offset = 0, size = buf.size - offset) {
          return buf.data.slice(offset, offset + size);
        },
        unmap() {
          buf.mapped = false;
        },
        destroy() {
          buf.destroyed = true;
        },
      };
      buffers.push(buf);
      return buf as unknown as GPUBuffer;
    },
  } as unknown as GPUDevice;

  /** Timestamps (u64 pairs as [lo0, hi0, lo1, hi1]) injected when resolveQuerySet runs. */
  let nextWords: number[] = [];
  const calls: FakePassCall[] = [];
  const copies: { src: unknown; dst: unknown; size: number }[] = [];
  const resolves: { firstQuery: number; queryCount: number }[] = [];

  function makeEncoder(): GPUCommandEncoder {
    const enc = {
      label: 'enc',
      beginRenderPass(desc: GPURenderPassDescriptor) {
        calls.push({ kind: 'render', timestampWrites: desc.timestampWrites, label: desc.label });
        return { end() {} } as unknown as GPURenderPassEncoder;
      },
      beginComputePass(desc?: GPUComputePassDescriptor) {
        calls.push({
          kind: 'compute',
          timestampWrites: desc?.timestampWrites,
          label: desc?.label,
        });
        return { end() {} } as unknown as GPUComputePassEncoder;
      },
      resolveQuerySet(
        _qs: GPUQuerySet,
        firstQuery: number,
        queryCount: number,
        destination: GPUBuffer,
        destinationOffset: number,
      ) {
        resolves.push({ firstQuery, queryCount });
        const dst = destination as unknown as FakeBuffer;
        const view = new Uint32Array(dst.data, destinationOffset, queryCount * 2);
        for (let i = 0; i < view.length; i++) view[i] = nextWords[i] ?? 0;
      },
      copyBufferToBuffer(
        src: GPUBuffer,
        srcOffset: number,
        dst: GPUBuffer,
        dstOffset: number,
        size: number,
      ) {
        copies.push({ src, dst, size });
        const s = src as unknown as FakeBuffer;
        const d = dst as unknown as FakeBuffer;
        new Uint8Array(d.data, dstOffset, size).set(new Uint8Array(s.data, srcOffset, size));
      },
      finish() {
        return {} as GPUCommandBuffer;
      },
    };
    return enc as unknown as GPUCommandEncoder;
  }

  return {
    device,
    querySet,
    buffers,
    calls,
    copies,
    resolves,
    makeEncoder,
    setNextWords(words: number[]) {
      nextWords = words;
    },
    isQuerySetDestroyed: () => querySetDestroyed,
  };
}

function nsPair(startNs: bigint, endNs: bigint): [number, number, number, number] {
  const mask = 0xffff_ffffn;
  return [
    Number(startNs & mask),
    Number((startNs >> 32n) & mask),
    Number(endNs & mask),
    Number((endNs >> 32n) & mask),
  ];
}

interface DrainBarrier {
  readonly __drain: number;
}

describe('GpuTimer', () => {
  let records: ObsRecord[] = [];
  let channel: MessageChannel;
  let nextDrainId = 0;
  let drainWaiters: Map<number, () => void>;

  async function drain(): Promise<ObsRecord[]> {
    // flushAll() posts synchronously onto channel.port1; a barrier posted immediately after
    // uses MessagePort FIFO ordering so every flushed batch arrives without fixed sleeps (#388).
    flushAll();
    const id = ++nextDrainId;
    await new Promise<void>((resolve) => {
      drainWaiters.set(id, resolve);
      channel.port1.postMessage({ __drain: id } satisfies DrainBarrier);
    });
    return records;
  }

  beforeEach(() => {
    vi.stubGlobal('GPUBufferUsage', GPU_TIMER_BUFFER_USAGE);
    vi.stubGlobal('GPUMapMode', GPU_TIMER_MAP_MODE);
    records = [];
    drainWaiters = new Map();
    channel = new MessageChannel();
    channel.port2.onmessage = (ev: MessageEvent<ObsPortMessage | DrainBarrier>) => {
      if ('__drain' in ev.data) {
        const resolve = drainWaiters.get(ev.data.__drain);
        drainWaiters.delete(ev.data.__drain);
        resolve?.();
        return;
      }
      records.push(...ev.data.records);
    };
    initObs({ thread: 'render', port: channel.port1, dev: false });
  });

  afterEach(() => {
    stopObs();
    drainWaiters.clear();
    channel.port1.close();
    channel.port2.close();
    vi.unstubAllGlobals();
  });

  it('attaches timestampWrites to real render & compute passes and sums multi-pass segments', async () => {
    const gpu = createFakeGpu();
    const timer = new GpuTimer(gpu.device, true);
    timer.setSegments(['sky', 'terrain', 'tonemap']);

    // Non-timed frames return the exact original encoder without wrapping.
    for (let f = 1; f < TIME_EVERY; f++) {
      const raw = gpu.makeEncoder();
      expect(timer.begin(raw)).toBe(raw);
      timer.resolve(raw);
      timer.afterSubmit();
    }

    // Timed frame: sky (1 render pass), terrain (1 render + 1 compute), tonemap (1 render pass).
    // 0.5 ms sky, 1.25 ms + 0.25 ms = 1.5 ms terrain, 0.2 ms tonemap.
    gpu.setNextWords([
      ...nsPair(1_000_000n, 1_500_000n),
      ...nsPair(2_000_000n, 3_250_000n),
      ...nsPair(3_500_000n, 3_750_000n),
      ...nsPair(4_000_000n, 4_200_000n),
    ]);

    const raw = gpu.makeEncoder();
    const wrapped = timer.begin(raw);
    expect(wrapped).not.toBe(raw);

    const skyDesc = Object.freeze({ colorAttachments: [], label: 'sky' });
    timer.beginSegment(0);
    wrapped.beginRenderPass(skyDesc).end();

    timer.beginSegment(1);
    wrapped.beginRenderPass({ colorAttachments: [], label: 'terrain' }).end();
    wrapped.beginComputePass({ label: 'depth-probe' }).end();

    timer.beginSegment(2);
    wrapped.beginRenderPass({ colorAttachments: [], label: 'tonemap' }).end();
    timer.endSegment();
    timer.resolve(raw);
    timer.afterSubmit();
    await Promise.resolve();

    // No empty compute-pass markers: only the 4 real passes were recorded.
    expect(gpu.calls).toHaveLength(4);
    expect(gpu.calls.map((c) => c.timestampWrites)).toEqual([
      { querySet: gpu.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
      { querySet: gpu.querySet, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 },
      { querySet: gpu.querySet, beginningOfPassWriteIndex: 4, endOfPassWriteIndex: 5 },
      { querySet: gpu.querySet, beginningOfPassWriteIndex: 6, endOfPassWriteIndex: 7 },
    ]);
    // Caller's frozen descriptor was never mutated.
    expect((skyDesc as GPURenderPassDescriptor).timestampWrites).toBeUndefined();
    expect(gpu.resolves).toEqual([{ firstQuery: 0, queryCount: 8 }]);

    await drain();
    const hists = records.filter((r) => r.k === 'hist');
    const byName = new Map(hists.map((r) => [r.n, r]));
    expect(byName.get('gpu.sky')).toMatchObject({ count: 1, max: 0.5 });
    expect(byName.get('gpu.terrain')).toMatchObject({ count: 1, max: 1.5 });
    expect(byName.get('gpu.tonemap')).toMatchObject({ count: 1, max: 0.2 });

    timer.destroy();
    expect(gpu.isQuerySetDestroyed()).toBe(true);
  });

  it('handles u64 nanosecond carry across 32-bit boundary and counters above 2^53 ns', async () => {
    const gpu = createFakeGpu();
    const timer = new GpuTimer(gpu.device, true);
    timer.setSegments(['sky']);

    // High monotonic counter (> 2^53 ns = ~104 days) crossing a 32-bit low-word rollover.
    const start = (0x0040_0000n << 32n) | 0xffff_ff00n;
    const end = start + 1_250_000n; // exactly 1.25 ms
    gpu.setNextWords(nsPair(start, end));

    for (let f = 0; f < TIME_EVERY; f++) {
      const raw = gpu.makeEncoder();
      const enc = timer.begin(raw);
      timer.beginSegment(0);
      enc.beginComputePass().end(); // omitted descriptor argument
      timer.endSegment();
      timer.resolve(raw);
      timer.afterSubmit();
    }
    await Promise.resolve();

    await drain();
    const h = records.find((r) => r.k === 'hist' && r.n === 'gpu.sky');
    expect(h).toMatchObject({ count: 1, max: 1.25 });
    timer.destroy();
  });

  it('preserves caller timestampWrites, forwards non-pass methods, and handles skipped segments', async () => {
    const gpu = createFakeGpu();
    const timer = new GpuTimer(gpu.device, true);
    timer.setSegments(['sky', 'empty-pass', 'tonemap']);

    gpu.setNextWords([...nsPair(0n, 300_000n), ...nsPair(500_000n, 700_000n)]);
    const customWrites: GPURenderPassTimestampWrites = {
      querySet: gpu.querySet,
      beginningOfPassWriteIndex: 99,
    };

    for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
    const raw = gpu.makeEncoder();
    const enc = timer.begin(raw);

    expect(enc.label).toBe('enc');
    enc.label = 'renamed';
    expect(raw.label).toBe('renamed');

    timer.beginSegment(0);
    enc.beginRenderPass({ colorAttachments: [], timestampWrites: customWrites }).end();
    enc.beginRenderPass({ colorAttachments: [] }).end();

    // Segment 1 records zero GPU passes (omitted from its histogram; no 0 ms sample, #5608).
    timer.beginSegment(1);
    const dummyBuf = gpu.buffers[0] as unknown as GPUBuffer;
    enc.copyBufferToBuffer(dummyBuf, 0, dummyBuf, 0, 0);

    timer.beginSegment(2);
    enc.beginRenderPass({ colorAttachments: [] }).end();
    timer.endSegment();
    timer.resolve(raw);
    timer.afterSubmit();
    await Promise.resolve();

    // First render pass kept its own timestampWrites without consuming slot 0.
    expect(gpu.calls[0]?.timestampWrites).toBe(customWrites);
    expect(gpu.calls[1]?.timestampWrites).toMatchObject({
      beginningOfPassWriteIndex: 0,
      endOfPassWriteIndex: 1,
    });
    expect(gpu.calls[2]?.timestampWrites).toMatchObject({
      beginningOfPassWriteIndex: 2,
      endOfPassWriteIndex: 3,
    });

    await drain();
    const byName = new Map(records.filter((r) => r.k === 'hist').map((r) => [r.n, r]));
    expect(byName.get('gpu.sky')).toMatchObject({ count: 1, max: 0.3 });
    expect(byName.get('gpu.empty-pass')).toBeUndefined();
    expect(byName.get('gpu.tonemap')).toMatchObject({ count: 1, max: 0.2 });
    timer.destroy();
  });

  it('caps writes at MAX_PASS_WRITES, counts ring exhaustion, and honours abort/disabled', async () => {
    const gpu = createFakeGpu(true);
    const disabled = new GpuTimer(gpu.device, false);
    const raw0 = gpu.makeEncoder();
    expect(disabled.begin(raw0)).toBe(raw0);
    disabled.destroy();

    const timer = new GpuTimer(gpu.device, true);
    timer.setSegments(['many']);

    // Open MAX_PASS_WRITES + 3 passes in one timed frame: extra passes pass through untimed.
    for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
    const raw = gpu.makeEncoder();
    const enc = timer.begin(raw);
    timer.beginSegment(0);
    for (let i = 0; i < MAX_PASS_WRITES + 3; i++) {
      enc.beginRenderPass({ colorAttachments: [] }).end();
    }
    timer.endSegment();
    timer.resolve(raw);
    expect(gpu.resolves).toEqual([{ firstQuery: 0, queryCount: MAX_PASS_WRITES * 2 }]);
    expect(gpu.calls[MAX_PASS_WRITES]?.timestampWrites).toBeUndefined();
    timer.abort(); // frees the slot before submit

    // Saturate all 3 ring slots (manualMap keeps them mapping) and verify 4th timed frame skips.
    for (let s = 0; s < 3; s++) {
      for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
      const r = gpu.makeEncoder();
      const e = timer.begin(r);
      timer.beginSegment(0);
      e.beginRenderPass({ colorAttachments: [] }).end();
      timer.resolve(r);
      timer.afterSubmit();
    }
    for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
    const skippedRaw = gpu.makeEncoder();
    expect(timer.begin(skippedRaw)).toBe(skippedRaw);

    await drain();
    expect(records.find((r) => r.k === 'count' && r.n === 'gpu.timer.skipped')).toMatchObject({
      v: 1,
    });
    timer.destroy();
  });

  it('invokes onFrameTotal with the exact summed segment ms and emits gpu.frame & render.gpu_span (#389)', async () => {
    const gpu = createFakeGpu();
    const totals: number[] = [];
    const timer = new GpuTimer(gpu.device, true, (ms) => totals.push(ms));
    timer.setSegments(['prepass', 'terrain', 'post']);

    const runTimed = (words: number[]) => {
      gpu.setNextWords(words);
      for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
      const raw = gpu.makeEncoder();
      const enc = timer.begin(raw);
      timer.beginSegment(0);
      enc.beginRenderPass({ colorAttachments: [] }).end();
      timer.beginSegment(1);
      enc.beginRenderPass({ colorAttachments: [] }).end();
      enc.beginComputePass().end();
      timer.endSegment();
      timer.resolve(raw);
      timer.afterSubmit();
    };

    // 0.42 ms + (1.25 ms + 0.33 ms) across a 32-bit nanosecond boundary = 2.00 ms exact,
    // with wall-clock span maxEnd - minBegin = 2.13 ms (0.13 ms inter-pass GPU gaps).
    const base = 0xffff_ff00n;
    runTimed([
      ...nsPair(base, base + 420_000n),
      ...nsPair(base + 500_000n, base + 1_750_000n),
      ...nsPair(base + 1_800_000n, base + 2_130_000n),
    ]);
    await Promise.resolve();
    await drain();
    expect(totals).toHaveLength(1);
    expect(totals[0]).toBeCloseTo(2.0, 6);
    expect(records.find((r) => 'n' in r && r.n === 'gpu.prepass')).toBeDefined();
    const frameHist = records.find((r) => r.k === 'hist' && r.n === 'gpu.frame');
    expect(frameHist).toBeDefined();
    if (frameHist && frameHist.k === 'hist') {
      expect(frameHist.max).toBeCloseTo(2.0, 5);
      expect(frameHist.p50).toBeGreaterThan(1.85);
      expect(frameHist.p50).toBeLessThan(2.15);
    }
    const spanHist = records.find((r) => r.k === 'hist' && r.n === 'render.gpu_span');
    expect(spanHist).toBeDefined();
    if (spanHist && spanHist.k === 'hist') {
      expect(spanHist.max).toBeCloseTo(2.13, 5);
      expect(spanHist.p50).toBeGreaterThan(frameHist?.k === 'hist' ? frameHist.p50 : 0);
    }
    expect(records.find((r) => r.k === 'count' && r.n === 'render.gpu_passes')).toMatchObject({
      v: 3,
    });
    expect(gpu.buffers.every((b) => !b.mapped)).toBe(true);

    // Replacing and clearing via setOnFrameTotal takes effect on subsequent readbacks.
    const nextTotals: number[] = [];
    timer.setOnFrameTotal((ms) => nextTotals.push(ms));
    runTimed([
      ...nsPair(0n, 750_000n),
      ...nsPair(1_000_000n, 1_500_000n),
      ...nsPair(2_000_000n, 2_250_000n),
    ]);
    await Promise.resolve();
    await drain();
    expect(totals).toHaveLength(1);
    expect(nextTotals).toEqual([1.5]);

    timer.setOnFrameTotal(null);
    runTimed([
      ...nsPair(0n, 100_000n),
      ...nsPair(100_000n, 200_000n),
      ...nsPair(200_000n, 300_000n),
    ]);
    await Promise.resolve();
    await drain();
    expect(nextTotals).toEqual([1.5]);
    timer.destroy();
  });

  it('recovers readback slots and skips onFrameTotal when getMappedRange throws', async () => {
    const gpu = createFakeGpu();
    const totals: number[] = [];
    const timer = new GpuTimer(gpu.device, true, (ms) => totals.push(ms));
    timer.setSegments(['prepass']);

    const readbacks = gpu.buffers.filter((b) => (b.usage & 0x0001) !== 0);
    expect(readbacks.length).toBeGreaterThanOrEqual(3);
    const first = readbacks[0] as FakeBuffer;
    const origGetMapped = first.getMappedRange;
    first.getMappedRange = () => {
      throw new Error('device lost during readback');
    };

    const runOne = (words: number[]) => {
      gpu.setNextWords(words);
      for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
      const raw = gpu.makeEncoder();
      const enc = timer.begin(raw);
      timer.beginSegment(0);
      enc.beginRenderPass({ colorAttachments: [] }).end();
      timer.endSegment();
      timer.resolve(raw);
      timer.afterSubmit();
    };

    // Trigger 5 timed frames (exceeding the 3-slot ring): slot 0 throws every time it is
    // reused, yet must unmap & return to state 0 so subsequent frames never emit skipped.
    for (let i = 0; i < 5; i++) {
      runOne(nsPair(0n, 500_000n));
      await Promise.resolve();
    }
    first.getMappedRange = origGetMapped;
    runOne(nsPair(0n, 750_000n));
    await Promise.resolve();
    await drain();

    expect(records.find((r) => 'n' in r && r.n === 'gpu.timer.skipped')).toBeUndefined();
    expect(readbacks.every((b) => !b.mapped)).toBe(true);
    expect(totals).toEqual([0.75]);
    timer.destroy();
  });

  it('destroys partial GPU resources on constructor OOM and makes destroy() idempotent (#896)', () => {
    // 1. OOM on resolve buffer destroys the already-created querySet.
    const gpu1 = createFakeGpu();
    let qsDestroyCalls1 = 0;
    const origQsDestroy1 = gpu1.querySet.destroy.bind(gpu1.querySet);
    gpu1.querySet.destroy = () => {
      qsDestroyCalls1++;
      origQsDestroy1();
    };
    const dev1 = {
      createQuerySet: gpu1.device.createQuerySet.bind(gpu1.device),
      createBuffer() {
        throw new Error('OOM on resolve buffer');
      },
    } as unknown as GPUDevice;
    expect(() => new GpuTimer(dev1, true)).toThrow('OOM on resolve buffer');
    expect(qsDestroyCalls1).toBe(1);

    // 2. OOM on the 2nd readback buffer destroys querySet, resolve buffer, and 1st readback buffer.
    const gpu2 = createFakeGpu();
    let bufCalls = 0;
    const origCreateBuffer = gpu2.device.createBuffer.bind(gpu2.device);
    const dev2 = {
      createQuerySet: gpu2.device.createQuerySet.bind(gpu2.device),
      createBuffer(desc: GPUBufferDescriptor) {
        bufCalls++;
        if (bufCalls === 3) throw new Error('OOM on readback 1');
        return origCreateBuffer(desc);
      },
    } as unknown as GPUDevice;
    expect(() => new GpuTimer(dev2, true)).toThrow('OOM on readback 1');
    expect(gpu2.isQuerySetDestroyed()).toBe(true);
    expect(gpu2.buffers).toHaveLength(2);
    expect(gpu2.buffers.every((b) => b.destroyed)).toBe(true);

    // 3. Double destroy() invokes destroy() on querySet and buffers strictly once.
    const gpu3 = createFakeGpu();
    let qsDestroyCalls3 = 0;
    const origQsDestroy3 = gpu3.querySet.destroy.bind(gpu3.querySet);
    gpu3.querySet.destroy = () => {
      qsDestroyCalls3++;
      origQsDestroy3();
    };
    const timer = new GpuTimer(gpu3.device, true);
    const bufDestroyCounts = gpu3.buffers.map((b) => {
      let count = 0;
      const orig = b.destroy.bind(b);
      b.destroy = () => {
        count++;
        orig();
      };
      return () => count;
    });
    timer.destroy();
    timer.destroy();
    expect(qsDestroyCalls3).toBe(1);
    expect(bufDestroyCounts.map((fn) => fn())).toEqual([1, 1, 1, 1]);
  });

  it('preserves > 32 segments and > 64 pass writes so tail gpu.resolve/gpu.post reach histograms and onFrameTotal (#1577)', async () => {
    expect(MAX_SEGMENTS).toBeGreaterThanOrEqual(64);
    expect(MAX_PASS_WRITES).toBeGreaterThanOrEqual(128);

    const gpu = createFakeGpu();
    const totals: number[] = [];
    const timer = new GpuTimer(gpu.device, true, (ms) => totals.push(ms));
    const prefix = Array.from({ length: 38 }, (_, i) => `seg-${i}`);
    const segments = [...prefix, 'resolve', 'post'];
    expect(segments.length).toBe(40);
    timer.setSegments(segments);

    // 38 prefix segments x 2 passes each = 76 passes (> old 64 cap), plus resolve (1) and post (1) = 78 writes.
    const words: number[] = [];
    for (let i = 0; i < 76; i++) {
      const start = BigInt(i * 100_000);
      words.push(...nsPair(start, start + 50_000n)); // 0.05 ms per pass = 0.10 ms per prefix segment
    }
    words.push(...nsPair(10_000_000n, 10_400_000n)); // resolve = 0.40 ms
    words.push(...nsPair(11_000_000n, 11_300_000n)); // post = 0.30 ms
    gpu.setNextWords(words);

    for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
    const raw = gpu.makeEncoder();
    const enc = timer.begin(raw);
    for (let s = 0; s < prefix.length; s++) {
      timer.beginSegment(s);
      enc.beginRenderPass({ colorAttachments: [] }).end();
      enc.beginComputePass().end();
    }
    timer.beginSegment(38);
    enc.beginRenderPass({ colorAttachments: [] }).end();
    timer.beginSegment(39);
    enc.beginRenderPass({ colorAttachments: [] }).end();
    timer.endSegment();
    timer.resolve(raw);
    timer.afterSubmit();
    await Promise.resolve();

    expect(gpu.resolves).toEqual([{ firstQuery: 0, queryCount: 78 * 2 }]);
    await drain();

    const byName = new Map(records.filter((r) => r.k === 'hist').map((r) => [r.n, r]));
    expect(byName.get('gpu.seg-0')).toMatchObject({ count: 1 });
    expect(byName.get('gpu.seg-37')).toMatchObject({ count: 1 });
    expect(byName.get('gpu.resolve')).toMatchObject({ count: 1, max: 0.4 });
    expect(byName.get('gpu.post')).toMatchObject({ count: 1, max: 0.3 });
    expect(totals).toHaveLength(1);
    expect(totals[0]).toBeCloseTo(38 * 0.1 + 0.4 + 0.3, 6);
    timer.destroy();
  });

  it('preserves > 64 segments and > 128 pass writes for 52+ High scenery passes + tail resolve/post (#4984)', async () => {
    expect(MAX_SEGMENTS).toBeGreaterThanOrEqual(128);
    expect(MAX_PASS_WRITES).toBeGreaterThanOrEqual(256);

    const gpu = createFakeGpu();
    const totals: number[] = [];
    const timer = new GpuTimer(gpu.device, true, (ms) => totals.push(ms));
    const prefix = Array.from({ length: 78 }, (_, i) => `scenery-${i}`);
    const segments = [...prefix, 'resolve', 'post'];
    expect(segments.length).toBe(80);
    timer.setSegments(segments);

    // 78 segments x 2 passes = 156 writes (> old 128 cap), plus resolve (1) and post (1) = 158 writes.
    const words: number[] = [];
    for (let i = 0; i < 156; i++) {
      const start = BigInt(i * 100_000);
      words.push(...nsPair(start, start + 25_000n)); // 0.025 ms per pass = 0.05 ms per prefix segment
    }
    words.push(...nsPair(20_000_000n, 20_750_000n)); // resolve = 0.75 ms
    words.push(...nsPair(21_000_000n, 21_350_000n)); // post = 0.35 ms
    gpu.setNextWords(words);

    for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
    const raw = gpu.makeEncoder();
    const enc = timer.begin(raw);
    for (let s = 0; s < prefix.length; s++) {
      timer.beginSegment(s);
      enc.beginRenderPass({ colorAttachments: [] }).end();
      enc.beginComputePass().end();
    }
    timer.beginSegment(78);
    enc.beginRenderPass({ colorAttachments: [] }).end();
    timer.beginSegment(79);
    enc.beginRenderPass({ colorAttachments: [] }).end();
    timer.endSegment();
    timer.resolve(raw);
    timer.afterSubmit();
    await Promise.resolve();

    expect(gpu.resolves).toEqual([{ firstQuery: 0, queryCount: 158 * 2 }]);
    await drain();

    const byName = new Map(records.filter((r) => r.k === 'hist').map((r) => [r.n, r]));
    expect(byName.get('gpu.scenery-0')).toMatchObject({ count: 1 });
    expect(byName.get('gpu.scenery-77')).toMatchObject({ count: 1 });
    expect(byName.get('gpu.resolve')).toMatchObject({ count: 1, max: 0.75 });
    expect(byName.get('gpu.post')).toMatchObject({ count: 1, max: 0.35 });
    expect(totals).toHaveLength(1);
    expect(totals[0]).toBeCloseTo(78 * 0.05 + 0.75 + 0.35, 6);
    timer.destroy();
  });

  it('operates without WebGPU globals, recovers from sync mapAsync throw, isolates callback throws, and completes destroy on throwing buffers', async () => {
    const prevUsage = g.GPUBufferUsage;
    const prevMap = g.GPUMapMode;
    g.GPUBufferUsage = undefined;
    g.GPUMapMode = undefined;
    try {
      const gpu = createFakeGpu();
      const timer = new GpuTimer(gpu.device, true, () => {
        throw new Error('boom callback');
      });
      timer.setSegments(['sky']);

      // 1. Synchronous mapAsync throw must not crash afterSubmit() or permanently wedge the slot.
      const firstRb = gpu.buffers[1] as FakeBuffer;
      const origMap = firstRb.mapAsync.bind(firstRb);
      firstRb.mapAsync = () => {
        throw new Error('sync mapAsync error');
      };
      for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
      let raw = gpu.makeEncoder();
      let enc = timer.begin(raw);
      timer.beginSegment(0);
      enc.beginRenderPass({ colorAttachments: [] }).end();
      timer.endSegment();
      timer.resolve(raw);
      expect(() => timer.afterSubmit()).not.toThrow();

      // 2. Slot is immediately reusable on next timed frame and throwing onFrameTotal is isolated.
      firstRb.mapAsync = origMap;
      gpu.setNextWords([...nsPair(1_000_000n, 2_000_000n)]);
      for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
      raw = gpu.makeEncoder();
      enc = timer.begin(raw);
      timer.beginSegment(0);
      enc.beginRenderPass({ colorAttachments: [] }).end();
      timer.endSegment();
      timer.resolve(raw);
      timer.afterSubmit();
      await Promise.resolve();

      // 3. Throwing destroy() on one buffer still destroys all remaining buffers cleanly.
      firstRb.destroy = () => {
        throw new Error('already lost');
      };
      expect(() => timer.destroy()).not.toThrow();
      expect(gpu.buffers.slice(2).every((b) => b.destroyed)).toBe(true);
    } finally {
      g.GPUBufferUsage = prevUsage;
      g.GPUMapMode = prevMap;
    }
  });

  it('distinguishes overlapping passes (gpu_span < gpu.frame) from stalled passes (gpu_span > gpu.frame)', async () => {
    const gpu = createFakeGpu();
    const timer = new GpuTimer(gpu.device, true);
    timer.setSegments(['shadows', 'terrain']);

    // Two overlapping passes: [1.0..3.0 ms] (2.0 ms) + [2.0..3.5 ms] (1.5 ms) => sum = 3.5 ms, wall = 2.5 ms.
    gpu.setNextWords([...nsPair(1_000_000n, 3_000_000n), ...nsPair(2_000_000n, 3_500_000n)]);
    for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
    const raw = gpu.makeEncoder();
    const enc = timer.begin(raw);
    timer.beginSegment(0);
    enc.beginRenderPass({ colorAttachments: [] }).end();
    timer.beginSegment(1);
    enc.beginRenderPass({ colorAttachments: [] }).end();
    timer.endSegment();
    timer.resolve(raw);
    timer.afterSubmit();
    await Promise.resolve();
    await drain();

    const frameHist = records.find((r) => r.k === 'hist' && r.n === 'gpu.frame');
    const spanHist = records.find((r) => r.k === 'hist' && r.n === 'render.gpu_span');
    expect(frameHist?.k).toBe('hist');
    expect(spanHist?.k).toBe('hist');
    if (frameHist?.k === 'hist' && spanHist?.k === 'hist') {
      expect(frameHist.max).toBeCloseTo(3.5, 5);
      expect(spanHist.max).toBeCloseTo(2.5, 5);
      expect(spanHist.p50).toBeLessThan(frameHist.p50);
    }
    timer.destroy();
  });

  it('omits histograms for segments with zero pass writes while still recording gpu.frame and quantized 0 ms timed passes (#5608)', async () => {
    const gpu = createFakeGpu();
    const totals: number[] = [];
    const timer = new GpuTimer(gpu.device, true, (ms) => totals.push(ms));
    timer.setSegments(['idle-a', 'active', 'idle-b']);

    // Frame 1 (timed): 3 segments opened, only segment 1 ('active') begins a pass (1.25 ms).
    gpu.setNextWords([...nsPair(1_000_000n, 2_250_000n)]);
    for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
    let raw = gpu.makeEncoder();
    let enc = timer.begin(raw);
    timer.beginSegment(0);
    // idle-a draws nothing
    timer.beginSegment(1);
    enc.beginRenderPass({ colorAttachments: [] }).end();
    timer.beginSegment(2);
    // idle-b draws nothing
    timer.endSegment();
    timer.resolve(raw);
    timer.afterSubmit();
    await Promise.resolve();
    await drain();

    let byName = new Map(records.filter((r) => r.k === 'hist').map((r) => [r.n, r]));
    expect(byName.get('gpu.active')).toMatchObject({ count: 1, max: 1.25 });
    expect(byName.get('gpu.idle-a')).toBeUndefined();
    expect(byName.get('gpu.idle-b')).toBeUndefined();
    expect(byName.get('gpu.frame')).toMatchObject({ count: 1, max: 1.25 });
    expect(totals).toEqual([1.25]);

    // Frame 2 (timed): only segment 0 ('idle-a') begins a pass whose timestamps quantize to 0 ns.
    // Confirms quantized 0 ms GPU passes ARE still recorded and per-segment write counts reset.
    records.length = 0;
    gpu.setNextWords([...nsPair(5_000_000n, 5_000_000n)]);
    for (let f = 1; f < TIME_EVERY; f++) timer.begin(gpu.makeEncoder());
    raw = gpu.makeEncoder();
    enc = timer.begin(raw);
    timer.beginSegment(0);
    enc.beginComputePass().end();
    timer.beginSegment(1);
    // active draws nothing this frame
    timer.beginSegment(2);
    // idle-b still draws nothing
    timer.endSegment();
    timer.resolve(raw);
    timer.afterSubmit();
    await Promise.resolve();
    await drain();

    byName = new Map(records.filter((r) => r.k === 'hist').map((r) => [r.n, r]));
    expect(byName.get('gpu.idle-a')).toMatchObject({ count: 1, max: 0 });
    expect(byName.get('gpu.active')).toBeUndefined();
    expect(byName.get('gpu.idle-b')).toBeUndefined();
    expect(byName.get('gpu.frame')).toMatchObject({ count: 1, max: 0 });
    expect(totals).toEqual([1.25, 0]);
    timer.destroy();
  });
});
