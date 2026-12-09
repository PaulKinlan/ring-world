// Unit tests for SceneCopyPass (#1392): copy extents, finite guards, and unconditional
// release of transient GPUTexture references across frames and on throw.
import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import factory, { SceneCopyPass } from './pass.ts';

function fakeTexture(label: string, width: number, height: number): GPUTexture {
  return { label, width, height } as unknown as GPUTexture;
}

describe('SceneCopyPass (#1392)', () => {
  it('copies color and matching depth textures and clears cached texture refs on exit and throw', () => {
    const pass = factory();
    expect(pass).toBeInstanceOf(SceneCopyPass);
    expect(pass.order).toBe(PASS_ORDER.sceneCopy);

    const copies: Array<{
      src: GPUTexelCopyTextureInfo;
      dst: GPUTexelCopyTextureInfo;
      extent: { width: number; height: number };
    }> = [];
    let throwOnCall = 0;
    let callCount = 0;

    const encoder = {
      copyTextureToTexture(
        src: GPUTexelCopyTextureInfo,
        dst: GPUTexelCopyTextureInfo,
        extent: GPUExtent3DDictStrict,
      ) {
        callCount++;
        copies.push({
          src,
          dst,
          extent: { width: extent.width, height: extent.height ?? 1 },
        });
        if (throwOnCall > 0 && callCount === throwOnCall) {
          throw new Error('simulated copy failure');
        }
      },
    } as unknown as GPUCommandEncoder;

    const srcColor = fakeTexture('scene.color', 320, 180);
    const dstColor = fakeTexture('hifi.sceneCopy', 256, 180);
    const srcDepth = fakeTexture('scene.depth', 256, 180);
    const dstDepth = fakeTexture('hifi.depthCopy', 256, 180);

    const makeCtx = (overrides?: Partial<NonNullable<HifiFrameContext['targets']>>) =>
      ({
        encoder,
        targets: {
          sceneColorTexture: srcColor,
          sceneDepthTexture: srcDepth,
          depthCopyTexture: dstDepth,
          textures: { sceneCopy: dstColor },
          views: {},
          internalWidth: 256,
          internalHeight: 180,
          outputWidth: 512,
          outputHeight: 360,
          requestDepthCopy: () => {},
          ...overrides,
        },
      }) as unknown as HifiFrameContext;

    // 1. Copies clamped min(src, dst) color extent and matching depth extent, then clears refs.
    pass.encode(makeCtx());
    expect(copies).toHaveLength(2);
    expect(copies[0]?.extent).toEqual({ width: 256, height: 180 });
    expect(copies[1]?.extent).toEqual({ width: 256, height: 180 });
    expect(copies[0]?.src.texture).toBeUndefined();
    expect(copies[0]?.dst.texture).toBeUndefined();
    expect(copies[1]?.src.texture).toBeUndefined();
    expect(copies[1]?.dst.texture).toBeUndefined();

    // 2. Skips non-finite / zero / aliased textures cleanly without invoking copyTextureToTexture.
    pass.encode(makeCtx({ sceneColorTexture: fakeTexture('nan', Number.NaN, 100) }));
    pass.encode(makeCtx({ sceneColorTexture: dstColor }));
    expect(copies).toHaveLength(2);

    // 3. Skips mismatched or non-finite depth copies while still copying valid color.
    pass.encode(makeCtx({ depthCopyTexture: fakeTexture('mismatch', 128, 90) }));
    expect(copies).toHaveLength(3);
    expect(copies[2]?.src.texture).toBeUndefined();
    expect(copies[2]?.dst.texture).toBeUndefined();

    // 4. Clears transient color texture refs even if copyTextureToTexture throws.
    throwOnCall = callCount + 1;
    expect(() => pass.encode(makeCtx())).toThrow('simulated copy failure');
    expect(copies.at(-1)?.src.texture).toBeUndefined();
    expect(copies.at(-1)?.dst.texture).toBeUndefined();

    // 5. Clears transient depth texture refs even if the depth copy throws.
    throwOnCall = callCount + 2;
    expect(() => pass.encode(makeCtx())).toThrow('simulated copy failure');
    expect(copies.at(-1)?.src.texture).toBeUndefined();
    expect(copies.at(-1)?.dst.texture).toBeUndefined();

    // 6. Nullish targets.textures skips cleanly without throwing.
    throwOnCall = 0;
    expect(() =>
      pass.encode(
        makeCtx({
          textures: undefined as unknown as NonNullable<HifiFrameContext['targets']>['textures'],
        }),
      ),
    ).not.toThrow();

    pass.destroy();
  });
});
