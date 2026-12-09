// The cascaded shadow maps as a part of the shadow pass (part.ts): it owns the depth
// array (one layer per cascade), works out this frame's cascades (cascades.ts), draws
// every registered caster (casters.ts) into each one, and fills its fields of the shared
// shadow uniform block.
//
// A frame costs, with casters and the star up: one small `writeBuffer`, and one render
// pass per cascade. With no caster registered, or the star down or fully hidden, the
// cascade count in the uniforms is 0 (so `shadowAt` skips the cascades), no render pass
// is opened, and the maps are cleared to 1 once and then left alone.
//
// `encode` allocates nothing: the pass descriptors, views, bind groups and arrays are
// made in `init` or when the quality tier changes.
import {
  absS,
  type FrameContext,
  QUALITY_LEVEL_OF,
  QUALITY_TIERS,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  type CascadeFrame,
  computeCascades,
  createCascadeFrame,
  createCascadeInput,
  SHADOW_DISTANCE_M,
} from './cascades.ts';
import {
  SHADOW_CASTER_GROUP,
  SHADOW_CASTER_UNIFORM_BYTES,
  type ShadowCaster,
  shadowCasterLayout,
  shadowCasters,
  unregisterShadowCaster,
} from './casters.ts';
import { MAX_CASCADES, SHADOW_MAP_FORMAT } from './layout.ts';
import type { ShadowPart } from './part.ts';
import type { ShadowResources } from './resources.ts';
import { emptyStar, type Star, starAt } from './star.ts';

/**
 * Where the star is this frame, written into `out`: `starAt` (star.ts) has this shape.
 * It must give what the frame uniforms' `sunDir` holds, or the shadows will not line up
 * with the light.
 */
export type StarSource = (ctx: FrameContext, out: Star) => unknown;

export interface CascadePartOptions {
  /**
   * Defaults to `starAt`, which matches a renderer whose `lightFill` is `skyLightFill`
   * (the worker's). A renderer with another `lightFill` passes a matching source.
   */
  star?: StarSource;
}

export interface CascadePartStats {
  /** Cascades in use this frame (the count in the uniforms). */
  cascades: number;
  /** Casters registered this frame. */
  casters: number;
  /** Render passes opened this frame: one per cascade, or the one-off clears. */
  passes: number;
}

export class CascadeShadowPart implements ShadowPart {
  readonly name = 'cascades';
  /** This frame's cascades, as handed to the casters. Valid after `encode`. */
  readonly frame: CascadeFrame = createCascadeFrame();
  readonly stats: CascadePartStats = { cascades: 0, casters: 0, passes: 0 };
  readonly #starSource: StarSource;
  readonly #input = createCascadeInput();
  readonly #star = emptyStar();
  #device: GPUDevice | null = null;
  #resources: ShadowResources | null = null;
  #texture: GPUTexture | null = null;
  #arrayView: GPUTextureView | null = null;
  #passes: GPURenderPassDescriptor[] = [];
  #retirePrev: GPUTexture[] = [];
  #retireNow: GPUTexture[] = [];
  #layers = 0;
  #size = 0;
  /** Bitmask (bit `i` = layer `i`) of layers known to hold clear depth 1 (nothing drawn since clear). */
  #clearMask = 0;
  /** One `ShadowCascade` uniform per cascade, `#stride` bytes apart in one buffer. */
  #casterBuffer: GPUBuffer | null = null;
  #casterData = new Float32Array(0);
  #casterGroups: GPUBindGroup[] = [];
  #stride = 256;
  /** What the uniforms held after the last frame, to skip the upload when nothing changed. */
  #lastCount = -1;
  #lastSize = -1;

  constructor(options: CascadePartOptions = {}) {
    this.#starSource = options.star ?? starAt;
  }

  /** The depth array, for a debug view. Null before the first frame. */
  get texture(): GPUTexture | null {
    return this.#texture;
  }

