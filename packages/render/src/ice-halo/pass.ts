// Physical 22-degree atmospheric ice-crystal halo & twin sundogs (parhelia) render pass
// (`?flags=ice-halo`, order 267). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware early-Z (`depthCompare: 'equal'` on 0.0 reversed-Z sky, `depthReadOnly: true`)
// and coalesces directly into `ctx.sharedColorPass` with zero extra passes, textures, or
// per-frame heap allocations. Fast-skips airless worlds, deep night, behind-camera, below-horizon,
// and enclosed O'Neill cylinders with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import iceHaloWgsl from './ice-halo.wgsl?raw';
import {
  createIceHaloPackScratch,
  ICE_HALO_FLAG,
  ICE_HALO_PASS_ORDER,
  ICE_HALO_UNIFORM_BYTES,
  ICE_HALO_UNIFORM_FLOATS,
  type IceHaloDebugOverride,
  type IceHaloSkipReason,
  packIceHaloUniformsInto,
} from './model.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function mustReplaceWgsl(src: string, target: string, replacement: string, label: string): string {
  if (!src.includes(target)) {
    throw new Error(`ice-halo shader transform miss: ${label}`);
  }
  return src.replace(target, replacement);
}

let cachedIceHaloF16Wgsl: string | null = null;

/** Builds the IceHalo WGSL module (`enable f16;` when supported, or pure `f32` fallback). */
export function buildIceHaloShaderWgsl(useShaderF16 = false): string {
  if (!useShaderF16) return iceHaloWgsl;
  if (cachedIceHaloF16Wgsl) return cachedIceHaloF16Wgsl;

  let out = `enable f16;\n${iceHaloWgsl}`;
  out = mustReplaceWgsl(
    out,
    `fn ihBandProfile3(cosAngle: f32, cosCenter: vec3<f32>, invInner: vec3<f32>, invOuter: vec3<f32>) -> vec3<f32> {
  let d = vec3<f32>(cosAngle) - cosCenter;
  let invSig = select(invOuter, invInner, d > vec3<f32>(0.0));
  let norm = d * invSig;
  return exp(-0.5 * norm * norm);
}`,
    `fn ihBandProfile3(cosAngle: f32, cosCenter: vec3<f32>, invInner: vec3<f32>, invOuter: vec3<f32>) -> vec3<f16> {
  let d = vec3<f32>(cosAngle) - cosCenter;
  let invSig = select(invOuter, invInner, d > vec3<f32>(0.0));
  let norm = vec3<f16>(d * invSig);
  return exp2(norm * norm * f16(-0.72134752));
}`,
    'ih_band_f16',
  );
  out = mustReplaceWgsl(
    out,
    `fn ihCirrusVeil(rd: vec3<f32>, timeS: f32) -> f32 {
  let drift = timeS * 0.018;
  let invZ = 1.0 / max(rd.z + 0.28, 0.28);
  let skyP = rd.xy * invZ;
  let w1 = sin(skyP.x * 2.1 + skyP.y * 1.3 + drift);
  let w2 = cos(skyP.x * 4.7 - skyP.y * 3.1 - drift * 0.65);
  return 0.80 + 0.13 * w1 + 0.07 * w2;
}`,
    `fn ihCirrusVeil(rd: vec3<f32>, timeS: f32) -> f16 {
  let drift = timeS * 0.018;
  let invZ = 1.0 / max(rd.z + 0.28, 0.28);
  let skyP = rd.xy * invZ;
  let cyc = vec2<f32>(
    (skyP.x * 2.1 + skyP.y * 1.3 + drift) * 0.15915494,
    (skyP.x * 4.7 - skyP.y * 3.1 - drift * 0.65) * 0.15915494 + 0.25,
  );
  let u = vec2<f16>(fract(cyc) * 2.0);
  let neg = u >= vec2<f16>(1.0);
  let y = select(u, u - vec2<f16>(1.0), neg);
  let t = f16(4.0) * y * (vec2<f16>(1.0) - y);
  let s = t + t * (t - vec2<f16>(1.0)) * f16(0.22497559);
  let w = select(s, -s, neg);
  return f16(0.80) + f16(0.13) * w.x + f16(0.07) * w.y;
}`,
    'ih_cirrus_f16',
  );
  out = mustReplaceWgsl(
    out,
    `  let rd = in.ray * invLen;
  // Sky-above-horizon envelope: smoothly fades near horizon so halo never bleeds below ground plane.
  let horizonFade = smoothstep(-0.02, 0.06, rd.z);
  if (horizonFade <= 0.001) {
    return vec4<f32>(0.0);
  }

  // Authentic dark inner sky inside minimum deviation (~21.5 deg): smooth cutoff inside IH_INNER_CUTOFF_COS.
  let innerDarkMask = 1.0 - smoothstep(0.9308, IH_INNER_CUTOFF_COS, cosAngle);

  // 1. 22-degree circular ice-crystal halo with inner-red -> pearl -> outer-blue dispersion.
  let haloStrength = ih.params.x;
  let hRGB = ihBandProfile3(
    cosAngle,
    vec3<f32>(IH_COS_R, IH_COS_G, IH_COS_B),
    vec3<f32>(277.777771, 263.157898, 250.0),
    vec3<f32>(90.909088, 84.745766, 78.125),
  );
  let haloDispersion = hRGB * vec3<f32>(1.12, 0.96, 0.88) * innerDarkMask;

  // Subtle upper/lower tangent-arc brightening at top & bottom of the 22-deg ring.
  let sideDot = abs(in.linDots.y * invLen);
  let absDElev = abs(rd.z - ih.sunDirAndVis.z);
  let tangentBoost = 1.0 + 0.16 * (1.0 - smoothstep(0.08, 0.28, sideDot)) * smoothstep(0.18, 0.36, absDElev);
  let haloRgb = haloDispersion * (haloStrength * 0.19 * tangentBoost);

  // 2. Twin horizontal sundogs (parhelia) flanking the sun at the sun's altitude.
  let sundogStrength = ih.params.y;
  var sundogRgb = vec3<f32>(0.0);
  let sunDirXY = ih.sunDirAndVis.xy;
  let doSundog = select(sundogStrength > 0.004 && dot(sunDirXY, sunDirXY) > 1e-4, IH_HAS_SUNDOG, IH_USE_SPEC);
  if (doSundog && absDElev < 0.16 && sideDot > 0.22) {
    let parCos = ih.params.z;
    // Narrow vertical band locked to solar elevation + horizontal wing flanking sun on both sides.
    let dEn = absDElev * 27.777778;
    let vBand = exp(-0.5 * dEn * dEn);
    let flankMask = smoothstep(0.22, 0.34, sideDot);
    let parInnerCut = 1.0 - smoothstep(parCos + 0.0035, parCos + 0.0095, cosAngle);

    // Stronger prismatic inner-red -> bright white core -> cool outer parhelic tail.
    let sRGB = ihBandProfile3(
      cosAngle,
      vec3<f32>(parCos + 0.0022, parCos, parCos - 0.0026),
      vec3<f32>(333.333344, 312.5, 294.117645),
      vec3<f32>(68.965515, 57.142857, 45.454544),
    );
    // Subtle outward-streaming parhelic tail (pure white-blue beyond 23..29 deg along horizon).
    let tailMask = (1.0 - smoothstep(parCos - 0.008, parCos + 0.001, cosAngle)) * smoothstep(0.84, 0.91, cosAngle);
    let tail = vec3<f32>(0.88, 0.94, 1.00) * (tailMask * 0.16);

    let dogDispersion = sRGB * vec3<f32>(1.25, 1.02, 0.90) * parInnerCut + tail;
    sundogRgb = dogDispersion * (vBand * flankMask * sundogStrength * 0.24);
  }

  let cirrus = ihCirrusVeil(rd, ih.camUp.w);
  let rawRgb = (haloRgb + sundogRgb) * ih.sunTint.rgb * (cirrus * horizonFade);
  return vec4<f32>(clampIceHaloHdr(rawRgb, ih.sunTint.w), 0.0);`,
    `  let rd = in.ray * invLen;
  // Sky-above-horizon envelope: smoothly fades near horizon so halo never bleeds below ground plane.
  let horizonFade = smoothstep(f16(-0.02), f16(0.06), f16(rd.z));
  if (horizonFade <= f16(0.001)) {
    return vec4<f32>(0.0);
  }

  // Authentic dark inner sky inside minimum deviation (~21.5 deg): smooth cutoff inside IH_INNER_CUTOFF_COS.
  let innerDarkMask = f16(1.0 - smoothstep(0.9308, IH_INNER_CUTOFF_COS, cosAngle));

  // 1. 22-degree circular ice-crystal halo with inner-red -> pearl -> outer-blue dispersion.
  let hRGB = ihBandProfile3(
    cosAngle,
    vec3<f32>(IH_COS_R, IH_COS_G, IH_COS_B),
    vec3<f32>(277.777771, 263.157898, 250.0),
    vec3<f32>(90.909088, 84.745766, 78.125),
  );
  let haloDispersion = hRGB * vec3<f16>(1.12, 0.96, 0.88) * innerDarkMask;

  // Subtle upper/lower tangent-arc brightening at top & bottom of the 22-deg ring.
  let sideDot = f16(abs(in.linDots.y * invLen));
  let absDElev = f16(abs(rd.z - ih.sunDirAndVis.z));
  let tangentBoost = f16(1.0) + f16(0.16) * (f16(1.0) - smoothstep(f16(0.08), f16(0.28), sideDot)) * smoothstep(f16(0.18), f16(0.36), absDElev);
  let haloRgb = haloDispersion * (f16(ih.params.x) * f16(0.19) * tangentBoost);

  // 2. Twin horizontal sundogs (parhelia) flanking the sun at the sun's altitude.
  let sundogStrength = ih.params.y;
  var sundogRgb = vec3<f16>(0.0);
  let sunDirXY = ih.sunDirAndVis.xy;
  let doSundog = select(sundogStrength > 0.004 && dot(sunDirXY, sunDirXY) > 1e-4, IH_HAS_SUNDOG, IH_USE_SPEC);
  if (doSundog && absDElev < f16(0.16) && sideDot > f16(0.22)) {
    let parCos = ih.params.z;
    // Narrow vertical band locked to solar elevation + horizontal wing flanking sun on both sides.
    let dEn = absDElev * f16(27.777778);
    let vBand = exp2(dEn * dEn * f16(-0.72134752));
    let flankMask = smoothstep(f16(0.22), f16(0.34), sideDot);
    let parInnerCut = f16(1.0 - smoothstep(parCos + 0.0035, parCos + 0.0095, cosAngle));

    // Stronger prismatic inner-red -> bright white core -> cool outer parhelic tail.
    let sRGB = ihBandProfile3(
      cosAngle,
      vec3<f32>(parCos + 0.0022, parCos, parCos - 0.0026),
      vec3<f32>(333.333344, 312.5, 294.117645),
      vec3<f32>(68.965515, 57.142857, 45.454544),
    );
    // Subtle outward-streaming parhelic tail (pure white-blue beyond 23..29 deg along horizon).
    let tailMask = f16((1.0 - smoothstep(parCos - 0.008, parCos + 0.001, cosAngle)) * smoothstep(0.84, 0.91, cosAngle));
    let tail = vec3<f16>(0.88, 0.94, 1.00) * (tailMask * f16(0.16));

    let dogDispersion = sRGB * vec3<f16>(1.25, 1.02, 0.90) * parInnerCut + tail;
    sundogRgb = dogDispersion * (vBand * flankMask * f16(sundogStrength * 0.24));
  }

  let cirrus = ihCirrusVeil(rd, ih.camUp.w);
  let safeTint = vec3<f16>(clamp(ih.sunTint.rgb, vec3<f32>(0.0), vec3<f32>(4.0)));
  let rawRgb = (haloRgb + sundogRgb) * safeTint * (cirrus * horizonFade);
  return vec4<f32>(clampIceHaloHdr(vec3<f32>(rawRgb), ih.sunTint.w), 0.0);`,
    'ih_fs_f16',
  );
  cachedIceHaloF16Wgsl = out;
  return out;
}

