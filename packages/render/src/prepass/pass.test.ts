import { PASS_ORDER, type PrepassKind, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  type FrameHookPass,
  type HifiFrameContext,
  prepassCanEncode,
} from '../frame/hifi-hooks.ts';
import { PrepassPass, WATER_PREPASS_HALF_RES_MIN_WIDTH } from './pass.ts';

function makeContext(passes: FrameHookPass[]): {
  ctx: HifiFrameContext;
  begunPasses: string[];
} {
  const begunPasses: string[] = [];
  const passEncoder = { end: vi.fn() } as unknown as GPURenderPassEncoder;
  const encoder = {
    beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
      begunPasses.push(desc.label ?? 'unnamed');
      return passEncoder;
    }),
  } as unknown as GPUCommandEncoder;
  const view = {} as GPUTextureView;
  const ctx = {
    encoder,
    depthView: view,
    passes,
    targets: {
      views: {
        normalRoughness: view,
        motion: view,
        waterDepth: view,
        waterSurface: view,
      },
    },
  } as unknown as HifiFrameContext;
  return { ctx, begunPasses };
}

function makePass(opts: {
  name: string;
  order: number;
  prepassKind?: PrepassKind;
  prepassHasDiscard?: boolean;
  prepassOpaque?: boolean;
  prepassBackground?: boolean;
  hasPrepassWork?: () => boolean;
  events: string[];
}): FrameHookPass {
  const p: FrameHookPass = {
    name: opts.name,
    order: opts.order,
    ...(opts.prepassKind ? { prepassKind: opts.prepassKind } : {}),
    ...(opts.prepassHasDiscard ? { prepassHasDiscard: true } : {}),
    ...(opts.prepassBackground ? { prepassBackground: true } : {}),
    init: async () => {},
    setRing: () => {},
    preparePrepass: () => {
      opts.events.push(`prepare:${opts.name}`);
    },
    ...(opts.prepassOpaque
      ? {
          prepassOpaque: () => {
            opts.events.push(`prepassOpaque:${opts.name}`);
          },
        }
      : {}),
    prepass: () => {
      opts.events.push(`prepass:${opts.name}`);
    },
    encode: () => {},
    destroy: () => {},
  };
  if (opts.hasPrepassWork) {
    Object.defineProperty(p, 'hasPrepassWork', {
      get: opts.hasPrepassWork,
    });
  }
  return p;
}

