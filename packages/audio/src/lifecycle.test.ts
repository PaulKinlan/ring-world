import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startFootstepAudio } from './footsteps/start.ts';
import {
  createContextUnderrunTracker,
  nextUnderrunDelta,
  safeTeardownWorklet,
  UNDERRUN_POLL_MS,
} from './lifecycle.ts';
import { startSoundscapeAudio } from './soundscape/start.ts';
import { startAudio } from './start.ts';

function makeMockAudioContext(playbackStats?: { underrunEvents: number }): BaseAudioContext {
  const output = {
    gain: { value: 1, setTargetAtTime: vi.fn() },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  return {
    state: 'running',
    sampleRate: 48_000,
    currentTime: 0,
    destination: {},
    createGain: () => output,
    audioWorklet: {
      addModule: vi.fn(() => Promise.resolve()),
    },
    ...(playbackStats !== undefined ? { playbackStats } : {}),
  } as unknown as BaseAudioContext;
}

describe('audio lifecycle helpers', () => {
  const originalWorkletNode = globalThis.AudioWorkletNode;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = originalWorkletNode;
  });

  it('sanitizes non-finite and negative base/prevTotal inputs in nextUnderrunDelta', () => {
    expect(nextUnderrunDelta(Number.NaN, 0, Number.NaN)).toEqual({ total: 0, delta: 0 });
    expect(nextUnderrunDelta(Number.NaN, 0, -5)).toEqual({ total: 0, delta: 0 });
    expect(nextUnderrunDelta(Number.NaN, 0, 4)).toEqual({ total: 4, delta: 0 });
    expect(nextUnderrunDelta(7, Number.NaN, 2)).toEqual({ total: 7, delta: 5 });
    expect(nextUnderrunDelta(7, -10, -3)).toEqual({ total: 7, delta: 7 });
    expect(nextUnderrunDelta(3, 5, 1)).toEqual({ total: 0, delta: 0 });
    expect(nextUnderrunDelta(10, 4, 8)).toEqual({ total: 6, delta: 0 });
    expect(nextUnderrunDelta(10, 4, 2)).toEqual({ total: 6, delta: 4 });
  });

  it('isolates missing/throwing port, read-only handlers, and throwing disconnect in safeTeardownWorklet', () => {
    const outDisconnect = vi.fn(() => {
      throw new Error('output already disconnected');
    });
    const output = { disconnect: outDisconnect } as unknown as GainNode;

    // Missing port property on a hostile/torn-down node still disconnects node & output.
    const nodeDisconnect = vi.fn(() => {
      throw new Error('node already disconnected');
    });
    const hostileNode = {
      get port() {
        throw new Error('port getter threw');
      },
      disconnect: nodeDisconnect,
    } as unknown as AudioWorkletNode;
    Object.defineProperty(hostileNode, 'onprocessorerror', {
      get: () => null,
      set: () => {
        throw new Error('readonly onprocessorerror');
      },
    });
    expect(() => safeTeardownWorklet(hostileNode, output, true, true)).not.toThrow();
    expect(nodeDisconnect).toHaveBeenCalledTimes(1);
    expect(outDisconnect).toHaveBeenCalledTimes(1);

    // Throwing port.postMessage, read-only port.onmessage, and throwing port.close still disconnect.
    const portClose = vi.fn(() => {
      throw new Error('port already closed');
    });
    const portPost = vi.fn(() => {
      throw new Error('port closed');
    });
    const port = { postMessage: portPost, close: portClose };
    Object.defineProperty(port, 'onmessage', {
      get: () => null,
      set: () => {
        throw new Error('readonly onmessage');
      },
    });
    const node2Disconnect = vi.fn();
    const out2Disconnect = vi.fn();
    const node2 = {
      port,
      onprocessorerror: () => {},
      disconnect: node2Disconnect,
    } as unknown as AudioWorkletNode;
    const out2 = { disconnect: out2Disconnect } as unknown as GainNode;
    expect(() => safeTeardownWorklet(node2, out2, true, true)).not.toThrow();
    expect(portPost).toHaveBeenCalledWith({ type: 'stop' });
    expect(portClose).toHaveBeenCalledTimes(1);
    expect(node2Disconnect).toHaveBeenCalledTimes(1);
    expect(out2Disconnect).toHaveBeenCalledTimes(1);

    // Null current and nullish output are safe no-ops.
    expect(() => safeTeardownWorklet(null, null, true, true)).not.toThrow();
  });

  it('shares one ref-counted underrun poller per BaseAudioContext, emits once per glitch, and leaks zero timers on detach (#5374, #6166)', () => {
    vi.useFakeTimers();
    const countSpy = vi.spyOn(obs, 'count');
    const eventSpy = vi.spyOn(obs, 'event');

    const stats = { underrunEvents: 13 };
    const ctx = makeMockAudioContext(stats);

    // Unmeasured context starts zero timers.
    const unmeasured = createContextUnderrunTracker(makeMockAudioContext());
    expect(unmeasured.measured).toBe(false);
    expect(unmeasured.underruns).toBeNull();
    expect(unmeasured.start()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    unmeasured.stop();

    // Two engines attach to the same context -> strictly ONE shared interval timer.
    const t1 = createContextUnderrunTracker(ctx);
    const t2 = createContextUnderrunTracker(ctx);
    expect(t1.measured).toBe(true);
    expect(t1.underruns).toBe(0);
    expect(t1.start()).toBe(true);
    expect(t2.start()).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    // Hardware glitch (+2 -> 15): emit ONCE as source: 'context', while both engines track total = 2.
    stats.underrunEvents = 15;
    vi.advanceTimersByTime(UNDERRUN_POLL_MS);

    const underrunCounts = countSpy.mock.calls.filter(([name]) => name === 'audio.underruns');
    const underrunEvents = eventSpy.mock.calls.filter(([name]) => name === 'audio.underrun');
    expect(underrunCounts).toEqual([['audio.underruns', 2]]);
    expect(underrunEvents).toEqual([
      ['audio.underrun', { events: 2, total: 2, source: 'context' }],
    ]);
    expect(t1.underruns).toBe(2);
    expect(t2.underruns).toBe(2);

    // Third engine joins mid-session at 15, then +1 glitch -> emits ONCE ({ events: 1, total: 3 }).
    const t3 = createContextUnderrunTracker(ctx);
    expect(t3.start()).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    stats.underrunEvents = 16;
    vi.advanceTimersByTime(UNDERRUN_POLL_MS);

    expect(countSpy.mock.calls.filter(([name]) => name === 'audio.underruns')).toHaveLength(2);
    expect(
      eventSpy.mock.calls.filter(([name]) => name === 'audio.underrun').map(([, d]) => d),
    ).toEqual([
      { events: 2, total: 2, source: 'context' },
      { events: 1, total: 3, source: 'context' },
    ]);
    expect(t1.underruns).toBe(3);
    expect(t2.underruns).toBe(3);
    expect(t3.underruns).toBe(1);

    // Synchronous sync() reports immediately without double-counting on the next interval tick.
    stats.underrunEvents = 18;
    t2.sync();
    expect(t2.underruns).toBe(5);
    expect(countSpy.mock.calls.filter(([name]) => name === 'audio.underruns')).toHaveLength(3);
    vi.advanceTimersByTime(UNDERRUN_POLL_MS);
    expect(countSpy.mock.calls.filter(([name]) => name === 'audio.underruns')).toHaveLength(3);
    expect(t1.underruns).toBe(5);
    expect(t3.underruns).toBe(3);

    // Stopping one tracker preserves the shared timer for remaining engines and freezes t1.
    t1.stop();
    expect(vi.getTimerCount()).toBe(1);
    stats.underrunEvents = 19;
    vi.advanceTimersByTime(UNDERRUN_POLL_MS);
    expect(t1.underruns).toBe(5);
    expect(t2.underruns).toBe(6);
    expect(t3.underruns).toBe(4);
    expect(countSpy.mock.calls.filter(([name]) => name === 'audio.underruns')).toHaveLength(4);

    // Detaching all remaining trackers clears the shared interval (0 leaked timers).
    t2.stop();
    t3.stop();
    t3.stop(); // idempotent repeat stop
    expect(vi.getTimerCount()).toBe(0);

    // Re-attaching after full detach allocates one fresh timer cleanly.
    const t4 = createContextUnderrunTracker(ctx);
    expect(t4.start()).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    stats.underrunEvents = 20;
    vi.advanceTimersByTime(UNDERRUN_POLL_MS);
    expect(t4.underruns).toBe(1);
    t4.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('deduplicates audio.underrun telemetry across concurrent audio engines sharing one AudioContext', async () => {
    vi.useFakeTimers();
    const countSpy = vi.spyOn(obs, 'count');
    const eventSpy = vi.spyOn(obs, 'event');

    class FakeWorkletNode {
      readonly port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: vi.fn(),
        close: vi.fn(),
      };
      onprocessorerror: ((ev: Event) => void) | null = null;
      connect = vi.fn();
      disconnect = vi.fn();
    }
    (globalThis as unknown as { AudioWorkletNode: unknown }).AudioWorkletNode = FakeWorkletNode;

    const playbackStats = { underrunEvents: 10 };
    const sharedCtx = makeMockAudioContext(playbackStats);

    const wind = startAudio(sharedCtx, null);
    const soundscape = startSoundscapeAudio(sharedCtx, null, { forceCopyParams: true });
    const footsteps = startFootstepAudio(sharedCtx, { forceCopyParams: true });
    await Promise.all([wind.ready, soundscape.ready, footsteps.ready]);

    // 3 engines on one context -> 1 shared interval timer.
    expect(vi.getTimerCount()).toBe(1);

    playbackStats.underrunEvents = 12;
    vi.advanceTimersByTime(UNDERRUN_POLL_MS);

    expect(countSpy.mock.calls.filter(([name]) => name === 'audio.underruns')).toEqual([
      ['audio.underruns', 2],
    ]);
    expect(eventSpy.mock.calls.filter(([name]) => name === 'audio.underrun')).toEqual([
      ['audio.underrun', { events: 2, total: 2, source: 'context' }],
    ]);
    expect(wind.underruns).toBe(2);
    expect(soundscape.underruns).toBe(2);
    expect(footsteps.underruns).toBe(2);

    footsteps.stop();
    soundscape.stop();
    expect(vi.getTimerCount()).toBe(1);

    wind.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
