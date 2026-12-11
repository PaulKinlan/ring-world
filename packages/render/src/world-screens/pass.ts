// Screens in the world (W4, design 44, `?flags=world-screens`, #4898).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`).
//
// Up to eight HTML pictures (`@arcward/ui` `WorldScreenTextureSource`) are drawn as emissive,
// lit, depth-tested quads with a thin bezel and a little glass reflection. They are opaque scene
// geometry: the shared opaque prepass gets their depth, normal and motion (so fog, reflections,
// AO and TAA treat them like any other surface), then `encode` draws the lit picture with a
// read-only depth test. Without the prepass (`render-hifi` off) `encode` writes depth itself.
// Far screens fade to a soft glow and then are not drawn at all; with no screens the pass makes
// no GPU calls.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type PrepassKind,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import mipsWgsl from './mips.wgsl?raw';
import {
  createWorldScreenPackScratch,
  hitWorldScreen,
  MAX_WORLD_SCREENS,
  packWorldScreensInto,
  WORLD_SCREENS_FLAG,
  WORLD_SCREENS_HEADER_VEC4S,
  WORLD_SCREENS_ITEM_VEC4S,
  WORLD_SCREENS_PASS_ORDER,
  WORLD_SCREENS_UNIFORM_BYTES,
  WORLD_SCREENS_UNIFORM_FLOATS,
  type WorldScreenHit,
  type WorldScreenInput,
  type WorldScreenPackScratch,
  type WorldScreenRay,
  worldScreenMipLevels,
  worldScreenTextureIsDirect,
} from './screens.ts';
import screensBodyWgsl from './world-screens.wgsl?raw';

const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;
const TEXTURE_USAGE_TEXTURE_BINDING = 0x04;
const TEXTURE_USAGE_RENDER_ATTACHMENT = 0x10;

/** Feature flag gating the pass (`?flags=world-screens`). */
export const flag = WORLD_SCREENS_FLAG;

/** Composed WGSL for the screen quads (lit, prepass). */
export const WORLD_SCREENS_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  OCTAHEDRAL_WGSL,
  screensBodyWgsl,
);

/** WGSL for the per-screen mip chain blits. */
export const WORLD_SCREENS_MIPS_WGSL = mipsWgsl;

/** Format of the pass-owned picture copies (filtered in linear light). */
export const WORLD_SCREEN_MIP_FORMAT: GPUTextureFormat = 'rgba8unorm-srgb';

export type WorldScreensSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'none-in-range'
  | 'zero-viewport';

/** Per-frame counters for tests, the workbench and budgets. */
export interface WorldScreensPassStats {
  /** Screens drawn in the last `encode`. */
  drawn: number;
  /** Draw calls issued in the last `encode` (one per screen). */
  drawCalls: number;
  /** Draw calls issued in the last `prepass`. */
  prepassDrawCalls: number;
  /** Mip chains rebuilt in the last frame. */
  mipRebuilds: number;
  /** Screens skipped because their texture cannot be sampled. */
  unusable: number;
  /** True when the last `encode` tested against prepass depth (read-only). */
  usedPrepassDepth: boolean;
  skipReason: WorldScreensSkipReason;
}

interface ScreenGpu {
  source: GPUTexture | null;
  version: number | undefined;
  hasVersion: boolean;
  /** Pass-owned mip chain, or null when the source is sampled directly. */
  mip: GPUTexture | null;
  view: GPUTextureView | null;
  mipW: number;
  mipH: number;
  bindGroup: GPUBindGroup | null;
  boundFrame: GPUBuffer | null;
  boundView: GPUTextureView | null;
  /** Frame stamp of the last mip rebuild (one rebuild per frame at most). */
  builtAt: number;
  seenAt: number;
}

async function createRenderPipelineCompat(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : device.createRenderPipeline(desc);
}

function safeDestroy(t: { destroy(): void } | null | undefined): void {
  try {
    t?.destroy();
  } catch {
    // Ignore lost-device destroy errors.
  }
}

export class WorldScreensPass implements RenderPass {
  readonly name = 'world-screens';
  readonly order = WORLD_SCREENS_PASS_ORDER;
  readonly prepassKind: PrepassKind = 'opaque';

  #initToken = 0;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #litPipeline: GPURenderPipeline | null = null;
  #litTestPipeline: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  #mipLayout: GPUBindGroupLayout | null = null;
  #mipCopyLinear: GPURenderPipeline | null = null;
  #mipCopyDecode: GPURenderPipeline | null = null;
  #mipDown: GPURenderPipeline | null = null;
  #sampler: GPUSampler | null = null;
  #blitSampler: GPUSampler | null = null;
  #paramsBuffer: GPUBuffer | null = null;

