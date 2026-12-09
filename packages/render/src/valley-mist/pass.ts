// Auto-discovered Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist pass (`?flags=valley-mist`).
// Runs at order 302 (strictly after AtmospherePass 300 and before WaterfallsPass 305 / CloudsPass 310),
// coalescing directly into `ctx.sharedColorPass` with premultiplied alpha blending, hardware
// early-Z sky culling (`depthCompare: 'less'` vs `z = 1e-6`), conditional `shader-f16` execution
// with pure-`f32` fallback, zero extra textures, and zero per-frame heap allocations.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { computeAtmosWarmth } from '../atmosphere/lut.ts';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  computeValleyMistStrength,
  packValleyMistUniforms,
  shouldSkipValleyMist,
} from './model.ts';
import {
  VALLEY_MIST_FLAG,
  VALLEY_MIST_PASS_ORDER,
  VALLEY_MIST_UNIFORM_BYTES,
  VALLEY_MIST_UNIFORM_FLOATS,
  type ValleyMistDebugOverride,
  type ValleyMistOptions,
} from './types.ts';
import valleyMistBodyWgsl from './valley-mist.wgsl?raw';

/** Feature flag gating this pass (`?flags=valley-mist`). */
export const flag = VALLEY_MIST_FLAG;

const VM_TYPES_RE = /\/\/ @VM_TYPES_START[\s\S]*?\/\/ @VM_TYPES_END/;
const VM_F16_HELPERS_RE = /\/\/ @VM_F16_HELPERS_START[\s\S]*?\/\/ @VM_F16_HELPERS_END/;

const VM_F16_TYPES_BLOCK = /* wgsl */ `// @VM_TYPES_START
alias vm_f = f16;
alias vm_v3 = vec3<f16>;
alias vm_v4 = vec4<f16>;
// @VM_TYPES_END`;

const VM_F16_HELPERS_BLOCK = /* wgsl */ `// @VM_F16_HELPERS_START
fn vmHashU(hIn: u32) -> u32 {
  var h = (hIn ^ (hIn >> 13u)) * 1274126177u;
  return h ^ (h >> 16u);
}

fn vmVnoise2(p: vec2<f32>, saltK: u32) -> f16 {
  let f = floor(p);
  let i = vec2<i32>(i32(f.x), i32(f.y));
  let u = vec2<f16>(p - f);
  let s = u * u * (vec2<f16>(3.0h) - 2.0h * u);
  let hx0 = bitcast<u32>(i.x) * 374761393u;
  let hx1 = hx0 + 374761393u;
  let hyBase = bitcast<u32>(i.y) * 668265263u;
  let hy0 = hyBase ^ saltK;
  let hy1 = (hyBase + 668265263u) ^ saltK;
  let ha = vmHashU(hx0 ^ hy0);
  let hb = vmHashU(hx1 ^ hy0);
  let hc = vmHashU(hx0 ^ hy1);
  let hd = vmHashU(hx1 ^ hy1);
  // Zero-swizzle IEEE-754 f16 bitcast into [1.0h, 2.0h); -1.0h folded into 0.16h + 0.42h * wisp.
  let ac = bitcast<vec2<f16>>(0x3c003c00u | ((ha >> 14u) & 0x03ffu) | ((hc << 2u) & 0x03ff0000u));
  let bd = bitcast<vec2<f16>>(0x3c003c00u | ((hb >> 14u) & 0x03ffu) | ((hd << 2u) & 0x03ff0000u));
  let row = mix(ac, bd, s.x);
  return mix(row.x, row.y, s.y);
}

fn vmWispWeight(p: vec2<f32>) -> vm_f {
  let n0 = vmVnoise2(p, 31u * 2246822519u);
  let p1 = vec2<f32>(p.x * 2.04 - p.y * 0.41, p.x * 0.41 + p.y * 2.04) + vec2<f32>(11.3, 5.7);
  let n1 = vmVnoise2(p1, 97u * 2246822519u);
  return 0.16h + 0.42h * (n0 * 0.64h + n1 * 0.36h);
}

fn vmAlphaFromTau(tau: vm_f, maxAlpha: vm_f) -> vm_f {
  return min(1.0h - exp2(-min(tau, 8.0h) * 1.442695h), maxAlpha);
}
// @VM_F16_HELPERS_END`;

