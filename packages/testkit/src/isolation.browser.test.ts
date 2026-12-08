import { describe, expect, it } from 'vitest';

describe('browser test preset', () => {
  it('runs in a cross-origin isolated page with shared memory', () => {
    expect(globalThis.crossOriginIsolated).toBe(true);
    const sab = new SharedArrayBuffer(8);
    const view = new Int32Array(sab);
    Atomics.store(view, 0, 42);
    expect(Atomics.load(view, 0)).toBe(42);
  });

  it('can start a module worker that sees the same shared memory', async () => {
    const sab = new SharedArrayBuffer(8);
    const src = `onmessage = (e) => { Atomics.store(new Int32Array(e.data), 0, 7); postMessage('ok'); };`;
    const worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    await new Promise<void>((resolve) => {
      worker.onmessage = () => resolve();
      worker.postMessage(sab);
    });
    expect(Atomics.load(new Int32Array(sab), 0)).toBe(7);
    worker.terminate();
  });
});
