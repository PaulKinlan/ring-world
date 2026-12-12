// Additive night-sky & eclipse spectacles pass (`?flags=sky-delighters`, #192 PR 1).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Runs at order 265
// right after `SkyPass` (260) and before `scene-copy` (270) / `atmosphere` (300), using hardware
// early-Z (`depthCompare: 'equal'`, `depthReadOnly: true`) so opaque terrain/trees/groundcover
// skip fragment shading completely. Draws tight frustum-projected instanced quads (`draw(6, n)`)
// only for visible delighters (`0` draw calls when none overlap the viewport or in bright day).
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, dayFractionAt } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { writeSkyCameraUniforms } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import {
  createCameraFrustumBasis,
  fillCameraFrustumBasis,
  projectConeNdcBounds,
} from './bounds.ts';
import delightersBodyWgsl from './delighters.wgsl?raw';
import {
  computeNightGain,
  computeSisterRings,
  createArchStormPool,
  createCoronaParams,
  createMeteorPool,
  eclipseEdgeSignFromDayFraction,
  evaluateArchStormsInto,
  evaluateCoronaInto,
  evaluateMeteorsInto,
  MAX_ARCH_STORMS,
  MAX_METEOR_SLOTS,
  MAX_SISTER_RINGS,
  type SisterRingSpec,
} from './schedule.ts';

/** Feature flag gating this pass (`?flags=sky-delighters`). */
export const flag = 'sky-delighters';

/** Runs immediately after `SkyPass` (260) and before `scene-copy` (270) / `atmosphere` (300). */
export const SKY_DELIGHTERS_PASS_ORDER = 265;
/** Hue-preserving HDR radiance ceiling matching `delighters.wgsl` `SKY_DELIGHTERS_HDR_CAP`. */
export const SKY_DELIGHTERS_HDR_CAP = 6.0;

// Numeric WebGPU bitflags so pure Node tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_UNIFORM = 0x40;
const BUFFER_USAGE_COPY_DST = 0x8;

const DELIGHTERS_F32_HEADER = ['alias sdf16 = f32;', 'alias sdvec3 = vec3<f32>;'].join('\n');
const DELIGHTERS_F16_HEADER = [
  'enable f16;',
  'alias sdf16 = f16;',
  'alias sdvec3 = vec3<f16>;',
].join('\n');

/**
 * Composes the full WGSL source for `SkyDelightersPass`, enabling `shader-f16` aliases when
 * supported and falling back to pure `f32` otherwise.
 */
export function buildSkyDelightersShaderWgsl(useF16: boolean): string {
  return `${useF16 ? DELIGHTERS_F16_HEADER : DELIGHTERS_F32_HEADER}\n${FRAME_UNIFORMS_WGSL}\n${delightersBodyWgsl}`;
}

/** Full composed `f32` WGSL source for the sky delighters pass. */
export const SKY_DELIGHTERS_SHADER_WGSL = buildSkyDelightersShaderWgsl(false);
/** Full composed `shader-f16` WGSL source for the sky delighters pass. */
export const SKY_DELIGHTERS_SHADER_F16_WGSL = buildSkyDelightersShaderWgsl(true);

const MAX_QUADS = MAX_SISTER_RINGS + MAX_METEOR_SLOTS + MAX_ARCH_STORMS + 1; // 9
const HEADER_VEC4S = 2;
const QUAD_VEC4S = 5;
const QUAD_FLOATS = QUAD_VEC4S * 4; // 20
const UNIFORM_VEC4S = HEADER_VEC4S + MAX_QUADS * QUAD_VEC4S; // 47
const UNIFORM_FLOATS = UNIFORM_VEC4S * 4; // 188
const UNIFORM_BYTES = UNIFORM_FLOATS * 4; // 752

const QUAD_KIND_SISTER = 0;
const QUAD_KIND_METEOR = 1;
const QUAD_KIND_STORM = 2;
const QUAD_KIND_CORONA = 3;

// Specialized pipeline slots: sister(0/1 = archInside false/true), storm(2/3), meteor(4), corona(5).
const SPEC_SLOT_COUNT = 6;
const COLOR_TARGETS: GPUColorTargetState[] = [
  {
    format: SCENE_COLOR_FORMAT,
    blend: {
      color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
    },
  },
];
const DEPTH_STENCIL_STATE: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'equal',
};

