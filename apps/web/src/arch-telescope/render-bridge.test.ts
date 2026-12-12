// Node tests for the arch telescope render bridge (`web-arch-telescope`, #4932).
import type { RenderPass, RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { resolveBridgePathForPortMessage } from '../workers/render-bridges-lazy.ts';
import {
  attachRenderBridge,
  createArchTelescopeSender,
  sanitizeTelescopeDir,
  sanitizeTelescopePatch,
  TELESCOPE_BRIDGE_PATCH_SIZE,
} from './render-bridge.ts';

const N = TELESCOPE_BRIDGE_PATCH_SIZE * TELESCOPE_BRIDGE_PATCH_SIZE;
const patch = () => ({
  tilesAround0: 1000,
  stepM: 8,
  origin: { ts0: 3, s: 0, u: -512 },
  heights: new Float32Array(N),
  albedo: new Uint8Array(N * 4),
  cloud: new Uint8Array(N),
  cover: new Uint8Array(N),
});

function wire() {
  const listeners: ((e: MessageEvent) => void)[] = [];
  const scope = {
    addEventListener: (_t: string, fn: (e: MessageEvent) => void) => void listeners.push(fn),
  };
  const hooks = attachRenderBridge(scope as never, {});
  const channel = new MessageChannel();
  for (const fn of listeners) {
    fn({ data: { __arcwardArchTelescopePort: true, port: channel.port2 } } as MessageEvent);
  }
  const pass = { name: 'arch-telescope', setView: vi.fn() };
  const sender = createArchTelescopeSender(channel.port1);
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { hooks, pass, sender, settle, close: () => channel.port1.close() };
}

const RING = {} as RingSpec;

describe('arch telescope render bridge', () => {
  it('carries the aim and zoom, then the patch, from the page to the pass', async () => {
    const w = wire();
    w.hooks.onPasses?.([w.pass as unknown as RenderPass], RING);
    w.sender.view('ring-a', [0, 0, 2], 40);
    await w.settle();
    expect(w.pass.setView).toHaveBeenLastCalledWith({ dir: [0, 0, 1], zoom: 40, patch: null });
    w.sender.patch('ring-a', patch());
    await w.settle();
    const first = w.pass.setView.mock.lastCall?.[0];
    expect(first.patch.stepM).toBe(8);
    expect(first.patch.heights).toBeInstanceOf(Float32Array);
    // A new aim keeps the very same patch object, so the pass uploads it once.
    w.sender.view('ring-a', [1, 0, 1], 50);
    await w.settle();
    expect(w.pass.setView.mock.lastCall?.[0].patch).toBe(first.patch);
    w.close();
  });

  it('lowering the telescope closes the pass', async () => {
    const w = wire();
    w.hooks.onPasses?.([w.pass as unknown as RenderPass], RING);
    w.sender.view('ring-a', [0, 0, 1], 8);
    w.sender.lower();
    await w.settle();
    expect(w.pass.setView).toHaveBeenLastCalledWith(null);
    w.close();
  });

  it('replays the latest view when the passes are rebuilt', async () => {
    const w = wire();
    w.sender.view('ring-a', [0, 0, 1], 8);
    await w.settle();
    w.hooks.onPasses?.([w.pass as unknown as RenderPass], RING);
    expect(w.pass.setView).toHaveBeenLastCalledWith({ dir: [0, 0, 1], zoom: 8, patch: null });
    w.close();
  });

  it('does not draw a patch that belongs to another ring than the view', async () => {
    const w = wire();
    w.hooks.onPasses?.([w.pass as unknown as RenderPass], RING);
    w.sender.patch('ring-a', patch());
    w.sender.view('ring-b', [0, 0, 1], 8);
    await w.settle();
    expect(w.pass.setView.mock.lastCall?.[0].patch).toBeNull();
    w.close();
  });

  it('is the bridge the render worker loads for the telescope port', () => {
    const channel = new MessageChannel();
    expect(
      resolveBridgePathForPortMessage({ __arcwardArchTelescopePort: true, port: channel.port2 }),
    ).toBe('../arch-telescope/render-bridge.ts');
    channel.port1.close();
    channel.port2.close();
  });

  it('refuses malformed aims and patches', () => {
    expect(sanitizeTelescopeDir([0, 0, 0])).toBeNull();
    expect(sanitizeTelescopeDir([1, Number.NaN, 0])).toBeNull();
    expect(sanitizeTelescopeDir('up')).toBeNull();
    expect(sanitizeTelescopeDir([0, 3, 4])).toEqual([0, 0.6, 0.8]);
    expect(sanitizeTelescopePatch(null)).toBeNull();
    expect(sanitizeTelescopePatch({ ...patch(), heights: new Float32Array(4) })).toBeNull();
    expect(sanitizeTelescopePatch({ ...patch(), stepM: 0 })).toBeNull();
    expect(sanitizeTelescopePatch({ ...patch(), origin: { ts0: 1, s: 'x', u: 0 } })).toBeNull();
    expect(sanitizeTelescopePatch(patch())).not.toBeNull();
  });

  it('passes a 256 picture through whole and refuses other sizes', () => {
    const big = 256 * 256;
    const p256 = {
      ...patch(),
      size: 256,
      heights: new Float32Array(big),
      albedo: new Uint8Array(big * 4),
      cloud: new Uint8Array(big),
      cover: new Uint8Array(big),
    };
    expect(sanitizeTelescopePatch(p256)?.size).toBe(256);
    expect(sanitizeTelescopePatch({ ...patch(), size: 128 })?.size).toBe(128);
    expect(sanitizeTelescopePatch({ ...p256, size: 128 })).toBeNull();
    expect(sanitizeTelescopePatch({ ...p256, size: 200 })).toBeNull();
  });
});
