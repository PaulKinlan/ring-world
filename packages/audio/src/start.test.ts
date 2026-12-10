// Lifecycle teardown and sanitization unit tests for `startAudio` and `startAmbienceAudio` (#820).
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startAmbienceAudio } from './ambience/start.ts';
import { startAudio } from './start.ts';
import { FIXED_STRENGTH } from './wind-params.ts';

interface MockPort {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

interface MockWorkletNode {
  readonly name: string;
  readonly options: AudioWorkletNodeOptions | undefined;
  readonly port: MockPort;
  onprocessorerror: ((ev: Event) => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

function makeMockCtx(opts: { rejectAddModule?: Error } = {}) {
  const output = {
    gain: {
      value: 1,
      setTargetAtTime: vi.fn(),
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
      addModule: vi.fn(() =>
        opts.rejectAddModule ? Promise.reject(opts.rejectAddModule) : Promise.resolve(),
      ),
    },
  } as unknown as BaseAudioContext;
  return { ctx, output };
}

function installMockWorkletNode(opts: { throwOnConnect?: Error } = {}) {
  const created: MockWorkletNode[] = [];
  const original = globalThis.AudioWorkletNode;
  class FakeAudioWorkletNode implements MockWorkletNode {
    readonly name: string;
    readonly options: AudioWorkletNodeOptions | undefined;
    readonly port: MockPort = {
      onmessage: null,
      postMessage: vi.fn(),
      close: vi.fn(),
    };
    onprocessorerror: ((ev: Event) => void) | null = null;
    connect = vi.fn(() => {
      if (opts.throwOnConnect) throw opts.throwOnConnect;
    });
    disconnect = vi.fn();
    constructor(_ctx: BaseAudioContext, name: string, nodeOpts?: AudioWorkletNodeOptions) {
      this.name = name;
      this.options = nodeOpts;
      created.push(this);
    }
  }
  (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeAudioWorkletNode;
  return {
    created,
    restore() {
      (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = original;
    },
  };
}

let restoreWorklet: (() => void) | null = null;
afterEach(() => {
  restoreWorklet?.();
  restoreWorklet = null;
});

describe('audio loader lifecycle teardown & sanitization (#820)', () => {
  it('tears down node, port, and output on processorerror for both startAudio and startAmbienceAudio', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;

    for (const kind of ['wind', 'ambience'] as const) {
      const { ctx, output } = makeMockCtx();
      const handle =
        kind === 'wind'
          ? startAudio(ctx, null, { fixedStrength: Number.NaN })
          : startAmbienceAudio(ctx, null, { fixedStrength: -2, forceCopyParams: true });
      await handle.ready;

      const node = mock.created.at(-1);
      expect(node).toBeDefined();
      const procOpts = node?.options?.processorOptions as { fixedStrength: number };
      expect(procOpts.fixedStrength).toBe(kind === 'wind' ? FIXED_STRENGTH : 0);

      const pendingStats = handle.stats();
      node?.onprocessorerror?.(new Event('processorerror'));
      await expect(pendingStats).rejects.toThrow('processor failed');

      expect(node?.port.onmessage).toBeNull();
      expect(node?.onprocessorerror).toBeNull();
      expect(node?.port.close).toHaveBeenCalledTimes(1);
      expect(node?.disconnect).toHaveBeenCalledTimes(1);
      expect(output.disconnect).toHaveBeenCalledTimes(1);

      const postsBeforeStop = node?.port.postMessage.mock.calls.length ?? 0;
      handle.setVolume(0.4);
      expect(output.gain.setTargetAtTime).not.toHaveBeenCalled();
      handle.stop();
      // Subsequent stop() must not post to a closed port or disconnect twice.
      expect(node?.port.postMessage.mock.calls.length).toBe(postsBeforeStop);
      expect(output.disconnect).toHaveBeenCalledTimes(1);
    }
  });

  it('tears down created node and output if node.connect throws during ready', async () => {
    const mock = installMockWorkletNode({ throwOnConnect: new Error('connect boom') });
    restoreWorklet = mock.restore;

    for (const kind of ['wind', 'ambience'] as const) {
      const { ctx, output } = makeMockCtx();
      const handle = kind === 'wind' ? startAudio(ctx, null) : startAmbienceAudio(ctx, null);
      const pendingStats = handle.stats();
      await expect(handle.ready).rejects.toThrow('connect boom');
      await expect(pendingStats).rejects.toThrow('failed to start');

      const node = mock.created.at(-1);
      expect(node?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
      expect(node?.port.onmessage).toBeNull();
      expect(node?.onprocessorerror).toBeNull();
      expect(node?.port.close).toHaveBeenCalledTimes(1);
      expect(node?.disconnect).toHaveBeenCalledTimes(1);
      expect(output.disconnect).toHaveBeenCalledTimes(1);
    }
  });

  it('guards non-finite ctx.currentTime and closed-context throws in setVolume (#1243)', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;

    for (const kind of ['wind', 'ambience'] as const) {
      const { ctx, output } = makeMockCtx();
      (ctx as { currentTime: number }).currentTime = Number.NaN;
      output.gain.setTargetAtTime.mockImplementationOnce(() => {
        throw new Error('closed context');
      });
      const handle =
        kind === 'wind'
          ? startAudio(ctx, null)
          : startAmbienceAudio(ctx, null, { forceCopyParams: true });
      await handle.ready;
      expect(() => handle.setVolume(0.75)).not.toThrow();
      expect(output.gain.setTargetAtTime).toHaveBeenCalledWith(0.75, 0, 0.05);
      expect(output.gain.value).toBe(0.75);
      handle.stop();
    }
  });

  it('disconnects output when addModule rejects and sanitizes ambience setWindOverride', async () => {
    const { ctx: badCtx, output: badOut } = makeMockCtx({
      rejectAddModule: new Error('module failed'),
    });
    const failedHandle = startAmbienceAudio(badCtx, null);
    await expect(failedHandle.ready).rejects.toThrow('module failed');
    expect(badOut.disconnect).toHaveBeenCalledTimes(1);

    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const { ctx } = makeMockCtx();
    const handle = startAmbienceAudio(ctx, null, { fixedStrength: 3, forceCopyParams: true });
    await handle.ready;
    const node = mock.created.at(-1);
    const procOpts = node?.options?.processorOptions as { fixedStrength: number } | undefined;
    expect(procOpts?.fixedStrength).toBe(1);

    handle.setWindOverride(-0.5);
    handle.setWindOverride(2.5);
    handle.setWindOverride(Number.NaN);
    handle.setWindOverride(null);
    expect(node?.port.postMessage).toHaveBeenNthCalledWith(1, {
      type: 'windOverride',
      strength: 0,
    });
    expect(node?.port.postMessage).toHaveBeenNthCalledWith(2, {
      type: 'windOverride',
      strength: 1,
    });
    expect(node?.port.postMessage).toHaveBeenNthCalledWith(3, {
      type: 'windOverride',
      strength: null,
    });
    expect(node?.port.postMessage).toHaveBeenNthCalledWith(4, {
      type: 'windOverride',
      strength: null,
    });
    handle.stop();
  });

  it('completes output disconnect and guards non-finite or shrinking playbackStats during teardown (#930)', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;

    for (const kind of ['wind', 'ambience'] as const) {
      const playbackStats = { underrunEvents: 5 };
      const { ctx, output } = makeMockCtx();
      (ctx as { playbackStats?: { underrunEvents: number } }).playbackStats = playbackStats;

      const handle =
        kind === 'wind'
          ? startAudio(ctx, null)
          : startAmbienceAudio(ctx, null, { forceCopyParams: true });
      await handle.ready;

      const node = mock.created.at(-1);
      if (!node) throw new Error('expected worklet node');
      node.port.postMessage = vi.fn(() => {
        throw new Error('port closed');
      });
      node.port.close = vi.fn(() => {
        throw new Error('close failed');
      });
      node.disconnect = vi.fn(() => {
        throw new Error('disconnect failed');
      });

      // Decreasing / non-finite underrunEvents before stop must keep underruns finite and >= 0.
      playbackStats.underrunEvents = 2;
      expect(() => handle.stop()).not.toThrow();
      expect(output.disconnect).toHaveBeenCalledTimes(1);
      expect(handle.underruns).toBe(0);

      playbackStats.underrunEvents = Number.NaN;
      const { ctx: ctx2, output: out2 } = makeMockCtx();
      (ctx2 as { playbackStats?: { underrunEvents: number } }).playbackStats = playbackStats;
      const h2 =
        kind === 'wind'
          ? startAudio(ctx2, null)
          : startAmbienceAudio(ctx2, null, { forceCopyParams: true });
      await h2.ready;
      expect(() => h2.stop()).not.toThrow();
      expect(out2.disconnect).toHaveBeenCalledTimes(1);
      expect(h2.underruns).toBe(0);
    }
  });

  it('coalesces pending wind overrides during addModule startup, preserves stats, and rejects detached-port stats', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const resolvers: Array<() => void> = [];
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
      audioWorklet: {
        addModule: vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolvers.push(resolve);
            }),
        ),
      },
    } as unknown as BaseAudioContext;

