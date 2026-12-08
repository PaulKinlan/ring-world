import { describe, expect, it, vi } from 'vitest';
import type { PostToneMapHook } from '../frame/tonemap.ts';
import { skyPresetById } from '../sky/presets.ts';
import { PASS_ORDER_POST, POST_GPU_BUDGET_MS } from './contract-mirror.ts';
import { createPostPass, flag, PostPass, runPostToneMapHooks } from './pass.ts';

describe('PostPass contract and hook ordering', () => {
  it('registers behind flag "render-post" at PASS_ORDER.post = 850', () => {
    expect(flag).toBe('render-post');
    const pass = createPostPass();
    expect(pass).toBeInstanceOf(PostPass);
    expect(pass.name).toBe('post');
    expect(pass.order).toBe(850);
    expect(pass.order).toBe(PASS_ORDER_POST);
    expect(POST_GPU_BUDGET_MS).toEqual({ laptop: 0.3, hero: 0.25 });
  });

  it('derives star white balance from RingSpec when setRing is called', () => {
    const pass = createPostPass();
    const base = skyPresetById('tuned').spec;
    pass.setRing(base);
    expect(pass.resolvedWhiteBalance[0]).toBeCloseTo(1, 5);
    expect(pass.resolvedWhiteBalance[1]).toBeCloseTo(1, 5);
    expect(pass.resolvedWhiteBalance[2]).toBeCloseTo(1, 5);

    pass.setRing({
      ...base,
      star: { ...base.star, starClass: 'red', colorRGB: [1.0, 0.522, 0.195] },
    });
    expect(pass.resolvedWhiteBalance[2]).toBeGreaterThan(pass.resolvedWhiteBalance[0]);
  });

  it('invokes local and context post-tone-map (flash-limit) hooks in registration order and supports removal', () => {
    const order: string[] = [];
    const encoder = {} as GPUCommandEncoder;
    const view = {} as GPUTextureView;
    const texture = {} as GPUTexture;

    const h1: PostToneMapHook = vi.fn((e, v, t) => {
      expect(e).toBe(encoder);
      expect(v).toBe(view);
      expect(t).toBe(texture);
      order.push('local-1');
    });
    const h2: PostToneMapHook = vi.fn(() => {
      order.push('local-2');
    });
    const ctxHook: PostToneMapHook = vi.fn(() => {
      order.push('ctx-flash-limit');
    });

    const pass = createPostPass();
    const remove1 = pass.addPostToneMapHook(h1);
    pass.addPostToneMapHook(h2);
    remove1();

    runPostToneMapHooks([h1], [ctxHook], encoder, view, texture);
    expect(order).toEqual(['local-1', 'ctx-flash-limit']);
    pass.destroy();
  });
});