/**
 * Composes `ValleyMistPass` WGSL source.
 * When `useShaderF16` is `true`, prepends `enable f16;` and narrows mist wisps, opacity, and
 * final lighting blend to `f16` while keeping ray unprojection, elevation, `avgExp`, lattice
 * integer hashing, and Mie phase denominators strictly in `f32`.
 */
export function buildValleyMistShaderWgsl(useShaderF16 = false): string {
  if (!useShaderF16) {
    return composeWgsl(FRAME_UNIFORMS_WGSL, valleyMistBodyWgsl);
  }
  if (!VM_TYPES_RE.test(valleyMistBodyWgsl) || !VM_F16_HELPERS_RE.test(valleyMistBodyWgsl)) {
    throw new Error('ValleyMistPass shader-f16 markers missing from valley-mist.wgsl');
  }
  const f16Body = valleyMistBodyWgsl
    .replace(VM_TYPES_RE, VM_F16_TYPES_BLOCK)
    .replace(VM_F16_HELPERS_RE, VM_F16_HELPERS_BLOCK);
  return `enable f16;\n${composeWgsl(FRAME_UNIFORMS_WGSL, f16Body)}`;
}

/** Full composed pure-`f32` WGSL source for `ValleyMistPass`. */
export const VALLEY_MIST_SHADER_WGSL = buildValleyMistShaderWgsl(false);

/**
 * Read-only `depth32float` stencil state with hardware early-Z sky rejection:
 * `vs` emits `z = 1e-6`, so `depthCompare: 'less'` passes iff `1e-6 < depthBuffer`, culling all
 * sky pixels (`depth <= 1e-6`) before fragment launch.
 */
const VALLEY_MIST_RO_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'less',
};

export { VALLEY_MIST_PASS_ORDER };

export class ValleyMistPass implements RenderPass {
  readonly name = 'valley-mist';
  readonly order = VALLEY_MIST_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion = false;
  #explicitTimeS: number | null = null;
  #debugOverride: ValleyMistDebugOverride | null = null;

  readonly #uniforms = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
  readonly #scratchLight = createLightSample();
  readonly #sunDirScratch: [number, number, number] = [0, 0, 1];
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthStencilAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last frame issued a fullscreen valley mist draw. */
  lastDrawn = false;
  /** True when the last frame coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** True when initialized against a device with `shader-f16` enabled. */
  lastShaderF16 = false;
  /** Last CPU encode duration in milliseconds. */
  lastEncodeCpuMs = 0;