  #active = true;
  #screens: readonly WorldScreenInput[] = [];
  readonly #gpu = new Map<string, ScreenGpu>();
  readonly #uniforms = new Float32Array(WORLD_SCREENS_UNIFORM_FLOATS);
  readonly #lastUploaded = new Float32Array(WORLD_SCREENS_UNIFORM_FLOATS);
  #lastUploadedFloats = 0;
  readonly #scratch: WorldScreenPackScratch = createWorldScreenPackScratch();
  readonly #slotGpu: (ScreenGpu | null)[] = new Array(MAX_WORLD_SCREENS).fill(null);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  #frameStamp = 0;
  #packedCount = 0;
  #prepassDrew = false;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #roDepth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #rwDepth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #roDesc: GPURenderPassDescriptor = {
    label: 'world-screens',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#roDepth,
  };
  readonly #rwDesc: GPURenderPassDescriptor = {
    label: 'world-screens (depth write)',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#rwDepth,
  };

  readonly stats: WorldScreensPassStats = {
    drawn: 0,
    drawCalls: 0,
    prepassDrawCalls: 0,
    mipRebuilds: 0,
    unusable: 0,
    usedPrepassDepth: false,
    skipReason: 'uninitialized',
  };

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  /** The device the pass was initialised on (for owners creating screen textures). */
  get device(): GPUDevice | null {
    return this.#device;
  }

  /** The screens as last set. */
  get screens(): readonly WorldScreenInput[] {
    return this.#screens;
  }

  /**
   * Replaces the screens (`[]` makes the pass free). Mip chains of screens no longer listed are
   * released; a screen keeps its chain across calls while its `id`, texture and version match.
   */
  setScreens(screens: readonly WorldScreenInput[]): void {
    this.#screens = Array.isArray(screens) ? screens : [];
    if (this.#gpu.size === 0) return;
    for (const [id, g] of this.#gpu) {
      let listed = false;
      for (let i = 0; i < this.#screens.length; i++) {
        if (this.#screens[i]?.id === id) {
          listed = true;
          break;
        }
      }
      if (!listed) {
        safeDestroy(g.mip);
        this.#gpu.delete(id);
      }
    }
  }

  /** Nearest front-side picture hit by `ray` among the current screens (pure, CPU). */
  hitScreen(ray: WorldScreenRay, maxDistanceM?: number): WorldScreenHit | null {
    const ring = this.#ring;
    if (!ring) return null;
    return hitWorldScreen(ring, ray, this.#screens, maxDistanceM);
  }

  /** Read by `PrepassPass`: true only when there are screens to draw. */
  get hasPrepassWork(): boolean {
    return this.#active && this.#screens.length > 0 && this.#prepassPipeline !== null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    if (!device || typeof device !== 'object') {
      throw new TypeError('WorldScreensPass.init requires a GPUDevice');
    }
    const token = ++this.#initToken;
    this.#ring = ring;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'world-screens',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 2, visibility: SHADER_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 3, visibility: SHADER_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        ],
      });
      const mipLayout = device.createBindGroupLayout({
        label: 'world-screens mips',
        entries: [
          { binding: 0, visibility: SHADER_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: SHADER_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const mipPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [mipLayout] });
      const module = device.createShaderModule({
        label: 'world-screens',
        code: WORLD_SCREENS_SHADER_WGSL,
      });
      const mipModule = device.createShaderModule({
        label: 'world-screens mips',
        code: WORLD_SCREENS_MIPS_WGSL,
      });
      const primitive: GPUPrimitiveState = { topology: 'triangle-strip', cullMode: 'none' };
      const colorTargets: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT }];

      const lit = await createRenderPipelineCompat(device, {
        label: 'world-screens lit (depth write)',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: colorTargets },
        primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      });
      if (this.#initToken !== token) return;
      const litTest = await createRenderPipelineCompat(device, {
        label: 'world-screens lit (prepass depth)',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: colorTargets },
        primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      });
      if (this.#initToken !== token) return;
      const prepass = await createRenderPipelineCompat(device, {
        label: 'world-screens prepass',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vsPrepass' },
        fragment: {
          module,
          entryPoint: 'fsPrepass',
          targets: [
            { format: RENDER_TARGETS.normalRoughness.format },
            { format: RENDER_TARGETS.motion.format },
          ],
        },
        primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      });
      if (this.#initToken !== token) return;
      const mipTargets: GPUColorTargetState[] = [{ format: WORLD_SCREEN_MIP_FORMAT }];
      const mipPipe = (entryPoint: string, label: string) =>
        createRenderPipelineCompat(device, {
          label,
          layout: mipPipelineLayout,
          vertex: { module: mipModule, entryPoint: 'vsBlit' },
          fragment: { module: mipModule, entryPoint, targets: mipTargets },
          primitive: { topology: 'triangle-list' },
        });
      const copyLinear = await mipPipe('fsCopyLinear', 'world-screens mip copy');
      if (this.#initToken !== token) return;
      const copyDecode = await mipPipe('fsCopyDecode', 'world-screens mip copy (decode)');
      if (this.#initToken !== token) return;
      const down = await mipPipe('fsDown', 'world-screens mip down');
      if (this.#initToken !== token) return;

      const sampler = device.createSampler({
        label: 'world-screens',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        maxAnisotropy: 8,
      });
      const blitSampler = device.createSampler({
        label: 'world-screens mip blit',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      paramsBuffer = device.createBuffer({
        label: 'world-screens uniforms',
        size: WORLD_SCREENS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#mipLayout = mipLayout;
      this.#litPipeline = lit;
      this.#litTestPipeline = litTest;
      this.#prepassPipeline = prepass;
      this.#mipCopyLinear = copyLinear;
      this.#mipCopyDecode = copyDecode;
      this.#mipDown = down;
      this.#sampler = sampler;
      this.#blitSampler = blitSampler;
      this.#paramsBuffer = paramsBuffer;
      this.#lastUploadedFloats = 0;
      this.stats.skipReason = 'empty';
    } catch (err) {
      safeDestroy(paramsBuffer);
      this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  /** Packs the visible screens for this frame's view; returns the count. */
  #pack(ctx: FrameContext): number {
    const ring = this.#ring ?? ctx.ring;
    if (!ring || !ctx.view) return 0;
    this.#camPos.ts0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
    this.#camPos.s = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
    this.#camPos.u = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    this.#camPos.h = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const count = packWorldScreensInto(
      this.#uniforms,
      this.#scratch,
      ring,
      this.#camPos,
      this.#screens,
    );
    this.#packedCount = count;
    return count;
  }

  #upload(device: GPUDevice, buffer: GPUBuffer, count: number): void {
    const floats = (WORLD_SCREENS_HEADER_VEC4S + count * WORLD_SCREENS_ITEM_VEC4S) * 4;
    let changed = floats !== this.#lastUploadedFloats;
    if (!changed) {
      for (let i = 0; i < floats; i++) {
        if (this.#uniforms[i] !== this.#lastUploaded[i]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    device.queue.writeBuffer(buffer, 0, this.#uniforms, 0, floats);
    this.#lastUploaded.set(this.#uniforms.subarray(0, floats));
    this.#lastUploadedFloats = floats;
  }

  /** GPU state for the screen in each packed slot; null when its texture cannot be used. */
  #resolveSlots(count: number): void {
    const stamp = this.#frameStamp;
    let unusable = 0;
    for (let k = 0; k < MAX_WORLD_SCREENS; k++) this.#slotGpu[k] = null;
    for (let k = 0; k < count; k++) {
      const s = this.#screens[this.#scratch.slotInput[k] as number];
      if (!s) continue;
      const tex = s.texture;
      const usage = typeof tex?.usage === 'number' ? tex.usage : 0;
      if (!(usage & TEXTURE_USAGE_TEXTURE_BINDING) || !(tex.width >= 1) || !(tex.height >= 1)) {
        unusable++;
        continue;
      }
      let g = this.#gpu.get(s.id);
      if (!g) {
        g = {
          source: null,
          version: undefined,
          hasVersion: false,
          mip: null,
          view: null,
          mipW: 0,
          mipH: 0,
          bindGroup: null,
          boundFrame: null,
          boundView: null,
          builtAt: -1,
          seenAt: stamp,
        };
        this.#gpu.set(s.id, g);
      }
      g.seenAt = stamp;
      this.#slotGpu[k] = g;
    }
    this.stats.unusable = unusable;
  }

  /** Rebuilds mip chains whose picture changed. Runs once per frame on its own encoder. */
  #refreshPictures(device: GPUDevice, count: number): void {
    let rebuilds = 0;
    let encoder: GPUCommandEncoder | null = null;
    const stamp = this.#frameStamp;
    for (let k = 0; k < count; k++) {
      const g = this.#slotGpu[k];
      const s = this.#screens[this.#scratch.slotInput[k] as number];
      if (!g || !s) continue;
      const tex = s.texture;
      const hasVersion = typeof s.version === 'number' && Number.isFinite(s.version);
      if (worldScreenTextureIsDirect(tex)) {
        if (g.source !== tex || !g.view) {
          safeDestroy(g.mip);
          g.mip = null;
          g.view = tex.createView();
          g.source = tex;
        }
        continue;
      }
      const sizeChanged = g.mipW !== tex.width || g.mipH !== tex.height || !g.mip;
      const needs =
        sizeChanged || g.source !== tex || !hasVersion || !g.hasVersion || g.version !== s.version;
      if (!needs || g.builtAt === stamp) continue;
      if (sizeChanged) {
        safeDestroy(g.mip);
        g.mip = device.createTexture({
          label: `world-screen ${s.id}`,
          size: { width: tex.width, height: tex.height },
          format: WORLD_SCREEN_MIP_FORMAT,
          mipLevelCount: worldScreenMipLevels(tex.width, tex.height),
          usage: TEXTURE_USAGE_TEXTURE_BINDING | TEXTURE_USAGE_RENDER_ATTACHMENT,
        });
        g.view = g.mip.createView();
        g.mipW = tex.width;
        g.mipH = tex.height;
      }
      encoder ??= device.createCommandEncoder({ label: 'world-screens mips' });
      this.#buildMips(device, encoder, tex, g.mip as GPUTexture);
      g.source = tex;
      g.version = s.version;
      g.hasVersion = hasVersion;
      g.builtAt = stamp;
      rebuilds++;
    }
    if (encoder) device.queue.submit([encoder.finish()]);
    this.stats.mipRebuilds = rebuilds;
  }

  #buildMips(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    src: GPUTexture,
    mip: GPUTexture,
  ): void {
    const mipLayout = this.#mipLayout;
    const blitSampler = this.#blitSampler;
    const copyPipe = src.format.endsWith('-srgb') ? this.#mipCopyLinear : this.#mipCopyDecode;
    const down = this.#mipDown;
    if (!mipLayout || !blitSampler || !copyPipe || !down) return;
    const levels = mip.mipLevelCount;
    let srcView = src.createView({ baseMipLevel: 0, mipLevelCount: 1 });
    for (let level = 0; level < levels; level++) {
      const dst = mip.createView({ baseMipLevel: level, mipLevelCount: 1 });
      const bg = device.createBindGroup({
        label: 'world-screens mip',
        layout: mipLayout,
        entries: [
          { binding: 0, resource: srcView },
          { binding: 1, resource: blitSampler },
        ],
      });
      const rp = encoder.beginRenderPass({
        label: 'world-screens mip',
        colorAttachments: [{ view: dst, loadOp: 'clear', storeOp: 'store' }],
      });
      // Whole mip level: the viewport is the level's own size, not the scene's.
      applySharedColorViewport(
        rp,
        Math.max(1, mip.width >> level),
        Math.max(1, mip.height >> level),
      );
      rp.setPipeline(level === 0 ? copyPipe : down);
      rp.setBindGroup(0, bg);
      rp.draw(3);
      rp.end();
      srcView = dst;
    }
  }

  #bindGroupFor(device: GPUDevice, g: ScreenGpu, frameUniforms: GPUBuffer): GPUBindGroup | null {
    const layout = this.#layout;
    const params = this.#paramsBuffer;
    const sampler = this.#sampler;
    if (!layout || !params || !sampler || !g.view) return null;
    if (g.bindGroup && g.boundFrame === frameUniforms && g.boundView === g.view) {
      return g.bindGroup;
    }
    g.bindGroup = device.createBindGroup({
      label: 'world-screens',
      layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: params } },
        { binding: 2, resource: sampler },
        { binding: 3, resource: g.view },
      ],
    });
    g.boundFrame = frameUniforms;
    g.boundView = g.view;
    return g.bindGroup;
  }

  /** Shared per-frame preparation: pack, upload, resolve textures. Returns screens to draw. */
  #prepareFrame(ctx: FrameContext): number {
    const device = this.#device;
    const params = this.#paramsBuffer;
    if (!device || !params) return 0;
    const count = this.#pack(ctx);
    if (count === 0) return 0;
    this.#upload(device, params, count);
    this.#resolveSlots(count);
    return count;
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    this.#prepassDrew = false;
    this.stats.prepassDrawCalls = 0;
    const pipeline = this.#prepassPipeline;
    const device = this.#device;
    if (!pipeline || !device || !pass || !ctx || !this.#active || this.#screens.length === 0) {
      return;
    }
    this.#frameStamp++;
    const count = this.#prepareFrame(ctx);
    if (count === 0) return;
    // The prepass shader reads no picture, but the bind group carries one: build the chains now
    // (own encoder, submitted ahead of the frame) so `encode` can reuse the same bind groups.
    this.#refreshPictures(device, count);
    pass.setPipeline(pipeline);
    let draws = 0;
    for (let k = 0; k < count; k++) {
      const g = this.#slotGpu[k];
      if (!g) continue;
      const bg = this.#bindGroupFor(device, g, ctx.frameUniforms);
      if (!bg) continue;
      pass.setBindGroup(0, bg);
      pass.draw(4, 1, 0, k);
      draws++;
    }
    this.stats.prepassDrawCalls = draws;
    this.#prepassDrew = draws > 0;
  }

  encode(ctx: FrameContext): void {
    const stats = this.stats;
    stats.drawn = 0;
    stats.drawCalls = 0;
    stats.usedPrepassDepth = false;
    const fromPrepass = this.#prepassDrew;
    this.#prepassDrew = false;
    const device = this.#device;
    const lit = this.#litPipeline;
    const litTest = this.#litTestPipeline;
    if (!device || !lit || !litTest || !this.#paramsBuffer) {
      stats.skipReason = 'uninitialized';
      return;
    }
    if (!this.#active) {
      stats.skipReason = 'inactive';
      return;
    }
    if (this.#screens.length === 0) {
      stats.mipRebuilds = 0;
      stats.skipReason = 'empty';
      return;
    }
    const hifi = ctx as HifiFrameContext;
    const w = Math.floor(hifi.targets?.internalWidth ?? ctx.width);
    const h = Math.floor(hifi.targets?.internalHeight ?? ctx.height);
    if (!(w >= 1) || !(h >= 1)) {
      stats.skipReason = 'zero-viewport';
      return;
    }
    const usePrepassDepth = fromPrepass && hifi.prepassRan === true;
    let count: number;
    if (usePrepassDepth) {
      count = this.#packedCount;
    } else {
      this.#frameStamp++;
      count = this.#prepareFrame(ctx);
      if (count > 0) this.#refreshPictures(device, count);
    }
    if (count === 0) {
      stats.mipRebuilds = 0;
      stats.skipReason = 'none-in-range';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    let draws = 0;
    try {
      this.#colorAttachment.view = ctx.colorView;
      const depth = usePrepassDepth ? this.#roDepth : this.#rwDepth;
      depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(usePrepassDepth ? this.#roDesc : this.#rwDesc);
      applySharedColorViewport(rp, w, h, ctx.width, ctx.height);
      rp.setPipeline(usePrepassDepth ? litTest : lit);
      for (let k = 0; k < count; k++) {
        const g = this.#slotGpu[k];
        if (!g) continue;
        const bg = this.#bindGroupFor(device, g, ctx.frameUniforms);
        if (!bg) continue;
        rp.setBindGroup(0, bg);
        rp.draw(4, 1, 0, k);
        draws++;
      }
    } finally {
      try {
        rp?.end();
      } finally {
        const none = undefined as unknown as GPUTextureView;
        this.#colorAttachment.view = none;
        this.#roDepth.view = none;
        this.#rwDepth.view = none;
      }
    }
    stats.drawn = draws;
    stats.drawCalls = draws;
    stats.usedPrepassDepth = usePrepassDepth;
    stats.skipReason = draws > 0 ? 'ok' : 'none-in-range';
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#paramsBuffer);
    for (const g of this.#gpu.values()) safeDestroy(g.mip);
    this.#gpu.clear();
    this.#slotGpu.fill(null);
    this.#paramsBuffer = null;
    this.#layout = null;
    this.#mipLayout = null;
    this.#litPipeline = null;
    this.#litTestPipeline = null;
    this.#prepassPipeline = null;
    this.#mipCopyLinear = null;
    this.#mipCopyDecode = null;
    this.#mipDown = null;
    this.#sampler = null;
    this.#blitSampler = null;
    this.#device = null;
    this.#lastUploadedFloats = 0;
    this.#packedCount = 0;
    this.#prepassDrew = false;
    const none = undefined as unknown as GPUTextureView;
    this.#colorAttachment.view = none;
    this.#roDepth.view = none;
    this.#rwDepth.view = none;
    this.stats.drawn = 0;
    this.stats.drawCalls = 0;
    this.stats.prepassDrawCalls = 0;
    this.stats.mipRebuilds = 0;
    this.stats.unusable = 0;
    this.stats.usedPrepassDepth = false;
    this.stats.skipReason = 'uninitialized';
  }
}

export function createWorldScreensPass(): WorldScreensPass {
  return new WorldScreensPass();
}

const worldScreensPassFactory: RenderPassFactory = () => createWorldScreensPass();
export default worldScreensPassFactory;