describe('PrepassPass scheduling and dry-water guard (#794)', () => {
  it('draws non-discard foreground before terrain, discard passes next, and background passes last for TBDR HSR/Hi-Z', () => {
    const events: string[] = [];
    const prepass = new PrepassPass();
    const terrain = makePass({ name: 'terrain', order: PASS_ORDER.terrain, events });
    const digging = makePass({ name: 'digging', order: PASS_ORDER.terrain + 5, events });
    const skirt = makePass({
      name: 'horizon-skirt',
      order: PASS_ORDER.terrain + 10,
      prepassBackground: true,
      events,
    });
    const trees = makePass({
      name: 'trees',
      order: PASS_ORDER.trees,
      prepassHasDiscard: true,
      prepassOpaque: true,
      events,
    });
    const groundcover = makePass({ name: 'groundcover', order: PASS_ORDER.groundcover, events });

    const { ctx, begunPasses } = makeContext([
      prepass,
      terrain,
      digging,
      skirt,
      trees,
      groundcover,
    ]);
    prepass.encode(ctx);

    expect(begunPasses).toEqual(['prepass.opaque']);
    expect(events).toEqual([
      'prepare:terrain',
      'prepare:digging',
      'prepare:horizon-skirt',
      'prepare:trees',
      'prepare:groundcover',
      'prepass:groundcover',
      'prepassOpaque:trees',
      'prepass:digging',
      'prepass:terrain',
      'prepass:trees',
      'prepass:horizon-skirt',
    ]);
    expect(prepass.stats).toEqual({ opaqueDrawers: 5, waterDrawers: 0 });
  });

  it('skips prepass.waterSurface when water has no wet draws, and clears once when water disappears', () => {
    const events: string[] = [];
    let wet = false;
    const prepass = new PrepassPass();
    const terrain = makePass({ name: 'terrain', order: PASS_ORDER.terrain, events });
    const water = makePass({
      name: 'water',
      order: PASS_ORDER.water,
      prepassKind: 'waterSurface',
      hasPrepassWork: () => wet,
      events,
    });

    // Frame 1 (dry): prepass.waterSurface is never opened.
    const f1 = makeContext([prepass, terrain, water]);
    prepass.encode(f1.ctx);
    expect(f1.begunPasses).toEqual(['prepass.opaque']);
    expect(prepass.stats).toEqual({ opaqueDrawers: 1, waterDrawers: 0 });

    // Frame 2 (wet): prepass.waterSurface opens and draws water.
    wet = true;
    events.length = 0;
    const f2 = makeContext([prepass, terrain, water]);
    prepass.encode(f2.ctx);
    expect(f2.begunPasses).toEqual(['prepass.opaque', 'prepass.waterSurface']);
    expect(events).toContain('prepass:water');
    expect(prepass.stats).toEqual({ opaqueDrawers: 1, waterDrawers: 1 });

    // Frame 3 (dry again): prepass.waterSurface opens once to clear stale water flags without drawing.
    wet = false;
    events.length = 0;
    const f3 = makeContext([prepass, terrain, water]);
    prepass.encode(f3.ctx);
    expect(f3.begunPasses).toEqual(['prepass.opaque', 'prepass.waterSurface']);
    expect(events).not.toContain('prepass:water');
    expect(prepass.stats).toEqual({ opaqueDrawers: 1, waterDrawers: 0 });

    // Frame 4 (still dry): prepass.waterSurface is skipped again.
    const f4 = makeContext([prepass, terrain, water]);
    prepass.encode(f4.ctx);
    expect(f4.begunPasses).toEqual(['prepass.opaque']);
  });

  it('turns encode() into a no-op after destroy() and revives cleanly on init() (#977)', async () => {
    const events: string[] = [];
    const prepass = new PrepassPass();
    const terrain = makePass({ name: 'terrain', order: PASS_ORDER.terrain, events });

    prepass.destroy();
    const f1 = makeContext([prepass, terrain]);
    prepass.encode(f1.ctx);
    expect(f1.begunPasses).toEqual([]);
    expect(events).toEqual([]);
    expect(f1.ctx.prepassRan).toBeUndefined();

    // Re-init revives the pass cleanly.
    await prepass.init({} as GPUDevice, {} as never);
    const f2 = makeContext([prepass, terrain]);
    prepass.encode(f2.ctx);
    expect(f2.begunPasses).toEqual(['prepass.opaque']);
    expect(f2.ctx.prepassRan).toBe(true);
  });

  it('clears all 6 reusable attachment view references on exit and throw (#1418)', async () => {
    const prepass = new PrepassPass();
    await prepass.init({} as GPUDevice, {} as never);

    const descs = new Map<string, GPURenderPassDescriptor>();
    let ends = 0;
    const makeTrackedCtx = (passes: FrameHookPass[]): HifiFrameContext => {
      const view = { tag: 'live-view' } as unknown as GPUTextureView;
      return {
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            descs.set(desc.label ?? 'unnamed', desc);
            return {
              end() {
                ends++;
              },
            } as unknown as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
        depthView: view,
        passes,
        targets: {
          views: {
            normalRoughness: view,
            motion: view,
            waterDepth: view,
            waterSurface: view,
          },
        },
      } as unknown as HifiFrameContext;
    };

    const events: string[] = [];
    const terrain = makePass({ name: 'terrain', order: PASS_ORDER.terrain, events });
    const water = makePass({
      name: 'water',
      order: PASS_ORDER.water,
      prepassKind: 'waterSurface',
      events,
    });

    // 1. Normal encode clears all 6 attachment views (opaque + waterSurface) on exit.
    prepass.encode(makeTrackedCtx([prepass, terrain, water]));
    expect(ends).toBe(2);
    const opaqueDesc = descs.get('prepass.opaque');
    const waterDesc = descs.get('prepass.waterSurface');
    for (const att of Array.from(opaqueDesc?.colorAttachments ?? [])) {
      expect(att?.view).toBeUndefined();
    }
    expect(opaqueDesc?.depthStencilAttachment?.view).toBeUndefined();
    for (const att of Array.from(waterDesc?.colorAttachments ?? [])) {
      expect(att?.view).toBeUndefined();
    }
    expect(waterDesc?.depthStencilAttachment?.view).toBeUndefined();

    // 2. Throwing inside a waterSurface participant still ends pass and clears waterSurface views.
    const throwingWater: FrameHookPass = {
      name: 'throwing-water',
      order: PASS_ORDER.water,
      prepassKind: 'waterSurface',
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      prepass: () => {
        throw new Error('simulated water prepass error');
      },
      destroy: () => {},
    };
    expect(() => prepass.encode(makeTrackedCtx([prepass, terrain, throwingWater]))).toThrow(
      /simulated water prepass error/,
    );
    expect(ends).toBe(4);
    for (const att of Array.from(waterDesc?.colorAttachments ?? [])) {
      expect(att?.view).toBeUndefined();
    }
    expect(waterDesc?.depthStencilAttachment?.view).toBeUndefined();

    // 3. Throwing inside an opaque participant still ends pass and clears opaque views.
    const throwingOpaque: FrameHookPass = {
      name: 'throwing-opaque',
      order: PASS_ORDER.terrain,
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      prepass: () => {
        throw new Error('simulated opaque prepass error');
      },
      destroy: () => {},
    };
    expect(() => prepass.encode(makeTrackedCtx([prepass, throwingOpaque]))).toThrow(
      /simulated opaque prepass error/,
    );
    expect(ends).toBe(5);
    for (const att of Array.from(opaqueDesc?.colorAttachments ?? [])) {
      expect(att?.view).toBeUndefined();
    }
    expect(opaqueDesc?.depthStencilAttachment?.view).toBeUndefined();
  });

  it('clears all 6 views on beginRenderPass throw, retries dry water clear after throw, and guards missing depthView (#1627)', async () => {
    const prepass = new PrepassPass();
    await prepass.init({} as GPUDevice, {} as never);

    const events: string[] = [];
    const terrain = makePass({ name: 'terrain', order: PASS_ORDER.terrain, events });
    let wet = true;
    const water = makePass({
      name: 'water',
      order: PASS_ORDER.water,
      prepassKind: 'waterSurface',
      hasPrepassWork: () => wet,
      events,
    });

    // 1. Throwing inside beginRenderPass for prepass.opaque still clears all 3 opaque attachment views.
    let opaqueDesc: GPURenderPassDescriptor | undefined;
    const view = { tag: 'throw-view' } as unknown as GPUTextureView;
    expect(() =>
      prepass.encode({
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            opaqueDesc = desc;
            throw new Error('simulated opaque beginRenderPass throw');
          },
        } as unknown as GPUCommandEncoder,
        depthView: view,
        passes: [prepass, terrain],
        targets: {
          views: {
            normalRoughness: view,
            motion: view,
            waterDepth: view,
            waterSurface: view,
          },
        },
      } as unknown as HifiFrameContext),
    ).toThrow(/simulated opaque beginRenderPass throw/);
    for (const att of Array.from(opaqueDesc?.colorAttachments ?? [])) {
      expect(att?.view).toBeUndefined();
    }
    expect(opaqueDesc?.depthStencilAttachment?.view).toBeUndefined();
    expect(prepass.stats).toEqual({ opaqueDrawers: 0, waterDrawers: 0 });

    // 2. Make waterSurface dirty on a wet frame, then throw on dry-clear beginRenderPass:
    //    all 3 water views must clear AND #waterSurfaceDirty must remain true so the next dry frame retries!
    const wetFrame = makeContext([prepass, terrain, water]);
    prepass.encode(wetFrame.ctx);
    expect(wetFrame.begunPasses).toEqual(['prepass.opaque', 'prepass.waterSurface']);

    wet = false;
    let waterDesc: GPURenderPassDescriptor | undefined;
    expect(() =>
      prepass.encode({
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            if (desc.label === 'prepass.waterSurface') {
              waterDesc = desc;
              throw new Error('simulated water beginRenderPass throw');
            }
            return { end() {} } as unknown as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
        depthView: view,
        passes: [prepass, terrain, water],
        targets: {
          views: {
            normalRoughness: view,
            motion: view,
            waterDepth: view,
            waterSurface: view,
          },
        },
      } as unknown as HifiFrameContext),
    ).toThrow(/simulated water beginRenderPass throw/);
    for (const att of Array.from(waterDesc?.colorAttachments ?? [])) {
      expect(att?.view).toBeUndefined();
    }
    expect(waterDesc?.depthStencilAttachment?.view).toBeUndefined();

    // Next dry frame MUST still open prepass.waterSurface to finish clearing stale flags!
    const retryFrame = makeContext([prepass, terrain, water]);
    prepass.encode(retryFrame.ctx);
    expect(retryFrame.begunPasses).toEqual(['prepass.opaque', 'prepass.waterSurface']);

    // Following dry frame skips prepass.waterSurface now that clear succeeded.
    const cleanFrame = makeContext([prepass, terrain, water]);
    prepass.encode(cleanFrame.ctx);
    expect(cleanFrame.begunPasses).toEqual(['prepass.opaque']);

    // 3. Missing ctx.depthView skips cleanly and resets stats to 0.
    const noDepth = makeContext([prepass, terrain]);
    (noDepth.ctx as unknown as { depthView: GPUTextureView | undefined }).depthView = undefined;
    prepass.encode(noDepth.ctx);
    expect(noDepth.begunPasses).toEqual([]);
    expect(prepass.stats).toEqual({ opaqueDrawers: 0, waterDrawers: 0 });
  });

  it('omits depthStencilAttachment on dry waterSurface transition clear and reads hasPrepassWork once per pass', async () => {
    const prepass = new PrepassPass();
    await prepass.init({} as GPUDevice, {} as RingSpec);
    let wet = true;
    let getterReads = 0;
    const terrain = makePass({ name: 'terrain', order: PASS_ORDER.terrain, events: [] });
    const water: FrameHookPass = {
      name: 'water',
      order: PASS_ORDER.water,
      prepassKind: 'waterSurface',
      get hasPrepassWork(): boolean {
        getterReads++;
        return wet;
      },
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      prepass: () => {},
      destroy: () => {},
    };
    const capturedDescs = new Map<string, GPURenderPassDescriptor>();
    const makeCtx = () => {
      capturedDescs.clear();
      const view = { label: 'mock-view' } as unknown as GPUTextureView;
      return {
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            if (desc.label) capturedDescs.set(desc.label, desc);
            return { end() {} } as unknown as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
        depthView: view,
        passes: [prepass, terrain, water],
        targets: {
          views: {
            normalRoughness: view,
            motion: view,
            waterDepth: view,
            waterSurface: view,
          },
        },
      } as unknown as HifiFrameContext;
    };

    // Wet frame binds depthReadOnly stencil and queries hasPrepassWork exactly once.
    prepass.encode(makeCtx());
    expect(getterReads).toBe(1);
    expect(capturedDescs.get('prepass.waterSurface')?.depthStencilAttachment).toBeDefined();
    expect(capturedDescs.get('prepass.waterSurface')?.depthStencilAttachment?.view).toBeUndefined();

    // Wet -> dry transition clear omits depthStencilAttachment completely.
    wet = false;
    prepass.encode(makeCtx());
    expect(getterReads).toBe(2);
    expect(capturedDescs.has('prepass.waterSurface')).toBe(true);
    expect(capturedDescs.get('prepass.waterSurface')?.depthStencilAttachment).toBeUndefined();
    for (const att of Array.from(
      capturedDescs.get('prepass.waterSurface')?.colorAttachments ?? [],
    )) {
      expect(att?.view).toBeUndefined();
    }
  });

  it('skips preparePrepass when encoder is invalid and preserves opaqueDrawer count if water throws (#794)', () => {
    const prepass = new PrepassPass();
    const prepareSpy = vi.fn();
    const terrain: FrameHookPass = {
      name: 'terrain',
      order: PASS_ORDER.terrain,
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      preparePrepass: prepareSpy,
      prepass: () => {},
      destroy: () => {},
    };
    const view = {} as GPUTextureView;

    prepass.encode({
      encoder: {} as GPUCommandEncoder,
      depthView: view,
      passes: [prepass, terrain],
      targets: {
        views: {
          normalRoughness: view,
          motion: view,
        },
      },
    } as unknown as HifiFrameContext);
    expect(prepareSpy).not.toHaveBeenCalled();

    const throwingWater: FrameHookPass = {
      name: 'water',
      order: PASS_ORDER.water,
      prepassKind: 'waterSurface',
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      prepass: () => {
        throw new Error('water boom');
      },
      destroy: () => {},
    };
    const { ctx } = makeContext([prepass, terrain, throwingWater]);
    expect(() => prepass.encode(ctx)).toThrow('water boom');
    expect(prepareSpy).toHaveBeenCalledTimes(1);
    expect(prepass.stats.opaqueDrawers).toBe(1);
    expect(prepass.stats.waterDrawers).toBe(0);
    prepass.destroy();
  });

  it('skips preparePrepass hooks the Renderer already ran this frame, but still runs them standalone or on a stale stamp (#4730)', () => {
    const events: string[] = [];
    const prepass = new PrepassPass();
    const terrain = makePass({ name: 'terrain', order: PASS_ORDER.terrain, events });
    const groundcover = makePass({ name: 'groundcover', order: PASS_ORDER.groundcover, events });
    const { ctx, begunPasses } = makeContext([prepass, terrain, groundcover]);

    // 1. Renderer stamped this frame: hooks are not re-run, draws still happen in phase order.
    ctx.frameSeq = 7;
    ctx.prepassPreparedSeq = 7;
    prepass.encode(ctx);
    expect(events).toEqual(['prepass:groundcover', 'prepass:terrain']);
    expect(begunPasses).toEqual(['prepass.opaque']);

    // 2. Stale stamp from an earlier frame: hooks run again exactly once each.
    events.length = 0;
    ctx.frameSeq = 8;
    prepass.encode(ctx);
    expect(events).toEqual([
      'prepare:terrain',
      'prepare:groundcover',
      'prepass:groundcover',
      'prepass:terrain',
    ]);

    // 3. Standalone (workbench/test) with no frameSeq: hooks run as before.
    events.length = 0;
    ctx.frameSeq = undefined;
    ctx.prepassPreparedSeq = undefined;
    prepass.encode(ctx);
    expect(events.filter((e) => e.startsWith('prepare:'))).toEqual([
      'prepare:terrain',
      'prepare:groundcover',
    ]);
    prepass.destroy();
  });

  it('prepassCanEncode mirrors the encode() preconditions (#4730)', () => {
    const view = {} as GPUTextureView;
    const { ctx } = makeContext([]);
    expect(prepassCanEncode(ctx)).toBe(true);
    expect(prepassCanEncode({ ...ctx, depthView: undefined } as unknown as HifiFrameContext)).toBe(
      false,
    );
    expect(
      prepassCanEncode({ ...ctx, encoder: {} as GPUCommandEncoder } as unknown as HifiFrameContext),
    ).toBe(false);
    expect(
      prepassCanEncode({
        ...ctx,
        targets: { views: { normalRoughness: view } },
      } as unknown as HifiFrameContext),
    ).toBe(false);
    expect(prepassCanEncode({ ...ctx, targets: undefined } as unknown as HifiFrameContext)).toBe(
      false,
    );
  });

  it('routes prepass.waterSurface into half-res depthless targets >= 640px once water drawers are ready (#4722)', async () => {
    const prepass = new PrepassPass();
    expect(prepass.supportsHalfWaterPrepass).toBe(false);

    interface TexRec {
      label: string;
      width: number;
      height: number;
      format: GPUTextureFormat;
      view: GPUTextureView;
      destroyed: boolean;
    }
    const createdTex: TexRec[] = [];
    const device = {
      createTexture(desc: GPUTextureDescriptor) {
        const size = desc.size as GPUExtent3DDictStrict;
        const rec: TexRec = {
          label: desc.label ?? '',
          width: size.width,
          height: size.height ?? 1,
          format: desc.format,
          view: { tag: `${desc.label}:${size.width}x${size.height}` } as unknown as GPUTextureView,
          destroyed: false,
        };
        createdTex.push(rec);
        return {
          createView: () => rec.view,
          destroy: () => {
            rec.destroyed = true;
          },
        } as unknown as GPUTexture;
      },
    } as unknown as GPUDevice;

    await prepass.init(device, {} as never);
    expect(prepass.supportsHalfWaterPrepass).toBe(true);

    let wet = true;
    let halfReady = false;
    const prepassDrawn: Array<{ halfRes: boolean | undefined }> = [];
    const water: FrameHookPass = {
      name: 'water',
      order: PASS_ORDER.water,
      prepassKind: 'waterSurface',
      get hasPrepassWork() {
        return wet;
      },
      get prepassHalfResReady() {
        return halfReady;
      },
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      prepass: (ctx) => {
        prepassDrawn.push({ halfRes: (ctx as HifiFrameContext).waterPrepassHalfRes });
      },
      destroy: () => {},
    };

    const fullView = { tag: 'full' } as unknown as GPUTextureView;
    const captured: Array<{
      label: string | undefined;
      depthAttachment: unknown;
      viewport: unknown[];
    }> = [];
    const runFrame = (iw: number, ih: number) => {
      captured.length = 0;
      const ctx = {
        encoder: {
          beginRenderPass(desc: GPURenderPassDescriptor) {
            const vp: unknown[] = [];
            captured.push({
              label: desc.label,
              depthAttachment: desc.depthStencilAttachment,
              viewport: vp,
            });
            return {
              setViewport: (...args: unknown[]) => vp.push(args),
              setScissorRect: () => {},
              end: () => {},
            } as unknown as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
        depthView: fullView,
        width: iw,
        height: ih,
        passes: [prepass, water],
        targets: {
          internalWidth: iw,
          internalHeight: ih,
          views: {
            normalRoughness: fullView,
            motion: fullView,
            waterDepth: fullView,
            waterSurface: fullView,
          },
        },
      } as unknown as HifiFrameContext;
      prepass.encode(ctx);
      return ctx;
    };

    // 1. < 640 px stays on full-res hardware depth with 0 half-res allocations.
    const cSmall = runFrame(320, 180);
    expect(createdTex).toHaveLength(0);
    expect(cSmall.waterPrepassHalfRes).toBe(false);
    expect(captured.find((c) => c.label === 'prepass.waterSurface')?.depthAttachment).toBeDefined();

    // 2. >= 640 px while half-res pipeline not yet compiled still stays safely on full-res.
    const cNotReady = runFrame(2429, 1518);
    expect(createdTex).toHaveLength(0);
    expect(cNotReady.waterPrepassHalfRes).toBe(false);

    // 3. Once water drawer signals prepassHalfResReady, allocates 1215x759 depthless targets.
    halfReady = true;
    const cHalf1 = runFrame(2429, 1518);
    expect(createdTex).toHaveLength(2);
    expect(createdTex.map((t) => [t.label, t.width, t.height, t.format])).toEqual([
      ['prepass.halfWaterDepth', 1215, 759, 'r32float'],
      ['prepass.halfWaterSurface', 1215, 759, 'rgba8unorm'],
    ]);
    const halfPass1 = captured.find((c) => c.label === 'prepass.waterSurface');
    expect(halfPass1?.depthAttachment).toBeUndefined();
    expect(halfPass1?.viewport).toEqual([[0, 0, 1215, 759, 0, 1]]);
    expect(cHalf1.waterPrepassHalfRes).toBe(true);
    expect(cHalf1.waterSurfaceWidth).toBe(1215);
    expect(cHalf1.waterSurfaceHeight).toBe(759);
    expect(cHalf1.waterDepthView).toBe(createdTex[0]?.view);
    expect(cHalf1.waterSurfaceView).toBe(createdTex[1]?.view);
    expect(prepassDrawn.at(-1)?.halfRes).toBe(true);

    // 4. Steady-state frame reuses cached 1215x759 textures with zero new allocations.
    runFrame(2429, 1518);
    expect(createdTex).toHaveLength(2);

    // 5. Wet -> dry transition clears half-res targets once without depthStencil, then skips.
    wet = false;
    const cDry1 = runFrame(2429, 1518);
    expect(cDry1.waterPrepassHalfRes).toBe(false);
    expect(cDry1.waterSurfaceView).toBeUndefined();
    expect(
      captured.filter((c) => c.label === 'prepass.waterSurface').map((c) => c.viewport),
    ).toEqual([[[0, 0, 1215, 759, 0, 1]], [[0, 0, 2429, 1518, 0, 1]]]);
    const cDry2 = runFrame(2429, 1518);
    expect(cDry2.waterPrepassHalfRes).toBe(false);
    expect(captured.some((c) => c.label === 'prepass.waterSurface')).toBe(false);

    // 6. Dropping below WATER_PREPASS_HALF_RES_MIN_WIDTH destroys half-res textures cleanly.
    wet = true;
    runFrame(WATER_PREPASS_HALF_RES_MIN_WIDTH - 1, 360);
    expect(createdTex.every((t) => t.destroyed)).toBe(true);

    // 7. Re-allocating and calling destroy() releases half-res textures and disables support flag.
    runFrame(1280, 720);
    expect(createdTex).toHaveLength(4);
    expect(createdTex.slice(2).every((t) => !t.destroyed)).toBe(true);
    prepass.destroy();
    expect(prepass.supportsHalfWaterPrepass).toBe(false);
    expect(createdTex.every((t) => t.destroyed)).toBe(true);
  });
});