export interface SkyDelightersPassOptions {
  /** Freeze shooting-star motion, arch-storm pulsing, and sky precession (`prefers-reduced-motion`). */
  readonly reducedMotion?: boolean;
}

export interface SkyDelightersDebugOverride {
  /** Override night visibility in `[0, 1]` for deterministic tests/workbenches. */
  readonly nightGain?: number;
  /** Override partial-eclipse `sunVisible` in `[0, 1]` for deterministic corona tests. */
  readonly sunVisible?: number;
  /** Override shadow-square contact limb (`+1` dusk ingress, `-1` dawn egress) for tests. */
  readonly eclipseEdgeSign?: number;
}

function writeNormalizedCrossFallback(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  out: Float32Array,
  offset: number,
): void {
  let x = ay * bz - az * by;
  let y = az * bx - ax * bz;
  let z = ax * by - ay * bx;
  let len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len <= 1e-4) {
    // Fallback cross against (0, 1, 0), or (1, 0, 0) if `a` aligns with +Y/-Y.
    if (Math.abs(ay) < 0.9) {
      x = -az;
      y = 0;
      z = ax;
    } else {
      x = 0;
      y = az;
      z = -ay;
    }
    len = Math.hypot(x, y, z);
  }
  const inv = len > 1e-6 ? 1 / len : 0;
  out[offset] = inv > 0 ? x * inv : 0;
  out[offset + 1] = inv > 0 ? y * inv : 1;
  out[offset + 2] = inv > 0 ? z * inv : 0;
}