export const flag = ICE_HALO_FLAG;
export { ICE_HALO_PASS_ORDER };
export const ICE_HALO_SHADER_WGSL = buildIceHaloShaderWgsl(false);
export const ICE_HALO_SHADER_F16_WGSL = buildIceHaloShaderWgsl(true);

export interface IceHaloPassOptions {
  readonly reducedMotion?: boolean;
}

export class IceHaloPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'ice-halo';
  readonly order = ICE_HALO_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #specPipelines: readonly [GPURenderPipeline, GPURenderPipeline] | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion: boolean;
  #usingF16 = false;
  #override: IceHaloDebugOverride | null = null;

  // Pre-allocated CPU scratch & upload-dedup mirrors (zero per-frame heap allocations).
  readonly #packScratch = createIceHaloPackScratch();
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as IceHaloSkipReason,
    haloStrength: 0,
    sundogStrength: 0,
    sunVisible: 0,
    dotFwd: 0,
  };
  readonly #uniforms = new Float32Array(ICE_HALO_UNIFORM_FLOATS);
  readonly #uniformU32: Uint32Array;
  readonly #lastUniformU32 = new Uint32Array(ICE_HALO_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastHaloStrength = 0;
  lastSundogStrength = 0;
  lastSkipReason: IceHaloSkipReason = 'uninitialized';
  /** Bytes uploaded via `queue.writeBuffer` on the last frame (`0` when steady-state deduplicated). */
  lastUploadedBytes = 0;

  constructor(opts: IceHaloPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#uniformU32 = new Uint32Array(
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      ICE_HALO_UNIFORM_FLOATS,
    );
    this.#passDesc = {
      label: 'ice-halo',
      colorAttachments: [this.#color],
      depthStencilAttachment: this.#depth,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: IceHaloDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring && typeof ring === 'object' ? ring : null;
    if (!this.#ring) return;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'ice-halo',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

      const createPipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };

      const compileVariant = async (
        useF16: boolean,
      ): Promise<
        readonly [GPURenderPipeline, readonly [GPURenderPipeline, GPURenderPipeline]] | null
      > => {
        const module = device.createShaderModule({
          label: useF16 ? 'ice-halo-f16' : 'ice-halo',
          code: buildIceHaloShaderWgsl(useF16),
        });
        const makePipeline = (label: string, constants?: Record<string, number>) =>
          createPipe({
            label,
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs' },
            fragment: {
              module,
              entryPoint: 'fs',
              targets: [
                {
                  format: SCENE_COLOR_FORMAT,
                  blend: {
                    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                    alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                  },
                },
              ],
              ...(constants ? { constants } : {}),
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'equal',
            },
          });

        const basePipe = await makePipeline('ice-halo', { IH_USE_SPEC: 0 });
        if (this.#initToken !== token) return null;

        const [noSundogPipe, withSundogPipe] = await Promise.all([
          makePipeline('ice-halo-nosundog', { IH_USE_SPEC: 1, IH_HAS_SUNDOG: 0 }),
          makePipeline('ice-halo-sundog', { IH_USE_SPEC: 1, IH_HAS_SUNDOG: 1 }),
        ]);
        if (this.#initToken !== token) return null;
        return [basePipe, [noSundogPipe, withSundogPipe] as const] as const;
      };

      let usingF16 = wantsF16;
      let compiled:
        | readonly [GPURenderPipeline, readonly [GPURenderPipeline, GPURenderPipeline]]
        | null;
      try {
        compiled = await compileVariant(wantsF16);
      } catch (err) {
        if (!wantsF16) throw err;
        usingF16 = false;
        compiled = await compileVariant(false);
      }
      if (!compiled || this.#initToken !== token) return;
      const [pipeline, specPipelines] = compiled;

      uniformBuffer = device.createBuffer({
        label: 'ice-halo-uniforms',
        size: ICE_HALO_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      const bindGroup = device.createBindGroup({
        label: 'ice-halo',
        layout,
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });
      if (this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        return;
      }
      this.#device = device;
      this.#pipeline = pipeline;
      this.#specPipelines = specPipelines;
      this.#uniformBuffer = uniformBuffer;
      this.#bindGroup = bindGroup;
      this.#usingF16 = usingF16;
      this.#hasUploadedUniforms = false;
    } catch (err) {
      safeDestroy(uniformBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastHaloStrength = 0;
    this.lastSundogStrength = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const bindGroup = this.#bindGroup;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !bindGroup ||
      !ring ||
      !ctx?.view ||
      (!canCoalesce && !hasStandalone)
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = hifiCtx?.targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const timeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packIceHaloUniformsInto(
      this.#uniforms,
      ring,
      ctx.view,
      w,
      h,
      timeS,
      this.#reducedMotion,
      this.#packScratch,
      this.#override,
      this.#packResult,
      this.#cylinderSources,
    );
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < ICE_HALO_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        ICE_HALO_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = ICE_HALO_UNIFORM_BYTES;
    }

    const sunDirX = this.#uniforms[12] ?? 0;
    const sunDirY = this.#uniforms[13] ?? 0;
    const sundogStrength = this.#uniforms[17] ?? 0;
    const hasSundog = sundogStrength > 0.004 && sunDirX * sunDirX + sunDirY * sunDirY > 1e-4;
    const activePipeline = this.#specPipelines?.[hasSundog ? 1 : 0] ?? pipeline;

    if (canCoalesce && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(activePipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(6);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastHaloStrength = packed.haloStrength;
      this.lastSundogStrength = packed.sundogStrength;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(activePipeline);
      rp.setBindGroup(0, bindGroup);
      rp.draw(6);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastHaloStrength = packed.haloStrength;
    this.lastSundogStrength = packed.sundogStrength;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#pipeline = null;
    this.#specPipelines = null;
    this.#bindGroup = null;
    this.#hasUploadedUniforms = false;
    this.#usingF16 = false;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastHaloStrength = 0;
    this.lastSundogStrength = 0;
    this.lastSkipReason = 'uninitialized';
    this.lastUploadedBytes = 0;
    safeDestroy(uniformBuffer);
  }
}

const createIceHaloPass: RenderPassFactory = () => new IceHaloPass();
export default createIceHaloPass;
