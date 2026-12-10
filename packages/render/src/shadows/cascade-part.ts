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
  deltaS,
  type FrameContext,
  QUALITY_LEVEL_OF,
  QUALITY_TIERS,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  CASCADE_FADE_FRACTION,
  type CascadeFrame,
  type CascadeInput,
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
import { MAX_CASCADES, SHADOW_MAP_FORMAT, SHADOW_UNIFORM_OFFSETS } from './layout.ts';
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
  /** Keeps stationary far cascades locked across frames (`prefers-reduced-motion`). */
  reducedMotion?: boolean;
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
  /** Temporal cache state for distant cascades (`i >= 2`, zero wind sway) across small camera deltas. */
  #renderedMask = 0;
  readonly #renderedAge = new Uint8Array(MAX_CASCADES);
  readonly #renderedCam = new Float64Array(MAX_CASCADES * 3);
  readonly #renderedSun = new Float64Array(MAX_CASCADES * 3);
  readonly #renderedMatrix = new Float32Array(MAX_CASCADES * 16);
  readonly #renderedTexelM = new Float64Array(MAX_CASCADES);
  #lastCastersLen = -1;
  #reducedMotion = false;
  /** Re-anchored translation found by the last successful `#checkReuse`. */
  readonly #reuseT = new Float64Array(3);
  #reuseStationary = false;

  constructor(options: CascadePartOptions = {}) {
    this.#starSource = options.star ?? starAt;
    this.#reducedMotion = Boolean(options.reducedMotion);
  }

  /** True when stationary far cascades stay locked without cadence re-draws (`prefers-reduced-motion`). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Toggles stationary far-cascade temporal lock (`prefers-reduced-motion`). */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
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
        usage:
          typeof GPUBufferUsage !== 'undefined'
            ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
            : 0x0040 | 0x0008,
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
    if (
      !device ||
      !casterBuffer ||
      !resources ||
      resources.destroyed ||
      !ctx?.encoder ||
      !ctx.view ||
      !ctx.ring ||
      !Number.isFinite(ctx.ring.circumferenceM) ||
      !(ctx.ring.circumferenceM > 0) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h)
    ) {
      return;
    }
    this.#flushRetired();
    const level = QUALITY_LEVEL_OF[ctx.quality];
    const tier = (ctx as HifiFrameContext).tierSettings ?? QUALITY_TIERS[level];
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
      this.#renderedMask = 0;
      this.#lastCastersLen = casters.length;
      frame.drawHint = 0xffffffff;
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

    const circ = ctx.ring.circumferenceM;
    // Plan which far cascades will be reused before casters prepare, so they can skip culling
    // work for them (`frame.drawHint`). The plan is conservative: Cascade 3 is checked with the
    // strict (no Cascade 2 stagger) rule, which can only reject more reuses than the final
    // decision below, so every cascade left out of the hint is reused for certain.
    let reusePlan = 0;
    for (let i = 2; i < count; i++) {
      const bit = 1 << i;
      if (this.#checkReuse(i, bit, casters.length, circ, input, frame, 0)) reusePlan |= bit;
    }
    frame.drawHint = ~reusePlan >>> 0;

    if (this.#prepareCasters(device, casters, ctx, frame) && reusePlan !== 0) {
      // A caster threw and was removed, so the caster set changed and no far cascade may be
      // reused this frame: prepare the survivors again with every cascade in the hint.
      frame.drawHint = 0xffffffff;
      this.#prepareCasters(device, casters, ctx, frame);
    }

    let combinedMask = 0;
    for (let j = 0; j < casters.length; j++) {
      const m = (casters[j] as ShadowCaster).activeCascadeMask;
      combinedMask |= m === undefined ? 0xffffffff : m;
    }
    // Trim published GPU cascade count to the highest cascade with active casters so lit
    // shaders skip 4x textureGatherCompare fetches on empty cleared layers (e.g. Cascade 3
    // when only TreeShadowCaster is active, or all cascades in open treeless landscapes).
    let activeCount = 0;
    for (let i = count - 1; i >= 0; i--) {
      if ((combinedMask & (1 << i)) !== 0) {
        activeCount = i + 1;
        break;
      }
    }
    if (activeCount < count) {
      const O = SHADOW_UNIFORM_OFFSETS;
      resources.uniformData[O.cascadeInfo] = activeCount;
      resources.uniformData[O.cascadeInfo + 3] =
        activeCount > 0 ? (frame.farM[activeCount - 1] ?? 0) * CASCADE_FADE_FRACTION : 0;
      resources.markDirty();
    }
    let drawMask = 0;
    for (let i = 0; i < count; i++) {
      const bit = 1 << i;
      if ((combinedMask & bit) === 0) {
        this.#renderedMask &= ~bit;
        this.#renderedAge[i] = 0;
        continue;
      }
      if (i >= 2 && this.#checkReuse(i, bit, casters.length, circ, input, frame, drawMask)) {
        this.#applyReuse(i, frame, resources);
      } else {
        drawMask |= bit;
      }
    }
    if (drawMask !== 0) {
      const data = this.#casterData;
      const strideFloats = this.#stride / 4;
      for (let i = 0; i < count; i++) {
        if ((drawMask & (1 << i)) === 0) continue;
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
      if ((drawMask & bit) === 0) continue;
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
      this.#snapshotCascade(i, bit, input, frame);
      stats.passes++;
    }
    this.#lastCastersLen = casters.length;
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
    this.#renderedMask = 0;
    this.#renderedAge.fill(0);
    this.#lastCastersLen = -1;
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
      usage:
        typeof GPUTextureUsage !== 'undefined'
          ? GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
          : 0x10 | 0x04,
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
    this.#renderedMask = 0;
    this.#renderedAge.fill(0);
    // Defer destruction until after this frame's CommandEncoder has been submitted (#1277).
    if (prevTexture) this.#retireNow.push(prevTexture);
  }

  #snapshotCascade(i: number, bit: number, input: CascadeInput, frame: CascadeFrame): void {
    this.#renderedMask |= bit;
    this.#renderedAge[i] = 0;
    const cOff = i * 3;
    this.#renderedCam[cOff] = input.camS;
    this.#renderedCam[cOff + 1] = input.camU;
    this.#renderedCam[cOff + 2] = input.camH;
    this.#renderedSun[cOff] = frame.sun[0] ?? 0;
    this.#renderedSun[cOff + 1] = frame.sun[1] ?? 0;
    this.#renderedSun[cOff + 2] = frame.sun[2] ?? 1;
    this.#renderedTexelM[i] = frame.texelM[i] ?? 0;
    const mOff = i * 16;
    for (let k = 0; k < 16; k++) {
      this.#renderedMatrix[mOff + k] = frame.viewProj[mOff + k] as number;
    }
  }

  /** Runs `prepareShadow` on every caster; returns true if any caster threw and was dropped. */
  #prepareCasters(
    device: GPUDevice,
    casters: readonly ShadowCaster[],
    ctx: FrameContext,
    frame: CascadeFrame,
  ): boolean {
    let dropped = false;
    for (let j = 0; j < casters.length; j++) {
      const caster = casters[j] as ShadowCaster;
      if (!caster.prepareShadow) continue;
      try {
        caster.prepareShadow(ctx, frame);
      } catch (e) {
        this.#drop(device, caster, e, 'prepareShadow');
        dropped = true;
        j--;
      }
    }
    return dropped;
  }

  /**
   * Whether a cached far cascade (`i >= 2`, zero tree wind sway) can be reused: the camera,
   * view and star stay inside half of its 4-texel margin and the cadence allows. Has no side
   * effects; on success the re-anchored translation is left in `#reuseT` for `#applyReuse`.
   */
  #checkReuse(
    i: number,
    bit: number,
    castersLen: number,
    circ: number,
    input: CascadeInput,
    frame: CascadeFrame,
    drewMask: number,
  ): boolean {
    if ((this.#renderedMask & bit) === 0 || (this.#clearMask & bit) !== 0) return false;
    if (castersLen !== this.#lastCastersLen) return false;
    const texel = frame.texelM[i] ?? 0;
    if (!(texel > 0) || this.#renderedTexelM[i] !== texel) return false;

    const cOff = i * 3;
    const sx = frame.sun[0] ?? 0;
    const sy = frame.sun[1] ?? 0;
    const sz = frame.sun[2] ?? 1;
    const sunDot =
      sx * (this.#renderedSun[cOff] ?? 0) +
      sy * (this.#renderedSun[cOff + 1] ?? 0) +
      sz * (this.#renderedSun[cOff + 2] ?? 1);
    if (sunDot < 0.999998) return false;

    const dS = deltaS(this.#renderedCam[cOff] ?? 0, input.camS, circ);
    const dU = input.camU - (this.#renderedCam[cOff + 1] ?? 0);
    const dH = input.camH - (this.#renderedCam[cOff + 2] ?? 0);
    const stationaryReduced = this.#reducedMotion && dS === 0 && dU === 0 && dH === 0;

    const age = this.#renderedAge[i] ?? 0;
    const maxAge = i === 2 ? 2 : 3;
    if (!stationaryReduced) {
      // Stagger Cascade 3 away from frames that just rendered Cascade 2 so both never spike together.
      if (i === 3 && (drewMask & (1 << 2)) !== 0 && age <= 4) {
        // Allow reuse unless stale beyond cap + 1.
      } else if (age >= maxAge) {
        return false;
      }
    }
    const mOff = i * 16;
    const rM = this.#renderedMatrix;
    for (let k = 0; k < 11; k++) {
      if (Math.abs((rM[mOff + k] as number) - (frame.viewProj[mOff + k] as number)) > 1e-4) {
        return false;
      }
    }
    const tx = Math.fround(
      (rM[mOff + 12] as number) +
        (rM[mOff] as number) * dS +
        (rM[mOff + 4] as number) * dU +
        (rM[mOff + 8] as number) * dH,
    );
    const ty = Math.fround(
      (rM[mOff + 13] as number) +
        (rM[mOff + 1] as number) * dS +
        (rM[mOff + 5] as number) * dU +
        (rM[mOff + 9] as number) * dH,
    );
    const tz = Math.fround(
      (rM[mOff + 14] as number) +
        (rM[mOff + 2] as number) * dS +
        (rM[mOff + 6] as number) * dU +
        (rM[mOff + 10] as number) * dH,
    );
    if (!Number.isFinite(tx + ty + tz)) return false;

    const errTexels =
      Math.max(
        Math.abs(tx - (frame.viewProj[mOff + 12] as number)),
        Math.abs(ty - (frame.viewProj[mOff + 13] as number)),
      ) *
      (frame.mapSize * 0.5);
    const errDepthM =
      Math.abs(tz - (frame.viewProj[mOff + 14] as number)) * (frame.depthRangeM[i] ?? 0);
    // CASCADE_MARGIN_TEXELS = 4 leaves 2.0 texels beyond 3x3 PCF + half-texel snap; allow an
    // extra 0.5 texels on Cascade 3 when Cascade 2 already drew this frame to prevent pile-ups.
    const maxErrTexels = i === 3 && (drewMask & (1 << 2)) !== 0 ? 2.5 : 2.0;
    if (errTexels >= maxErrTexels || errDepthM >= 20) return false;

    const t = this.#reuseT;
    t[0] = tx;
    t[1] = ty;
    t[2] = tz;
    this.#reuseStationary = stationaryReduced;
    return true;
  }

  /**
   * Reuses the cached far cascade `i` checked by `#checkReuse` (called right before it),
   * re-anchoring its translation column by `camNow - camRendered` so world shadows stay locked
   * without clearing.
   */
  #applyReuse(i: number, frame: CascadeFrame, resources: ShadowResources): void {
    const mOff = i * 16;
    const rM = this.#renderedMatrix;
    const tx = this.#reuseT[0] as number;
    const ty = this.#reuseT[1] as number;
    const tz = this.#reuseT[2] as number;
    const uOff = SHADOW_UNIFORM_OFFSETS.cascadeViewProj + mOff;
    for (let k = 0; k < 12; k++) {
      const val = rM[mOff + k] as number;
      frame.viewProj[mOff + k] = val;
      resources.uniformData[uOff + k] = val;
    }
    frame.viewProj[mOff + 12] = tx;
    frame.viewProj[mOff + 13] = ty;
    frame.viewProj[mOff + 14] = tz;
    frame.viewProj[mOff + 15] = 1;
    resources.uniformData[uOff + 12] = tx;
    resources.uniformData[uOff + 13] = ty;
    resources.uniformData[uOff + 14] = tz;
    resources.uniformData[uOff + 15] = 1;
    const age = this.#renderedAge[i] ?? 0;
    this.#renderedAge[i] = this.#reuseStationary ? age : age + 1;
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
