// Additive night-sky & eclipse spectacles pass (`?flags=sky-delighters`, #192 PR 1).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Runs at order 265
// right after `SkyPass` (260) and before `scene-copy` (270) / `atmosphere` (300), using hardware
// early-Z (`depthCompare: 'equal'`, `depthReadOnly: true`) so opaque terrain/trees/groundcover
// skip fragment shading completely. Zero cost when the flag is off or during bright daylight.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { writeSkyCameraUniforms } from '../sky/geometry.ts';
import delightersBodyWgsl from './delighters.wgsl?raw';
import {
  computeNightGain,
  computeSisterRings,
  createArchStormPool,
  createCoronaParams,
  createMeteorPool,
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

/** Full composed WGSL source for the sky delighters pass. */
export const SKY_DELIGHTERS_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${delightersBodyWgsl}`;

const UNIFORM_VEC4S = 6 + MAX_SISTER_RINGS * 3 + MAX_METEOR_SLOTS * 3 + MAX_ARCH_STORMS * 2;
const UNIFORM_FLOATS = UNIFORM_VEC4S * 4;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

export interface SkyDelightersDebugOverride {
  /** Override night visibility in `[0, 1]` for deterministic tests/workbenches. */
  readonly nightGain?: number;
  /** Override partial-eclipse `sunVisible` in `[0, 1]` for deterministic corona tests. */
  readonly sunVisible?: number;
}

export class SkyDelightersPass implements RenderPass {
  readonly name = 'sky-delighters';
  readonly order = SKY_DELIGHTERS_PASS_ORDER;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #sisters: readonly SisterRingSpec[] = [];
  #override: SkyDelightersDebugOverride | null = null;
  #destroyed = false;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #skyCamScratch = new Float32Array(16);
  readonly #uniforms = new Float32Array(UNIFORM_FLOATS);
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

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: SkyDelightersDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    this.#device = device;
    this.#ring = ring;
    this.#sisters = computeSisterRings(ring.seed);

    const module = device.createShaderModule({
      label: 'sky-delighters',
      code: SKY_DELIGHTERS_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'sky-delighters',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.#layout = layout;
    this.#paramsBuffer = device.createBuffer({
      label: 'sky-delighters-uniforms',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#pipeline = device.createRenderPipeline({
      label: 'sky-delighters',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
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
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'equal',
      },
    });
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#sisters = computeSisterRings(ring.seed);
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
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
      !Number.isFinite(ctx.view.h)
    ) {
      return;
    }

    const halfW = 0.5 * ring.widthM;
    const camUClamped = Math.min(halfW, Math.max(-halfW, ctx.view.u));
    const sample = this.#lightSample;
    lightAtInto(ring, absS(ctx.view), camUClamped, timeS, sample);
    const ov = this.#override;
    if (ov?.sunVisible !== undefined) sample.sunVisible = ov.sunVisible;

    const nightGain =
      ov?.nightGain !== undefined ? ov.nightGain : computeNightGain(sample.skyLight);
    const coronaStrength = evaluateCoronaInto(ring, sample, this.#corona);
    if (nightGain <= 0.001 && coronaStrength <= 0.001) return;

    writeSkyCameraUniforms(
      ring,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      ctx.view.h,
      timeS,
      0,
      this.#skyCamScratch,
      0,
    );
    const inertialAngle = this.#skyCamScratch[15] ?? 0;
    const activeMeteors = evaluateMeteorsInto(ring.seed, timeS, nightGain, this.#meteors);
    const activeStorms = evaluateArchStormsInto(
      ring,
      ctx.view.ts0,
      ctx.view.s,
      timeS,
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

    const d = this.#uniforms;
    d.fill(0);
    // vec4 0: cam (camSNorm, eh, rc, cCyl)
    d[0] = this.#skyCamScratch[0] ?? 0;
    d[1] = this.#skyCamScratch[1] ?? 0;
    d[2] = this.#skyCamScratch[2] ?? 1;
    d[3] = this.#skyCamScratch[3] ?? 0;
    // vec4 1: band (halfWOverR, rOverHalfW, u0Norm, nightGain)
    d[4] = this.#skyCamScratch[4] ?? 0;
    d[5] = this.#skyCamScratch[5] ?? 0;
    d[6] = this.#skyCamScratch[6] ?? 0;
    d[7] = nightGain;
    // vec4 2: rotCount (cos, sin, activeMeteors, sisterCount)
    d[8] = Math.cos(inertialAngle);
    d[9] = Math.sin(inertialAngle);
    d[10] = activeMeteors;
    d[11] = this.#sisters.length;
    // vec4 3: starDirAlpha
    d[12] = this.#corona.starX;
    d[13] = this.#corona.starY;
    d[14] = this.#corona.starZ;
    d[15] = this.#corona.starAlpha;
    // vec4 4: coronaColor
    d[16] = this.#corona.r;
    d[17] = this.#corona.g;
    d[18] = this.#corona.b;
    d[19] = coronaStrength;
    // vec4 5: diamondMeta
    d[20] = this.#corona.diamondX;
    d[21] = this.#corona.diamondY;
    d[22] = this.#corona.diamondZ;
    d[23] = activeStorms;

    // Pack sister rings (6 vec4s = floats 24..47).
    let off = 24;
    for (let i = 0; i < MAX_SISTER_RINGS; i++) {
      const sRing = this.#sisters[i];
      if (sRing) {
        d[off] = sRing.centerDir[0];
        d[off + 1] = sRing.centerDir[1];
        d[off + 2] = sRing.centerDir[2];
        d[off + 3] = sRing.angularRadiusRad;
        d[off + 4] = sRing.axis[0];
        d[off + 5] = sRing.axis[1];
        d[off + 6] = sRing.axis[2];
        d[off + 7] = sRing.brightness;
        d[off + 8] = sRing.tintRGB[0];
        d[off + 9] = sRing.tintRGB[1];
        d[off + 10] = sRing.tintRGB[2];
        d[off + 11] = sRing.sunPhase;
      }
      off += 12;
    }

    // Pack active meteors densely into slots 0..activeMeteors-1 (12 vec4s = floats 48..95).
    let mWrite = 0;
    for (let i = 0; i < this.#meteors.length && mWrite < MAX_METEOR_SLOTS; i++) {
      const m = this.#meteors[i];
      if (!m?.active) continue;
      const mOff = 48 + mWrite * 12;
      d[mOff] = m.startX;
      d[mOff + 1] = m.startY;
      d[mOff + 2] = m.startZ;
      d[mOff + 3] = m.arcLenRad;
      d[mOff + 4] = m.tanX;
      d[mOff + 5] = m.tanY;
      d[mOff + 6] = m.tanZ;
      d[mOff + 7] = m.uHead;
      d[mOff + 8] = m.r;
      d[mOff + 9] = m.g;
      d[mOff + 10] = m.b;
      d[mOff + 11] = m.tailFrac;
      mWrite++;
    }

    // Pack active arch storms densely into slots 0..activeStorms-1 (4 vec4s = floats 96..111).
    let sWrite = 0;
    for (let i = 0; i < this.#storms.length && sWrite < MAX_ARCH_STORMS; i++) {
      const st = this.#storms[i];
      if (!st?.active) continue;
      const sOff = 96 + sWrite * 8;
      d[sOff] = st.dirX;
      d[sOff + 1] = st.dirY;
      d[sOff + 2] = st.dirZ;
      d[sOff + 3] = st.angularRadiusRad;
      d[sOff + 4] = st.r;
      d[sOff + 5] = st.g;
      d[sOff + 6] = st.b;
      d[sOff + 7] = 0;
      sWrite++;
    }

    device.queue.writeBuffer(paramsBuffer, 0, d.buffer, d.byteOffset, UNIFORM_BYTES);

    if (this.#boundFrameUniforms !== ctx.frameUniforms || !this.#bindGroup) {
      if (!this.#layout) return;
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

    this.#color.view = ctx.colorView;
    this.#depth.view = ctx.depthView;
    const pass = ctx.encoder.beginRenderPass(this.#passDesc);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.#bindGroup);
    pass.draw(3);
    pass.end();
    this.lastDrawCalls = 1;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#pipeline = null;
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

const create: RenderPassFactory = () => new SkyDelightersPass();
export default create;