  constructor(opts: ValleyMistOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'valley-mist',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthStencilAttachment,
    };
  }

  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = Boolean(enabled);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setAnimationTime(timeS: number | null): void {
    if (timeS !== null && !Number.isFinite(timeS)) return;
    this.#explicitTimeS = timeS;
  }

  setDebugOverride(override: ValleyMistDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const useShaderF16 = Boolean(device.features?.has('shader-f16'));
    const module = device.createShaderModule({
      label: 'valley-mist',
      code: buildValleyMistShaderWgsl(useShaderF16),
    });
    const layout = device.createBindGroupLayout({
      label: 'valley-mist',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const targets: GPUColorTargetState[] = [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: {
            srcFactor: 'one',
            dstFactor: 'one-minus-src-alpha',
            operation: 'add',
          },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      },
    ];
    const baseDesc: GPURenderPipelineDescriptor = {
      label: 'valley-mist',
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets,
        constants: { VM_EARLY_Z: 0 },
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };

    const createPipe = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));

    const depthless = await createPipe(baseDesc);
    if (token !== this.#initToken) {
      return;
    }

    const roDesc: GPURenderPipelineDescriptor = {
      ...baseDesc,
      label: 'valley-mist (ro-depth)',
      fragment: {
        module,
        entryPoint: 'fs',
        targets,
        constants: { VM_EARLY_Z: 1 },
      },
      depthStencil: VALLEY_MIST_RO_DEPTH_STENCIL,
    };
    const readOnlyDepth = await createPipe(roDesc);
    if (token !== this.#initToken) {
      return;
    }

    const paramsBuffer = device.createBuffer({
      label: 'valley-mist-uniforms',
      size: VALLEY_MIST_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this.#device = device;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = depthless;
    this.#readOnlyDepthPipeline = readOnlyDepth;
    this.lastShaderF16 = useShaderF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    const t0 = performance.now();
    this.lastDrawn = false;
    this.lastCoalesced = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring ?? ctx.ring;
    if (!device || !pipeline || !paramsBuffer || !ring) {
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : Number.NaN;
    const rawAbsS = absS(ctx.view);
    const camAbsS =
      Number.isFinite(rawAbsS) && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
        ? floorMod(rawAbsS, ring.circumferenceM)
        : 0;
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const lightTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    lightAtInto(ring, camAbsS, camU, lightTimeS, this.#scratchLight);

    const override = this.#debugOverride;
    const sunVis = Number.isFinite(this.#scratchLight.sunVisible)
      ? this.#scratchLight.sunVisible
      : 0;
    const skyLight = Number.isFinite(this.#scratchLight.skyLight) ? this.#scratchLight.skyLight : 0;
    const rawSunZ = Number.isFinite(this.#scratchLight.sunDirLocal[2])
      ? this.#scratchLight.sunDirLocal[2]
      : 1;
    const sunDirZ =
      override?.sunDirZ !== undefined && Number.isFinite(override.sunDirZ)
        ? override.sunDirZ
        : rawSunZ;

    if (shouldSkipValleyMist(ring, sunDirZ, camH, override)) {
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const mistStrength =
      override?.mistStrength !== undefined && Number.isFinite(override.mistStrength)
        ? override.mistStrength
        : computeValleyMistStrength(sunDirZ, sunVis, skyLight, ring.atmosphere.density);
    if (mistStrength <= 1e-4) {
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    this.#sunDirScratch[0] = this.#scratchLight.sunDirLocal[0];
    this.#sunDirScratch[1] = this.#scratchLight.sunDirLocal[1];
    this.#sunDirScratch[2] = sunDirZ;

    const warmth = computeAtmosWarmth(ring.light.kind, sunVis, sunDirZ);
    const rawAnimTimeS =
      override?.timeS ??
      this.#explicitTimeS ??
      (ctx as FrameContext & { waterTimeS?: number }).waterTimeS ??
      ctx.timeS;
    const animTimeS = Number.isFinite(rawAnimTimeS) ? rawAnimTimeS : 0;
    const rawWindS = (ctx as FrameContext & { windS?: number }).windS;
    const rawWindU = (ctx as FrameContext & { windU?: number }).windU;

    packValleyMistUniforms(this.#uniforms, {
      camAbsS,
      camU,
      camH,
      animTimeS,
      mistStrength,
      sunDir: this.#sunDirScratch,
      sunVis,
      starRGB: ring.star.colorRGB,
      warmth: Number.isFinite(warmth) ? warmth : 0,
      tintRGB: ring.atmosphere.tintRGB,
      skyLight,
      windS: rawWindS !== undefined && Number.isFinite(rawWindS) ? rawWindS : 2.2,
      windU: rawWindU !== undefined && Number.isFinite(rawWindU) ? rawWindU : 0.6,
      radiusM: ring.radiusM,
      reducedMotion: this.#reducedMotion,
    });
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) {
        this.lastEncodeCpuMs = performance.now() - t0;
        return;
      }
      this.#bindGroup = device.createBindGroup({
        label: 'valley-mist',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawn = true;
      this.lastCoalesced = true;
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthStencilAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(this.#readOnlyDepthPipeline ?? pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
      this.lastDrawn = true;
    } finally {
      rp?.end();
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      this.#depthStencilAttachment.view = undefined as unknown as GPUTextureView;
    }
    this.lastEncodeCpuMs = performance.now() - t0;
  }

  destroy(): void {
    ++this.#initToken;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthStencilAttachment.view = undefined as unknown as GPUTextureView;
    this.lastShaderF16 = false;
    this.#device = null;
  }
}

export function createValleyMistPass(opts: ValleyMistOptions = {}): ValleyMistPass {
  return new ValleyMistPass(opts);
}

const factory: RenderPassFactory = () => createValleyMistPass();
export default factory;
