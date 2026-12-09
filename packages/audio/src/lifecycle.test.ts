import { describe, expect, it, vi } from 'vitest';
import { nextUnderrunDelta, safeTeardownWorklet } from './lifecycle.ts';

describe('audio lifecycle helpers', () => {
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
});