export class SkyDelightersPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sky-delighters';
  readonly order = SKY_DELIGHTERS_PASS_ORDER;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #module: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #sisters: readonly SisterRingSpec[] = [];
  #override: SkyDelightersDebugOverride | null = null;
  #initToken = 0;
  #destroyed = false;
  #usingF16 = false;
  #reducedMotion = false;

  // Pre-allocated lazy pipeline specialization cache and per-kind segment slices (zero per-frame allocations).
  readonly #specPipes: Array<GPURenderPipeline | null> = new Array(SPEC_SLOT_COUNT).fill(null);
  readonly #specPending: boolean[] = new Array(SPEC_SLOT_COUNT).fill(false);
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  readonly #segFirst = new Int32Array(4);
  readonly #segCount = new Int32Array(4);

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #skyCamScratch = new Float32Array(16);
  readonly #uniforms = new Float32Array(UNIFORM_FLOATS);
  readonly #meteorRectTmp = new Float32Array(4);
  readonly #frustum = createCameraFrustumBasis();
  readonly #lightSample = createLightSample();
  readonly #meteors = createMeteorPool();
  readonly #storms = createArchStormPool();
  readonly #corona = createCoronaParams();
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'sky-delighters',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };

  /** Last frame's encoded draw count (`0` when fast-path skipped in bright daylight). */
  lastDrawCalls = 0;

  constructor(options: SkyDelightersPassOptions = {}) {
    this.#reducedMotion = options.reducedMotion === true;
  }

  /** Whether the active GPU shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Number of in-flight async specialized pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /** Whether animated meteors, arch storms, and sky precession are frozen (`prefers-reduced-motion`). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables exact 0-byte `prefers-reduced-motion` freeze. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = enabled === true;
  }

  /** Waits for any in-flight specialized pipeline compilations to settle cleanly. */
  async waitForPendingPipelines(): Promise<void> {
    const token = this.#initToken;
    while (this.#pendingSpecPromises.size > 0 && token === this.#initToken) {
      if (!this.#destroyWaiter) {
        this.#destroyWaiter = new Promise<void>((resolve) => {
          this.#resolveDestroyWaiter = resolve;
        });
      }
      await Promise.race([Promise.all([...this.#pendingSpecPromises]), this.#destroyWaiter]);
    }
  }

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: SkyDelightersDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;
    this.#sisters = computeSisterRings(ring.seed);

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const useF16 = Boolean(device.features?.has?.('shader-f16'));
      const module = device.createShaderModule({
        label: useF16 ? 'sky-delighters-f16' : 'sky-delighters',
        code: useF16 ? SKY_DELIGHTERS_SHADER_F16_WGSL : SKY_DELIGHTERS_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'sky-delighters',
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
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const desc: GPURenderPipelineDescriptor = {
        label: 'sky-delighters',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: COLOR_TARGETS,
        },
        primitive: { topology: 'triangle-list' },
        depthStencil: DEPTH_STENCIL_STATE,
      };
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'sky-delighters-uniforms',
        size: UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#usingF16 = useF16;
      this.#module = module;
      this.#pipelineLayout = pipelineLayout;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#paramsBuffer = paramsBuffer;
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {
        // Ignore lost-device cleanup error.
      }
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object') {
      this.#ring = null;
      this.#sisters = [];
      return;
    }
    this.#ring = ring;
    this.#sisters = computeSisterRings(ring.seed);
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    if (!ctx?.view) return;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    const timeS = ctx.timeS ?? ctx.view.timeS;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !Number.isFinite(timeS) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h) ||
      !Number.isFinite(ctx.view.yaw) ||
      !Number.isFinite(ctx.view.pitch) ||
      !Number.isFinite(ctx.view.fovRad) ||
      !(ctx.view.fovRad > 0) ||
      !(ctx.width >= 1) ||
      !Number.isFinite(ctx.width) ||
      !(ctx.height >= 1) ||
      !Number.isFinite(ctx.height)
    ) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const rawW =
      hifiCtx.targets &&
      Number.isFinite(hifiCtx.targets.internalWidth) &&
      hifiCtx.targets.internalWidth >= 1
        ? hifiCtx.targets.internalWidth
        : ctx.width;
    const rawH =
      hifiCtx.targets &&
      Number.isFinite(hifiCtx.targets.internalHeight) &&
      hifiCtx.targets.internalHeight >= 1
        ? hifiCtx.targets.internalHeight
        : ctx.height;
    const fbW = Math.floor(rawW);
    const fbH = Math.floor(rawH);
    if (fbW <= 0 || fbH <= 0) return;

    const camAbsS = absS(ctx.view);
    const halfW = 0.5 * ring.widthM;
    const camUClamped = Math.min(halfW, Math.max(-halfW, ctx.view.u));
    const motionTimeS = this.#reducedMotion ? 0 : timeS;
    const sample = this.#lightSample;
    frameLightAtInto(ring, camAbsS, camUClamped, motionTimeS, sample, this.#cylinderSources);
    const ov = this.#override;
    if (typeof ov?.sunVisible === 'number' && Number.isFinite(ov.sunVisible)) {
      sample.sunVisible = ov.sunVisible;
    }

    const rawNightGain =
      ov?.nightGain !== undefined ? ov.nightGain : computeNightGain(sample.skyLight);
    const nightGain = Number.isFinite(rawNightGain) ? Math.min(1, Math.max(0, rawNightGain)) : 0;
    const eclipseEdgeSign =
      typeof ov?.eclipseEdgeSign === 'number' &&
      Number.isFinite(ov.eclipseEdgeSign) &&
      ov.eclipseEdgeSign !== 0
        ? ov.eclipseEdgeSign < 0
          ? -1
          : 1
        : eclipseEdgeSignFromDayFraction(dayFractionAt(ring, camAbsS, motionTimeS));
    const coronaStrength = evaluateCoronaInto(ring, sample, this.#corona, eclipseEdgeSign);
    if (nightGain <= 0.001 && coronaStrength <= 0.001) return;

    writeSkyCameraUniforms(
      ring,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      ctx.view.h,
      motionTimeS,
      0,
      this.#skyCamScratch,
      0,
    );
    for (let i = 0; i < 7; i++) {
      if (!Number.isFinite(this.#skyCamScratch[i])) return;
    }
    const inertialAngle = this.#skyCamScratch[15] ?? 0;
    if (!Number.isFinite(inertialAngle)) return;
    const activeMeteors = this.#reducedMotion
      ? 0
      : evaluateMeteorsInto(ring.seed, motionTimeS, nightGain, this.#meteors);
    const activeStorms = this.#reducedMotion
      ? 0
      : evaluateArchStormsInto(
          ring,
          ctx.view.ts0,
          ctx.view.s,
          motionTimeS,
          nightGain,
          this.#storms,
        );

    if (
      (nightGain <= 0.001 || this.#sisters.length === 0) &&
      coronaStrength <= 0.001 &&
      activeMeteors === 0 &&
      activeStorms === 0
    ) {
      return;
    }

    if (
      !fillCameraFrustumBasis(
        ctx.view.yaw,
        ctx.view.pitch,
        ctx.view.fovRad,
        fbW,
        fbH,
        this.#frustum,
      )
    ) {
      return;
    }

    const d = this.#uniforms;
    let quadCount = 0;

    // 1. Distant sister rings (pre-transformed from inertial frame into local sky frame on CPU).
    const sisterFirst = 0;
    if (nightGain > 0.001 && this.#sisters.length > 0) {
      const ca = Math.cos(inertialAngle);
      const sa = Math.sin(inertialAngle);
      for (let i = 0; i < this.#sisters.length && quadCount < MAX_QUADS; i++) {
        const sRing = this.#sisters[i];
        if (!sRing || sRing.brightness <= 0.001) continue;
        // R(+inertialAngle) maps inertial `centerDir` so `dot(dir, cLocal) == dot(R(-a)*dir, centerDir)`.
        const cx = ca * sRing.centerDir[0] + sa * sRing.centerDir[2];
        const cy = sRing.centerDir[1];
        const cz = -sa * sRing.centerDir[0] + ca * sRing.centerDir[2];
        const qOff = 8 + quadCount * QUAD_FLOATS;
        const boundRad = Math.min(sRing.angularRadiusRad * 1.45 + 0.02, 1.5);
        if (!projectConeNdcBounds(this.#frustum, cx, cy, cz, boundRad, d, qOff)) continue;

        const ax = ca * sRing.axis[0] + sa * sRing.axis[2];
        const ay = sRing.axis[1];
        const az = -sa * sRing.axis[0] + ca * sRing.axis[2];
        const dotAC = ax * cx + ay * cy + az * cz;
        let px = ax - cx * dotAC;
        let py = ay - cy * dotAC;
        let pz = az - cz * dotAC;
        const pLen = Math.hypot(px, py, pz);
        if (pLen > 1e-4) {
          px /= pLen;
          py /= pLen;
          pz /= pLen;
        } else {
          writeNormalizedCrossFallback(cx, cy, cz, 0, 1, 0, d, qOff + 8);
          px = d[qOff + 8] ?? 0;
          py = d[qOff + 9] ?? 1;
          pz = d[qOff + 10] ?? 0;
        }
        const foreshorten = Math.min(0.72, Math.max(0.16, Math.abs(dotAC)));
        const brightGain = sRing.brightness * nightGain;

        d[qOff + 4] = cx;
        d[qOff + 5] = cy;
        d[qOff + 6] = cz;
        d[qOff + 7] = sRing.angularRadiusRad;
        d[qOff + 8] = px;
        d[qOff + 9] = py;
        d[qOff + 10] = pz;
        d[qOff + 11] = 1 / foreshorten;
        d[qOff + 12] = sRing.tintRGB[0] * brightGain;
        d[qOff + 13] = sRing.tintRGB[1] * brightGain;
        d[qOff + 14] = sRing.tintRGB[2] * brightGain;
        d[qOff + 15] = sRing.sunPhase;
        d[qOff + 16] = QUAD_KIND_SISTER;
        d[qOff + 17] = Math.cos(boundRad);
        d[qOff + 18] = 0;
        d[qOff + 19] = 0;
        quadCount++;
      }
    }

    const sisterCount = quadCount - sisterFirst;

    // 2. Oblique grazing meteoroids (3-sphere capsule bound culled per slot).
    const meteorFirst = quadCount;
    if (activeMeteors > 0 && nightGain > 0.001) {
      const tmp = this.#meteorRectTmp;
      for (let i = 0; i < this.#meteors.length && quadCount < MAX_QUADS; i++) {
        const m = this.#meteors[i];
        if (!m?.active || Math.max(m.r, m.g, m.b) <= 0.001) continue;
        const tailStart = Math.max(0, m.uHead - Math.max(m.tailFrac, 0.05));
        const s0 = (tailStart - 0.08) * m.arcLenRad;
        const s2 = (m.uHead + 0.08) * m.arcLenRad;
        const sMid = 0.5 * (s0 + s2);
        const halfArc = 0.5 * (s2 - s0);
        const rCap = 0.032 + 0.125 * halfArc * halfArc;

        const qOff = 8 + quadCount * QUAD_FLOATS;
        let x0 = 1;
        let y0 = 1;
        let x1 = -1;
        let y1 = -1;
        let fullFallback = false;
        for (let k = 0; k < 3; k++) {
          const ang = k === 0 ? s0 : k === 1 ? sMid : s2;
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          if (
            !projectConeNdcBounds(
              this.#frustum,
              m.startX * ca + m.tanX * sa,
              m.startY * ca + m.tanY * sa,
              m.startZ * ca + m.tanZ * sa,
              rCap,
              tmp,
              0,
            )
          ) {
            fullFallback = true;
            break;
          }
          const tx0 = tmp[0] ?? -1;
          const ty0 = tmp[1] ?? -1;
          const tx1 = tmp[2] ?? 1;
          const ty1 = tmp[3] ?? 1;
          if (tx0 === -1 && ty0 === -1 && tx1 === 1 && ty1 === 1) {
            fullFallback = true;
            break;
          }
          if (tx0 < x0) x0 = tx0;
          if (ty0 < y0) y0 = ty0;
          if (tx1 > x1) x1 = tx1;
          if (ty1 > y1) y1 = ty1;
        }
        if (!fullFallback && x0 < x1 && y0 < y1) {
          d[qOff] = x0;
          d[qOff + 1] = y0;
          d[qOff + 2] = x1;
          d[qOff + 3] = y1;
        } else {
          const cMid = Math.cos(sMid);
          const sSin = Math.sin(sMid);
          const mx = m.startX * cMid + m.tanX * sSin;
          const my = m.startY * cMid + m.tanY * sSin;
          const mz = m.startZ * cMid + m.tanZ * sSin;
          const halfSpan = halfArc + 0.03;
          if (!projectConeNdcBounds(this.#frustum, mx, my, mz, halfSpan, d, qOff)) continue;
        }

        const headAng = m.uHead * m.arcLenRad;
        const ch = Math.cos(headAng);
        const sh = Math.sin(headAng);
        d[qOff + 4] = m.startX;
        d[qOff + 5] = m.startY;
        d[qOff + 6] = m.startZ;
        d[qOff + 7] = m.arcLenRad;
        d[qOff + 8] = m.tanX;
        d[qOff + 9] = m.tanY;
        d[qOff + 10] = m.tanZ;
        d[qOff + 11] = m.uHead;
        d[qOff + 12] = m.r;
        d[qOff + 13] = m.g;
        d[qOff + 14] = m.b;
        d[qOff + 15] = m.tailFrac;
        d[qOff + 16] = QUAD_KIND_METEOR;
        d[qOff + 17] = m.startX * ch + m.tanX * sh;
        d[qOff + 18] = m.startY * ch + m.tanY * sh;
        d[qOff + 19] = m.startZ * ch + m.tanZ * sh;
        quadCount++;
      }
    }

    const meteorCount = quadCount - meteorFirst;

    // 3. Distant dark-arch thunderstorm glows (tight 2.66*rad cone matches shader exp(-6.91) cutoff).
    const stormFirst = quadCount;
    if (activeStorms > 0) {
      for (let i = 0; i < this.#storms.length && quadCount < MAX_QUADS; i++) {
        const st = this.#storms[i];
        if (!st?.active || Math.max(st.r, st.g, st.b) <= 0.001) continue;
        const rad = Math.max(st.angularRadiusRad, 0.005);
        const maxAng = Math.min(rad * 2.66, 3.0);
        const qOff = 8 + quadCount * QUAD_FLOATS;
        if (
          !projectConeNdcBounds(
            this.#frustum,
            st.dirX,
            st.dirY,
            st.dirZ,
            Math.min(maxAng + 0.012, 1.5),
            d,
            qOff,
          )
        ) {
          continue;
        }
        d[qOff + 4] = st.dirX;
        d[qOff + 5] = st.dirY;
        d[qOff + 6] = st.dirZ;
        d[qOff + 7] = rad;
        d[qOff + 8] = st.r;
        d[qOff + 9] = st.g;
        d[qOff + 10] = st.b;
        d[qOff + 11] = Math.cos(maxAng);
        d[qOff + 12] = 1 / (rad * rad);
        d[qOff + 13] = 0;
        d[qOff + 14] = 0;
        d[qOff + 15] = 0;
        d[qOff + 16] = QUAD_KIND_STORM;
        d[qOff + 17] = 0;
        d[qOff + 18] = 0;
        d[qOff + 19] = 0;
        quadCount++;
      }
    }

    const stormCount = quadCount - stormFirst;

    // 4. Shadow-plate diamond-ring solar corona during partial occultation.
    const coronaFirst = quadCount;
    if (coronaStrength > 0.001 && quadCount < MAX_QUADS) {
      const c = this.#corona;
      const alpha = Math.max(c.starAlpha, 0.003);
      const maxCone =
        c.diamondFlare > 0.005
          ? Math.min(alpha * 14.0 + 0.025, 0.65)
          : Math.min(alpha * 11.5 + 0.02, 0.55);
      const qOff = 8 + quadCount * QUAD_FLOATS;
      if (projectConeNdcBounds(this.#frustum, c.starX, c.starY, c.starZ, maxCone + 0.02, d, qOff)) {
        d[qOff + 4] = c.starX;
        d[qOff + 5] = c.starY;
        d[qOff + 6] = c.starZ;
        d[qOff + 7] = alpha;
        d[qOff + 8] = c.r;
        d[qOff + 9] = c.g;
        d[qOff + 10] = c.b;
        d[qOff + 11] = Math.cos(maxCone);
        d[qOff + 12] = c.diamondX;
        d[qOff + 13] = c.diamondY;
        d[qOff + 14] = c.diamondZ;
        d[qOff + 15] = c.diamondFlare;
        d[qOff + 16] = QUAD_KIND_CORONA;
        writeNormalizedCrossFallback(
          c.starX,
          c.starY,
          c.starZ,
          c.diamondX,
          c.diamondY,
          c.diamondZ,
          d,
          qOff + 17,
        );
        quadCount++;
      }
    }
    const coronaCount = quadCount - coronaFirst;

    if (quadCount === 0) return;

    this.#segFirst[0] = sisterFirst;
    this.#segCount[0] = sisterCount;
    this.#segFirst[1] = meteorFirst;
    this.#segCount[1] = meteorCount;
    this.#segFirst[2] = stormFirst;
    this.#segCount[2] = stormCount;
    this.#segFirst[3] = coronaFirst;
    this.#segCount[3] = coronaCount;

    let minNdcX = 1;
    let minNdcY = 1;
    let maxNdcX = -1;
    let maxNdcY = -1;
    for (let i = 0; i < quadCount; i++) {
      const qOff = 8 + i * QUAD_FLOATS;
      const x0 = d[qOff] ?? -1;
      const y0 = d[qOff + 1] ?? -1;
      const x1 = d[qOff + 2] ?? 1;
      const y1 = d[qOff + 3] ?? 1;
      if (x0 < minNdcX) minNdcX = x0;
      if (y0 < minNdcY) minNdcY = y0;
      if (x1 > maxNdcX) maxNdcX = x1;
      if (y1 > maxNdcY) maxNdcY = y1;
    }

    const x0 = Math.max(0, Math.floor((minNdcX * 0.5 + 0.5) * fbW));
    const x1 = Math.min(fbW, Math.ceil((maxNdcX * 0.5 + 0.5) * fbW));
    const y0 = Math.max(0, Math.floor((0.5 - maxNdcY * 0.5) * fbH));
    const y1 = Math.min(fbH, Math.ceil((0.5 - minNdcY * 0.5) * fbH));
    const scX = x0;
    const scY = y0;
    const scW = x1 - x0;
    const scH = y1 - y0;
    if (scW <= 0 || scH <= 0) return;

    // vec4 0: cam (camSNorm, eh, rc, cCyl)
    d[0] = this.#skyCamScratch[0] ?? 0;
    d[1] = this.#skyCamScratch[1] ?? 0;
    d[2] = this.#skyCamScratch[2] ?? 1;
    d[3] = this.#skyCamScratch[3] ?? 0;
    // vec4 1: band (halfWOverR, rOverHalfW, u0Norm, quadCount)
    d[4] = this.#skyCamScratch[4] ?? 0;
    d[5] = this.#skyCamScratch[5] ?? 0;
    d[6] = this.#skyCamScratch[6] ?? 0;
    d[7] = quadCount;

    const shared = hifiCtx.sharedColorPass;
    const sharedEncoder = shared?.encoder ?? null;
    const ownPass = !shared?.hasDepth;
    if (!this.#layout || !ctx.frameUniforms) return;
    if (ownPass) {
      if (
        !ctx.colorView ||
        !ctx.depthView ||
        !ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function'
      ) {
        return;
      }
    } else if (!sharedEncoder) {
      return;
    }

    const uploadBytes = (HEADER_VEC4S + quadCount * QUAD_VEC4S) * 16;
    device.queue.writeBuffer(paramsBuffer, 0, d.buffer, d.byteOffset, uploadBytes);

    if (this.#boundFrameUniforms !== ctx.frameUniforms || !this.#bindGroup) {
      this.#bindGroup = device.createBindGroup({
        label: 'sky-delighters',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    let pass: GPURenderPassEncoder | null = null;
    let scissorApplied = false;
    try {
      if (ownPass) {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      } else {
        pass = sharedEncoder;
      }
      if (!pass) return;
      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      const clipScissor = (scW < fbW || scH < fbH) && typeof pass.setScissorRect === 'function';
      if (clipScissor) {
        pass.setScissorRect(scX, scY, scW, scH);
        scissorApplied = true;
      }
      const archInside = (this.#skyCamScratch[3] ?? 0) >= 0;
      pass.setBindGroup(0, this.#bindGroup);
      let boundPipe: GPURenderPipeline | null = null;
      let runPipe: GPURenderPipeline | null = null;
      let runFirst = 0;
      let runCount = 0;
      let draws = 0;
      for (let i = 0; i < 4; i++) {
        const c = this.#segCount[i] ?? 0;
        if (c <= 0) continue;
        const f = this.#segFirst[i] ?? 0;
        const p = this.#resolveSpecPipeline(device, pipeline, i, archInside);
        if (p === runPipe && runFirst + runCount === f) {
          runCount += c;
        } else {
          if (runPipe !== null && runCount > 0) {
            if (runPipe !== boundPipe) {
              pass.setPipeline(runPipe);
              boundPipe = runPipe;
            }
            pass.draw(6, runCount, 0, runFirst);
            draws++;
          }
          runPipe = p;
          runFirst = f;
          runCount = c;
        }
      }
      if (runPipe !== null && runCount > 0) {
        if (runPipe !== boundPipe) {
          pass.setPipeline(runPipe);
        }
        pass.draw(6, runCount, 0, runFirst);
        draws++;
      }
      this.lastDrawCalls = draws;
    } finally {
      if (ownPass) {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
          this.#depth.view = undefined as unknown as GPUTextureView;
        }
      } else if (scissorApplied && pass) {
        pass.setScissorRect(0, 0, fbW, fbH);
      }
    }
  }

  #resolveSpecPipeline(
    device: GPUDevice,
    fallback: GPURenderPipeline,
    kind: number,
    archInside: boolean,
  ): GPURenderPipeline {
    const slot =
      kind === QUAD_KIND_SISTER
        ? archInside
          ? 1
          : 0
        : kind === QUAD_KIND_STORM
          ? archInside
            ? 3
            : 2
          : kind === QUAD_KIND_METEOR
            ? 4
            : 5;
    const cached = this.#specPipes[slot];
    if (cached) return cached;

    const module = this.#module;
    const layout = this.#pipelineLayout;
    if (
      !this.#specPending[slot] &&
      module &&
      layout &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      this.#specPending[slot] = true;
      const token = this.#initToken;
      const useArchInside = kind === QUAD_KIND_SISTER || kind === QUAD_KIND_STORM;
      const fragConstants: Record<string, number> = useArchInside
        ? { SD_KIND: kind, SD_ARCH_INSIDE: archInside ? 1 : 0 }
        : { SD_KIND: kind };
      const specPromise: Promise<void> = device
        .createRenderPipelineAsync({
          label: `sky-delighters-kind-${kind}`,
          layout,
          vertex: { module, entryPoint: 'vs', constants: { SD_KIND: kind } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: fragConstants,
            targets: COLOR_TARGETS,
          },
          primitive: { topology: 'triangle-list' },
          depthStencil: DEPTH_STENCIL_STATE,
        })
        .then(
          (compiled) => {
            this.#pendingSpecPromises.delete(specPromise);
            if (this.#initToken !== token || this.#destroyed || this.#device !== device) {
              return;
            }
            this.#specPipes[slot] = compiled;
            this.#specPending[slot] = false;
          },
          () => {
            this.#pendingSpecPromises.delete(specPromise);
            if (this.#initToken === token) {
              this.#specPending[slot] = false;
            }
          },
        );
      this.#pendingSpecPromises.add(specPromise);
    }
    return fallback;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors so remaining handles still clear.
    }
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#module = null;
    this.#pipelineLayout = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(false);
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    this.#usingF16 = false;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#ring = null;
    this.#sisters = [];
    this.#device = null;
  }
}

export function createSkyDelightersPass(options?: SkyDelightersPassOptions): SkyDelightersPass {
  return new SkyDelightersPass(options);
}

const create: RenderPassFactory = () => createSkyDelightersPass();
export default create;