  init(device: GPUDevice, _ring: RingSpec, resources: ShadowResources): void {
    this.destroy();
    this.#device = device;
    this.#resources = resources;
    try {
      const align = device.limits.minUniformBufferOffsetAlignment;
      this.#stride = Math.ceil(SHADOW_CASTER_UNIFORM_BYTES / align) * align;
      this.#casterData = new Float32Array((this.#stride / 4) * MAX_CASCADES);
      this.#casterBuffer = device.createBuffer({
        label: 'shadow cascades (casters)',
        size: this.#stride * MAX_CASCADES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const layout = shadowCasterLayout(device);
      this.#casterGroups = [];
      for (let i = 0; i < MAX_CASCADES; i++) {
        this.#casterGroups.push(
          device.createBindGroup({
            label: `shadow cascade ${i}`,
            layout,
            entries: [
              {
                binding: 0,
                resource: {
                  buffer: this.#casterBuffer,
                  offset: i * this.#stride,
                  size: SHADOW_CASTER_UNIFORM_BYTES,
                },
              },
            ],
          }),
        );
      }
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {
    // Nothing is kept per ring: the star and the camera are read each frame.
  }

  encode(ctx: FrameContext, resources: ShadowResources): void {
    const device = this.#device;
    const casterBuffer = this.#casterBuffer;
    if (!device || !casterBuffer) return;
    this.#flushRetired();
    const level = QUALITY_LEVEL_OF[ctx.quality];
    const tier = QUALITY_TIERS[level];
    if (tier.shadowCascades !== this.#layers || tier.shadowMapSize !== this.#size) {
      this.#makeMaps(device, tier.shadowCascades, tier.shadowMapSize);
    }
    const casters = shadowCasters(device);
    const star = this.#star;
    let wanted = false;
    if (casters.length > 0) {
      this.#starSource(ctx, star);
      wanted = star.visible > 0;
    }

    const view = ctx.view;
    const input = this.#input;
    input.sunX = star.x;
    input.sunY = star.y;
    input.sunZ = star.z;
    input.camS = absS(view);
    input.camU = view.u;
    input.camH = view.h;
    input.yaw = view.yaw;
    input.pitch = view.pitch;
    input.fovRad =
      Number.isFinite(view.fovRad) && view.fovRad > 0 && view.fovRad < Math.PI ? view.fovRad : 1.2;
    const safeW = Number.isFinite(ctx.width) && ctx.width > 0 ? ctx.width : 1;
    const safeH = Number.isFinite(ctx.height) && ctx.height > 0 ? ctx.height : 1;
    input.aspect = safeW / safeH;
    input.cascades = wanted ? this.#layers : 0;
    input.mapSize = this.#mapSize;
    input.distanceM = SHADOW_DISTANCE_M[level];
    const frame = this.frame;
    const count = computeCascades(input, resources.uniformData, frame);
    // With no cascades twice running the block already holds what was just written.
    if (count > 0 || this.#lastCount !== 0 || this.#lastSize !== this.#mapSize) {
      resources.markDirty();
    }
    this.#lastCount = count;
    this.#lastSize = this.#mapSize;
    resources.setCascadeMap(this.#arrayView);

    const stats = this.stats;
    stats.cascades = count;
    stats.casters = casters.length;
    stats.passes = 0;

    if (count === 0) {
      // Leave the maps fully lit, so a stale shadow can never be read, clearing only dirty layers.
      for (let i = 0; i < this.#layers; i++) {
        const bit = 1 << i;
        if ((this.#clearMask & bit) === 0) {
          ctx.encoder.beginRenderPass(this.#passes[i] as GPURenderPassDescriptor).end();
          this.#clearMask |= bit;
          stats.passes++;
        }
      }
      return;
    }

    for (let j = 0; j < casters.length; j++) {
      const caster = casters[j] as ShadowCaster;
      if (!caster.prepareShadow) continue;
      try {
        caster.prepareShadow(ctx, frame);
      } catch (e) {
        this.#drop(device, caster, e, 'prepareShadow');
        j--;
      }
    }

    let combinedMask = 0;
    for (let j = 0; j < casters.length; j++) {
      const m = (casters[j] as ShadowCaster).activeCascadeMask;
      combinedMask |= m === undefined ? 0xffffffff : m;
    }
    const activeCascadeBits = (1 << count) - 1;
    if ((combinedMask & activeCascadeBits) !== 0) {
      const data = this.#casterData;
      const strideFloats = this.#stride / 4;
      for (let i = 0; i < count; i++) {
        const o = i * strideFloats;
        for (let k = 0; k < 16; k++) data[o + k] = frame.viewProj[i * 16 + k] as number;
        data[o + 16] = i;
        data[o + 17] = frame.texelM[i] as number;
        data[o + 18] = frame.depthRangeM[i] as number;
        data[o + 19] = frame.mapSize;
      }
      device.queue.writeBuffer(casterBuffer, 0, data.buffer, data.byteOffset, count * this.#stride);
    }

    for (let i = 0; i < count; i++) {
      const bit = 1 << i;
      if ((combinedMask & bit) === 0) {
        if ((this.#clearMask & bit) === 0) {
          ctx.encoder.beginRenderPass(this.#passes[i] as GPURenderPassDescriptor).end();
          this.#clearMask |= bit;
          stats.passes++;
        }
        continue;
      }
      const pass = ctx.encoder.beginRenderPass(this.#passes[i] as GPURenderPassDescriptor);
      try {
        pass.setBindGroup(SHADOW_CASTER_GROUP, this.#casterGroups[i] as GPUBindGroup);
        for (let j = 0; j < casters.length; j++) {
          const caster = casters[j] as ShadowCaster;
          const m = caster.activeCascadeMask;
          if (m !== undefined && (m & bit) === 0) continue;
          try {
            caster.drawShadow(pass, i, ctx);
          } catch (e) {
            this.#drop(device, caster, e, 'drawShadow');
            j--;
          }
        }
      } finally {
        pass.end();
      }
      this.#clearMask &= ~bit;
      stats.passes++;
    }
  }

  destroy(): void {
    this.#resources?.setCascadeMap(null);
    this.#resources = null;
    this.#texture?.destroy();
    this.#texture = null;
    for (let i = 0; i < this.#retireNow.length; i++) {
      this.#retireNow[i]?.destroy();
    }
    this.#retireNow.length = 0;
    for (let i = 0; i < this.#retirePrev.length; i++) {
      this.#retirePrev[i]?.destroy();
    }
    this.#retirePrev.length = 0;
    this.#arrayView = null;
    this.#passes = [];
    this.#layers = 0;
    this.#size = 0;
    this.#casterBuffer?.destroy();
    this.#casterBuffer = null;
    this.#casterGroups = [];
    this.#device = null;
    this.#lastCount = -1;
    this.#lastSize = -1;
    this.#clearMask = 0;
  }

  /** Texels per side of the maps as made: the tier's size, within the device's limit. */
  get #mapSize(): number {
    return this.#texture?.width ?? 0;
  }

  /** A caster that throws is removed for good, so one broken pass cannot stop the frame. */
  #drop(device: GPUDevice, caster: ShadowCaster, err: unknown, phase: string): void {
    unregisterShadowCaster(device, caster);
    obs.error(err, { kind: 'render.shadow-caster', phase, caster: caster.name });
  }

  /** (Re)makes the depth array for a quality tier. Not per frame: only when the tier changes. */
  #makeMaps(device: GPUDevice, layers: number, size: number): void {
    const nextLayers = Math.min(MAX_CASCADES, Math.max(1, layers));
    const side = Math.max(1, Math.min(size, device.limits.maxTextureDimension2D));
    const nextTexture = device.createTexture({
      label: 'shadow cascades',
      size: { width: side, height: side, depthOrArrayLayers: nextLayers },
      format: SHADOW_MAP_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    let nextArrayView: GPUTextureView;
    const nextPasses: GPURenderPassDescriptor[] = [];
    try {
      nextArrayView = nextTexture.createView({
        label: 'shadow cascades (all)',
        dimension: '2d-array',
        baseArrayLayer: 0,
        arrayLayerCount: nextLayers,
      });
      for (let i = 0; i < nextLayers; i++) {
        nextPasses.push({
          label: `shadow cascade ${i}`,
          colorAttachments: [],
          depthStencilAttachment: {
            view: nextTexture.createView({
              label: `shadow cascade ${i}`,
              dimension: '2d',
              baseArrayLayer: i,
              arrayLayerCount: 1,
            }),
            depthClearValue: 1,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
      }
    } catch (err) {
      nextTexture.destroy();
      throw err;
    }
    const prevTexture = this.#texture;
    this.#layers = nextLayers;
    this.#size = size;
    this.#texture = nextTexture;
    this.#arrayView = nextArrayView;
    this.#passes = nextPasses;
    // A new texture holds 0, which reads as "everything in shadow": it must be cleared
    // or drawn before `shadowAt` may sample it.
    this.#clearMask = 0;
    // Defer destruction until after this frame's CommandEncoder has been submitted (#1277).
    if (prevTexture) this.#retireNow.push(prevTexture);
  }

  #flushRetired(): void {
    for (let i = 0; i < this.#retirePrev.length; i++) {
      this.#retirePrev[i]?.destroy();
    }
    this.#retirePrev.length = 0;
    if (this.#retireNow.length > 0) {
      const tmp = this.#retirePrev;
      this.#retirePrev = this.#retireNow;
      this.#retireNow = tmp;
    }
  }
}
