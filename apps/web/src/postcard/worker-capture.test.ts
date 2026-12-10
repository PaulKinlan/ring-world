import { type MainToRender, PROTOCOL_VERSION, type RenderToMain } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { createWorkerFrameCapture, type RenderCaptureChannel } from './worker-capture.ts';

function makeMockChannel() {
  const posted: MainToRender[] = [];
  const listeners = new Set<(msg: Extract<RenderToMain, { type: 'capturedFrame' }>) => void>();
  let unsubscribed = 0;
  const channel: RenderCaptureChannel = {
    send(msg) {
      posted.push(msg);
    },
    on(type, fn) {
      if (type === 'capturedFrame') {
        const typed = fn as (msg: Extract<RenderToMain, { type: 'capturedFrame' }>) => void;
        listeners.add(typed);
        return () => {
          listeners.delete(typed);
          unsubscribed += 1;
        };
      }
      return () => {};
    },
  };
  const emit = (msg: Extract<RenderToMain, { type: 'capturedFrame' }>) => {
    for (const fn of listeners) fn(msg);
  };
  return { channel, posted, emit, getUnsubscribed: () => unsubscribed };
}

describe('createWorkerFrameCapture (#251)', () => {
  it('correlates out-of-order responses by id and passes scale/maxDim', async () => {
    const mock = makeMockChannel();
    const client = createWorkerFrameCapture(mock.channel, 2000);

    const p1 = client.requestRaw({ scale: 1, maxDim: 2048 });
    const p2 = client.requestRaw({ scale: 2, maxDim: 4096 });
    expect(mock.posted).toEqual([
      { v: PROTOCOL_VERSION, type: 'captureFrame', id: 1, scale: 1, maxDim: 2048 },
      { v: PROTOCOL_VERSION, type: 'captureFrame', id: 2, scale: 2, maxDim: 4096 },
    ]);

    // Unknown id is ignored.
    mock.emit({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 99,
      width: 1,
      height: 1,
      rgba: new ArrayBuffer(4),
    });
    // Resolve id 2 before id 1.
    const buf2 = new ArrayBuffer(4 * 2 * 4);
    mock.emit({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 2,
      width: 4,
      height: 2,
      rgba: buf2,
    });
    const buf1 = new ArrayBuffer(2 * 1 * 4);
    mock.emit({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 1,
      width: 2,
      height: 1,
      rgba: buf1,
    });

    await expect(p2).resolves.toEqual({ width: 4, height: 2, rgba: buf2, scale: 2 });
    await expect(p1).resolves.toEqual({ width: 2, height: 1, rgba: buf1, scale: 1 });
    client.dispose();
    expect(mock.getUnsubscribed()).toBe(1);
  });

  it('rejects error replies, byte-length mismatches, and pending calls on dispose', async () => {
    const mock = makeMockChannel();
    const client = createWorkerFrameCapture(mock.channel, 2000);

    const errP = client.requestRaw({ scale: 2 });
    mock.emit({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 1,
      width: 0,
      height: 0,
      rgba: null,
      error: 'device lost',
    });
    await expect(errP).rejects.toThrow('device lost');

    const badLenP = client.requestRaw({ scale: 1 });
    mock.emit({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 2,
      width: 4,
      height: 4,
      rgba: new ArrayBuffer(12),
    });
    await expect(badLenP).rejects.toThrow(/byte length mismatch/i);

    const inflight = client.requestRaw({ scale: 1 });
    client.dispose();
    await expect(inflight).rejects.toThrow(/disposed/i);
    await expect(client.requestRaw({ scale: 1 })).rejects.toThrow(/disposed/i);
  });

  it('sanitizes invalid timeoutMs/maxDim, rejects fractional/non-buffer replies, and isolates throwing off() on dispose', async () => {
    const mock = makeMockChannel();
    const throwingChannel: RenderCaptureChannel = {
      send: mock.channel.send,
      on(type, fn) {
        const off = mock.channel.on(type, fn);
        return () => {
          off();
          throw new Error('unsubscribe boom');
        };
      },
    };
    const client = createWorkerFrameCapture(throwingChannel, Number.NaN);

    const p1 = client.requestRaw({ scale: 1, maxDim: Number.NaN });
    expect(mock.posted[0]).toEqual({
      v: PROTOCOL_VERSION,
      type: 'captureFrame',
      id: 1,
      scale: 1,
      maxDim: 4096,
    });
    // Non-integer dimensions rejected cleanly.
    mock.emit({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 1,
      width: 2.5,
      height: 2,
      rgba: new ArrayBuffer(20),
    });
    await expect(p1).rejects.toThrow(/Invalid captured frame dimensions/i);

    const p2 = client.requestRaw({ scale: 1, maxDim: -50 });
    expect(mock.posted[1]).toEqual({
      v: PROTOCOL_VERSION,
      type: 'captureFrame',
      id: 2,
      scale: 1,
      maxDim: 4096,
    });
    // Non-ArrayBuffer rgba rejected cleanly.
    mock.emit({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 2,
      width: 2,
      height: 2,
      rgba: 'not-a-buffer' as unknown as ArrayBuffer,
    });
    await expect(p2).rejects.toThrow(/no frame pixels/i);

    // Dispose isolates throwing unsubscribe and still rejects pending requests.
    const p3 = client.requestRaw({ scale: 1 });
    expect(() => client.dispose()).not.toThrow();
    await expect(p3).rejects.toThrow(/disposed/i);

    // Oversized maxDim is capped to MAX_POSTCARD_DIM_PX (4096) and prototype-inherited replies are ignored.
    const mock2 = makeMockChannel();
    const client2 = createWorkerFrameCapture(mock2.channel, 5_000);
    const p4 = client2.requestRaw({ scale: 2, maxDim: 1_000_000 });
    expect(mock2.posted[0]).toEqual({
      v: PROTOCOL_VERSION,
      type: 'captureFrame',
      id: 1,
      scale: 2,
      maxDim: 4096,
    });
    mock2.emit(
      Object.create({
        v: PROTOCOL_VERSION,
        type: 'capturedFrame',
        id: 1,
        width: 1,
        height: 1,
        rgba: new ArrayBuffer(4),
      }),
    );
    mock2.emit({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id: 1,
      width: 1,
      height: 1,
      rgba: new ArrayBuffer(4),
    });
    const res4 = await p4;
    expect(res4.width).toBe(1);
    client2.dispose();
  });
});