    const handle = startAudio(ctx, null);
    for (let i = 0; i < 10; i++) {
      handle.override(i / 10);
    }
    const statsPromise = handle.stats();

    resolvers[0]?.();
    await handle.ready;

    const node = mock.created.at(-1);
    if (!node) throw new Error('expected worklet node');
    const sent = node.port.postMessage.mock.calls.map(
      (c) => c[0] as { type: string; id?: number; strength?: number | null },
    );
    const overrides = sent.filter((m) => m.type === 'override');
    expect(overrides).toHaveLength(1);
    expect(overrides[0]?.strength).toBeCloseTo(0.9);
    const statsMsg = sent.find((m) => m.type === 'stats');
    expect(statsMsg).toBeDefined();

    node.port.onmessage?.({
      data: {
        type: 'stats',
        id: statsMsg?.id,
        blocks: 2,
        reads: 1,
        failedReads: 0,
        strength: 0.9,
        shared: false,
      },
    } as MessageEvent);
    await expect(statsPromise).resolves.toMatchObject({ blocks: 2, strength: 0.9 });

    node.port.postMessage.mockImplementation(() => {
      throw new Error('port detached');
    });
    await expect(handle.stats()).rejects.toThrow('audio port closed');
    handle.stop();
  });

  it('guards nullish startAudio opts and nullish port.onmessage data', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const { ctx } = makeMockCtx();
    const handle = startAudio(ctx, null, null as unknown as Parameters<typeof startAudio>[2]);
    await handle.ready;
    expect(() =>
      mock.created[0]?.port.onmessage?.({ data: null } as unknown as MessageEvent),
    ).not.toThrow();
    handle.stop();
  });

  it('calls cancelAndHoldAtTime with non-negative time in setVolume for click-free mid-ramp smoothing', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const { ctx, output } = makeMockCtx();
    (ctx as { currentTime: number }).currentTime = -1;
    const cancelAndHoldAtTime = vi.fn();
    (
      output.gain as unknown as { cancelAndHoldAtTime?: ReturnType<typeof vi.fn> }
    ).cancelAndHoldAtTime = cancelAndHoldAtTime;

    const handle = startAudio(ctx, null);
    await handle.ready;
    handle.setVolume(0.8);
    expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
    expect(output.gain.setTargetAtTime).toHaveBeenCalledWith(0.8, 0, 0.05);
    handle.stop();
  });

  it('hardens startAudio against closed AudioContext, array opts, throwing obs.error, and stats timeout', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const obsErrSpy = vi.spyOn(obs, 'error').mockImplementation(() => {
      throw new Error('obs unavailable');
    });
    const obsEventSpy = vi.spyOn(obs, 'event').mockImplementation(() => {
      throw new Error('obs event unavailable');
    });
    vi.useFakeTimers();
    try {
      const { ctx: closedCtx } = makeMockCtx();
      (closedCtx as { state?: AudioContextState }).state = 'closed';
      const closedHandle = startAudio(
        closedCtx,
        null,
        [] as unknown as Parameters<typeof startAudio>[2],
      );
      await expect(closedHandle.ready).rejects.toThrow('AudioContext is closed');
      expect(closedCtx.audioWorklet.addModule).not.toHaveBeenCalled();

      const { ctx } = makeMockCtx();
      const handle = startAudio(ctx, null, [] as unknown as Parameters<typeof startAudio>[2]);
      await handle.ready;

      // stats() rejects via 500 ms timeout instead of hanging forever.
      const timedOut = handle.stats();
      const timedOutAssertion = expect(timedOut).rejects.toThrow('audio stats timed out');
      await vi.advanceTimersByTimeAsync(500);
      await timedOutAssertion;

      // Throwing obs.error during onprocessorerror still rejects pending stats cleanly.
      const pendingCrash = handle.stats();
      const pendingCrashAssertion = expect(pendingCrash).rejects.toThrow('wind processor failed');
      mock.created.at(-1)?.onprocessorerror?.(new Event('processorerror'));
      await pendingCrashAssertion;

      handle.stop();
    } finally {
      vi.useRealTimers();
      obsErrSpy.mockRestore();
      obsEventSpy.mockRestore();
    }
  });

  it('hardens WindProcessor for zero-alloc short extra channels, malformed inputs, and duplicate registerProcessor survival', async () => {
    vi.resetModules();
    const g = globalThis as Record<string, unknown>;
    const prevBase = g.AudioWorkletProcessor;
    const prevReg = g.registerProcessor;
    const prevSr = g.sampleRate;
    const OrigFloat32Array = globalThis.Float32Array;
    try {
      let regCalls = 0;
      g.sampleRate = 400; // invalid < 8000 -> fallback 48_000
      g.AudioWorkletProcessor = class FakeWorkletBase {
        readonly port = {
          onmessage: null as ((ev: { data?: unknown }) => void) | null,
          postMessage: vi.fn(),
        };
      };
      g.registerProcessor = () => {
        regCalls += 1;
        throw new Error('duplicate processor registration');
      };

      const mod = await import('./worklet/wind.ts');
      expect(regCalls).toBe(1);

      const proc = new mod.WindProcessor({
        processorOptions: ['bad'] as unknown as Record<string, unknown>,
      });
      proc.port.onmessage?.({ data: ['bad-array'] });
      proc.port.onmessage?.({ data: { type: 'override', strength: 0.7 } });

      const out128 = new OrigFloat32Array(128);
      expect(proc.process([], [[out128]])).toBe(true);

      let f32Allocs = 0;
      const out256 = new OrigFloat32Array(256);
      const shortR = new OrigFloat32Array(32);
      const shortExtra = new OrigFloat32Array(24);
      const F32Proxy = new Proxy(OrigFloat32Array, {
        construct(target, argArray, newTarget) {
          f32Allocs += 1;
          return Reflect.construct(target, argArray, newTarget);
        },
      });
      globalThis.Float32Array = F32Proxy;
      try {
        expect(proc.process([], [[out128]])).toBe(true);
        expect(proc.process([], [[out256, shortR, shortExtra]])).toBe(true);
        expect(proc.process([], [[out256, out256, shortExtra]])).toBe(true);
        expect(proc.process([], null as unknown as Float32Array[][])).toBe(true);
      } finally {
        globalThis.Float32Array = OrigFloat32Array;
      }
      expect(f32Allocs).toBe(0);

      proc.port.onmessage?.({ data: { type: 'stop' } });
      expect(proc.process([], [[out128]])).toBe(false);
    } finally {
      globalThis.Float32Array = OrigFloat32Array;
      if (prevBase === undefined) delete g.AudioWorkletProcessor;
      else g.AudioWorkletProcessor = prevBase;
      if (prevReg === undefined) delete g.registerProcessor;
      else g.registerProcessor = prevReg;
      if (prevSr === undefined) delete g.sampleRate;
      else g.sampleRate = prevSr;
    }
  });
});
