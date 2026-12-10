import { afterEach, describe, expect, it, vi } from 'vitest';
import { TptSvf } from './dsp.ts';
import { startSoundscapeAudio } from './start.ts';

interface MockPort {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

interface MockWorkletNode {
  readonly name: string;
  readonly port: MockPort;
  onprocessorerror: ((ev: Event) => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

function makeMockCtx(opts: { rejectAddModule?: Error } = {}) {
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
    constructor(_ctx: BaseAudioContext, name: string) {
      this.name = name;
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

describe('startSoundscapeAudio teardown lifecycle', () => {
  it('cleans up output, node, port, and pending stats when onprocessorerror fires', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const { ctx, output } = makeMockCtx();
    const handle = startSoundscapeAudio(ctx, null, { forceCopyParams: true });
    await handle.ready;

    const pendingStats = handle.stats();
    const n = mock.created[0];
    expect(n).toBeDefined();
    n?.onprocessorerror?.(new Event('processorerror'));

    await expect(pendingStats).rejects.toThrow('audio processor error');
    await expect(handle.stats()).rejects.toThrow('not running');
    expect(n?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
    expect(n?.disconnect).toHaveBeenCalledTimes(1);
    expect(n?.port.close).toHaveBeenCalledTimes(1);
    expect(output.disconnect).toHaveBeenCalledTimes(1);
  });

  it('disconnects output cleanly when node.connect throws or addModule rejects', async () => {
    const mockErr = installMockWorkletNode({ throwOnConnect: new Error('connect failed') });
    restoreWorklet = mockErr.restore;
    const { ctx: c1, output: o1 } = makeMockCtx();
    const h1 = startSoundscapeAudio(c1, null);
    await expect(h1.ready).rejects.toThrow('connect failed');
    expect(o1.disconnect).toHaveBeenCalledTimes(1);
    expect(mockErr.created[0]?.port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
    expect(mockErr.created[0]?.port.close).toHaveBeenCalledTimes(1);
    mockErr.restore();

    const mockOk = installMockWorkletNode();
    restoreWorklet = mockOk.restore;
    const { ctx: c2, output: o2 } = makeMockCtx({ rejectAddModule: new Error('bad worklet') });
    const h2 = startSoundscapeAudio(c2, null);
    await expect(h2.ready).rejects.toThrow('bad worklet');
    expect(o2.disconnect).toHaveBeenCalledTimes(1);

    const { ctx: c3, output: o3 } = makeMockCtx();
    (c3 as { currentTime: number }).currentTime = Number.NaN;
    o3.gain.setTargetAtTime.mockImplementationOnce(() => {
      throw new Error('closed context');
    });
    const h3 = startSoundscapeAudio(c3, null);
    await h3.ready;
    expect(() => h3.setVolume(0.5)).not.toThrow();
    expect(o3.gain.setTargetAtTime).toHaveBeenCalledWith(0.5, 0, 0.05);
    expect(o3.gain.value).toBe(0.5);
    h3.stop();
  });

  it('ignores stop() races cleanly and rejects pending stats requests', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const { ctx, output } = makeMockCtx();
    const handle = startSoundscapeAudio(ctx, null);
    const pending = handle.stats();
    handle.stop();
    await expect(pending).rejects.toThrow('audio stopped');
    await handle.ready;
    expect(output.disconnect).toHaveBeenCalledTimes(1);
    handle.stop();
    expect(output.disconnect).toHaveBeenCalledTimes(1);
  });

  it('disconnects output even if node/port throws during teardown and sanitizes underrun counters (#998)', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const playbackStats = { underrunEvents: Number.NaN };
    const { ctx, output } = makeMockCtx();
    (ctx as unknown as { playbackStats: { underrunEvents: number } }).playbackStats = playbackStats;

    const handle = startSoundscapeAudio(ctx, null, { forceCopyParams: true });
    await handle.ready;
    const n = mock.created[0];
    if (!n) throw new Error('expected mock node');

    // Recover cleanly once underrunEvents becomes finite after starting as NaN.
    playbackStats.underrunEvents = 4;
    const replyStats = () => {
      const statsMsg = n.port.postMessage.mock.calls.at(-1)?.[0] as { id?: number } | undefined;
      if (statsMsg?.id === undefined) throw new Error('expected stats id');
      n.port.onmessage?.({
        data: {
          type: 'stats',
          id: statsMsg.id,
          blocks: 1,
          viewReads: 0,
          failedViewReads: 0,
          paramReads: 0,
          failedParamReads: 0,
          windLevel: 0,
          waterLevel: 0,
          rimLevel: 0,
          caveLevel: 0,
          waterfallLevel: 0,
          foliageLevel: 0,
          craftLevel: 0,
          sharedView: false,
          sharedParams: false,
        },
      } as MessageEvent);
    };

    handle.setMotion(1200, 140);
    expect(n.port.postMessage).toHaveBeenCalledWith({
      type: 'motion',
      heightM: 1200,
      speedMps: 140,
    });
    handle.setMotion(Number.NaN, 50);
    expect(n.port.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'motion', heightM: Number.NaN }),
    );

    const p1 = handle.stats();
    replyStats();
    expect((await p1).underruns).toBe(4);

    playbackStats.underrunEvents = Number.NaN;
    const p2 = handle.stats();
    replyStats();
    expect((await p2).underruns).toBe(4);

    n.port.close.mockImplementation(() => {
      throw new Error('port closed');
    });
    n.disconnect.mockImplementation(() => {
      throw new Error('already disconnected');
    });
    n.onprocessorerror?.(new Event('processorerror'));
    n.onprocessorerror?.(new Event('processorerror'));
    expect(output.disconnect).toHaveBeenCalledTimes(1);
  });

  it('coalesces pending params/motion/windOverride during addModule startup, preserves stats, and rejects detached-port stats', async () => {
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

    const handle = startSoundscapeAudio(ctx, null, { forceCopyParams: true });
    for (let i = 0; i < 10; i++) {
      handle.setParams({ rimProximity: i / 10 });
      handle.setMotion(i * 100, i * 5);
      handle.setWindOverride(i / 10);
    }
    const statsPromise = handle.stats();

    resolvers[0]?.();
    await handle.ready;

    const n = mock.created[0];
    if (!n) throw new Error('expected mock node');
    const sent = n.port.postMessage.mock.calls.map((c) => c[0] as { type: string; id?: number });
    expect(sent.filter((m) => m.type === 'params')).toHaveLength(1);
    expect(sent.filter((m) => m.type === 'motion')).toHaveLength(1);
    expect(sent.filter((m) => m.type === 'windOverride')).toHaveLength(1);
    const statsMsg = sent.find((m) => m.type === 'stats');
    expect(statsMsg).toBeDefined();

    n.port.onmessage?.({
      data: {
        type: 'stats',
        id: statsMsg?.id,
        blocks: 1,
        viewReads: 0,
        failedViewReads: 0,
        paramReads: 0,
        failedParamReads: 0,
        windLevel: 0,
        waterLevel: 0,
        rimLevel: 0,
        caveLevel: 0,
        waterfallLevel: 0,
        foliageLevel: 0,
        craftLevel: 0,
        sharedView: false,
        sharedParams: false,
      },
    } as MessageEvent);
    await expect(statsPromise).resolves.toMatchObject({ blocks: 1 });

    // Detached port postMessage throws -> stats() rejects cleanly instead of hanging forever.
    n.port.postMessage.mockImplementation(() => {
      throw new Error('port detached');
    });
    await expect(handle.stats()).rejects.toThrow('soundscape audio port closed');
    handle.stop();
  });

  it('guards nullish opts, nullish setParams patch, and nullish port.onmessage data', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const { ctx } = makeMockCtx();
    const handle = startSoundscapeAudio(
      ctx,
      null,
      null as unknown as Parameters<typeof startSoundscapeAudio>[2],
    );
    await handle.ready;
    expect(() => handle.setParams(null as unknown as Record<string, never>)).not.toThrow();
    expect(() =>
      mock.created[0]?.port.onmessage?.({ data: null } as unknown as MessageEvent),
    ).not.toThrow();
    handle.stop();
  });

  it('calls cancelAndHoldAtTime with non-negative time in setVolume for click-free mid-ramp smoothing', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const { ctx, output } = makeMockCtx();
    (ctx as { currentTime: number }).currentTime = -2;
    const cancelAndHoldAtTime = vi.fn();
    (
      output.gain as unknown as { cancelAndHoldAtTime?: ReturnType<typeof vi.fn> }
    ).cancelAndHoldAtTime = cancelAndHoldAtTime;

    const handle = startSoundscapeAudio(ctx, null, { forceCopyParams: true });
    await handle.ready;
    handle.setVolume(0.75);
    expect(cancelAndHoldAtTime).toHaveBeenCalledWith(0);
    expect(output.gain.setTargetAtTime).toHaveBeenCalledWith(0.75, 0, 0.05);
    handle.stop();
    expect(output.gain.setTargetAtTime).toHaveBeenCalledWith(0, 0, 0.005);
  });

