import { describe, expect, it, vi } from 'vitest';
import { prewarmGpuAdapter, prewarmRenderWorker } from './render-prewarm.ts';

describe('render worker prewarm', () => {
  it('reuses a single speculative high-performance requestAdapter call once and restores the descriptor', async () => {
    const adapterA = { id: 'adapter-a' };
    const adapterB = { id: 'adapter-b' };
    const calls: Array<string | undefined> = [];
    const gpu = {
      requestAdapter: vi.fn(async (opts?: { readonly powerPreference?: string }) => {
        calls.push(opts?.powerPreference);
        return calls.length === 1 ? adapterA : adapterB;
      }),
    };
    const origFn = gpu.requestAdapter;

    prewarmGpuAdapter(gpu);
    expect(calls).toEqual(['high-performance']);

    // First matching call consumes the warmed adapter promise without issuing a second GPU IPC.
    const first = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    expect(first).toBe(adapterA);
    expect(calls).toEqual(['high-performance']);
    expect(gpu.requestAdapter).toBe(origFn);

    // Subsequent calls go directly through the restored original requestAdapter.
    const second = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    expect(second).toBe(adapterB);
    expect(calls).toEqual(['high-performance', 'high-performance']);
  });

  it('restores original requestAdapter before fallback when non-high-performance options are passed or canceled', async () => {
    const fallbackAdapter = { id: 'fallback' };
    const gpu = {
      requestAdapter: vi.fn(
        async (_opts?: { readonly powerPreference?: string }) => fallbackAdapter,
      ),
    };
    const origFn = gpu.requestAdapter;

    const cancel = prewarmGpuAdapter(gpu);
    cancel();
    expect(gpu.requestAdapter).toBe(origFn);

    prewarmGpuAdapter(gpu);
    const lowPower = await gpu.requestAdapter({ powerPreference: 'low-power' });
    expect(lowPower).toBe(fallbackAdapter);
    expect(gpu.requestAdapter).toBe(origFn);
  });

  it('starts loadBoot and adapter prewarm immediately on eval and deduplicates per worker scope', async () => {
    const scope = {};
    const requestAdapter = vi.fn(async () => ({ id: 'warm-adapter' }));
    const gpu = { requestAdapter };
    const loadBoot = vi.fn(async () => ({ ok: true }));

    const handle1 = prewarmRenderWorker(scope, loadBoot, { gpu });
    const handle2 = prewarmRenderWorker(scope, loadBoot, { gpu });

    expect(handle2).toBe(handle1);
    expect(loadBoot).toHaveBeenCalledTimes(1);
    expect(requestAdapter).toHaveBeenCalledTimes(1);
    await expect(handle1.loadBoot()).resolves.toEqual({ ok: true });
    expect(loadBoot).toHaveBeenCalledTimes(1);
  });

  it('skips loadBoot and adapter prewarm when already stopped and handles non-configurable hosts safely', () => {
    const scope = {};
    const gpu = {};
    Object.defineProperty(gpu, 'requestAdapter', {
      value: vi.fn(async () => null),
      configurable: false,
      writable: false,
    });
    expect(() =>
      prewarmGpuAdapter(gpu as unknown as { requestAdapter(): Promise<unknown> }),
    ).not.toThrow();

    const loadBoot = vi.fn(async () => ({ ok: true }));
    prewarmRenderWorker(scope, loadBoot, {
      isStopped: () => true,
      gpu: gpu as unknown as { requestAdapter(): Promise<unknown> },
    });
    expect(loadBoot).not.toHaveBeenCalled();
  });
});
