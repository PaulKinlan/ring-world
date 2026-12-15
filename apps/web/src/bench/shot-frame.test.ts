import { PROTOCOL_VERSION, type WorkerScope } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { shotFrameScope } from './shot-frame.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fixture() {
  const result = deferred<unknown>();
  const sent = vi.fn((message: unknown) => result.resolve(message));
  const scope: WorkerScope = {
    postMessage: sent,
    addEventListener: vi.fn(),
    crossOriginIsolated: true,
  };
  const work = deferred<void>();
  const loss = deferred<{ message: string }>();
  const device = { queue: { onSubmittedWorkDone: () => work.promise }, lost: loss.promise };
  const frame = { v: PROTOCOL_VERSION, type: 'firstFrame', ms: 6148 };
  const shot = shotFrameScope(scope, () => device);
  shot.postMessage(frame);
  return { sent, work, loss, frame, shot, result: result.promise };
}

describe('bench shot first submission', () => {
  it('forwards telemetry immediately but waits for GPU completion before firstFrame', async () => {
    const { sent, work, frame, shot, result } = fixture();
    expect(sent).not.toHaveBeenCalled();
    const telemetry = { type: 'obs' };
    const transfer = [new ArrayBuffer(4)];
    sent.mockImplementationOnce(() => {});
    shot.postMessage(telemetry, transfer);
    expect(sent).toHaveBeenCalledWith(telemetry, transfer);
    work.resolve();
    expect(await result).toBe(frame);
  });

  it('fails instead of reporting a blank shot when the device dies during submission', async () => {
    const { sent, work, loss, result } = fixture();
    const message = 'A valid external Instance reference no longer exists';
    loss.resolve({ message });
    work.resolve();
    expect(await result).toEqual({
      v: PROTOCOL_VERSION,
      type: 'fatal',
      reason: expect.stringContaining(message),
    });
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('surfaces queue rejection even without a loss notification', async () => {
    const { result, work } = fixture();
    work.reject(new Error('queue failed'));
    expect(await result).toEqual({
      v: PROTOCOL_VERSION,
      type: 'fatal',
      reason: expect.stringContaining('queue failed'),
    });
  });
});