  it('guards closed AudioContext, prototype-inherited opts, missing audioWorklet, and TptSvf NaN self-healing', async () => {
    const mock = installMockWorkletNode();
    restoreWorklet = mock.restore;
    const { ctx, output } = makeMockCtx();
    (ctx as { state?: string }).state = 'closed';
    const protoOpts = Object.create({ volume: 1.9, forceCopyParams: true });

    const handle = startSoundscapeAudio(ctx, null, protoOpts);
    expect(output.gain.value).toBe(0.6);
    await handle.ready;
    expect(mock.created).toHaveLength(0);
    expect(output.disconnect).toHaveBeenCalledTimes(1);
    await expect(handle.stats()).rejects.toThrow('audio is not running');

    const { ctx: noWorkletCtx } = makeMockCtx();
    (noWorkletCtx as { audioWorklet?: unknown }).audioWorklet = undefined;
    const h2 = startSoundscapeAudio(noWorkletCtx, null);
    await expect(h2.ready).rejects.toThrow('AudioWorklet is unavailable');

    const svf = new TptSvf();
    svf.set(800, 1.5, 48_000);
    svf.ic1 = Number.NaN;
    svf.ic2 = Number.POSITIVE_INFINITY;
    expect(svf.stepBand(0.25)).toBe(0);
    expect(svf.ic1).toBe(0);
    expect(svf.ic2).toBe(0);
    svf.ic1 = Number.NaN;
    expect(svf.stepLow(0.25)).toBe(0);
    expect(Number.isFinite(svf.stepLow(0.25))).toBe(true);
  });
});
