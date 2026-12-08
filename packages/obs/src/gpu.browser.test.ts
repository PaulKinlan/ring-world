import type { ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { flushObs, gpuErrorScope, initObs, startHub, stopObs, watchDevice } from './index.ts';

afterEach(() => stopObs());

async function device(): Promise<GPUDevice | undefined> {
  const adapter = await navigator.gpu?.requestAdapter();
  return adapter?.requestDevice();
}

describe('WebGPU errors', () => {
  it('reports a validation error inside a scope and device loss', async (t) => {
    const dev = await device();
    if (!dev) {
      t.skip();
      return;
    }
    initObs({ thread: 'main', dev: false });
    const got: ObsRecord[] = [];
    const hub = startHub({
      endpoint: '/_/obs',
      ctx: { build: 't', gen: '1-dev', address: 'seed:0', quality: 'low', gpu: 't', session: 's' },
      ports: [],
      flushMs: 10000,
      telemetry: false,
      observePage: false,
    });
    hub.addSink({ name: 'm', write: (rs) => got.push(...rs) });
    watchDevice(dev);
    // A buffer with mapped usage combined with STORAGE is invalid.
    gpuErrorScope(dev, 'bad-buffer', () =>
      dev.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.STORAGE }),
    );
    await new Promise((r) => setTimeout(r, 500));
    const v = got.find((r) => r.k === 'error' && r.d?.kind === 'gpu.validation');
    expect(v).toMatchObject({ th: 'main', d: { label: 'bad-buffer' } });
    dev.destroy();
    await dev.lost;
    await new Promise((r) => setTimeout(r, 50));
    flushObs();
    expect(got.some((r) => r.k === 'event' && r.n === 'gpu.destroyed')).toBe(true);
    hub.stop();
  });
});
