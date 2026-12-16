// Test pattern (plan section 8): an endless grid on the foundation datum (h = 0) with the
// ring's axes, behind `?flags=debug-grid`. Every workbench uses it to see that the camera,
// the floating origin and reversed-Z depth are right before any real pass exists.
//
// Lines every 1, 10 and 100 m along s and u. The centre line (u = 0) is red, the s = 0
// seam is green, so crossing the seam of the ring is visible. The grid is ray-cast per
// pixel from the inverse view-projection, so it has no vertices to rebase, and it writes
// depth so later passes can test against it.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';

export const flag = 'debug-grid';

/**
 * Pass order for `DebugGridPass`: after every scene pass (`PASS_ORDER.clouds = 310`) so
 * opaque geometry, water, atmosphere and clouds depth-test cleanly against the `h = 0`
 * datum grid, and strictly before `PASS_ORDER.resolve` (800) and `PASS_ORDER.post` (850)
 * so M1.5 TAA resolve and post-processing capture and tone-map its HDR (`rgba16float`)
 * output in `ctx.colorView` instead of presenting an earlier snapshot (#455).
 * `PASS_ORDER.debug` (900) stays reserved for post-presentation overlay debug passes.
 */
export const DEBUG_GRID_ORDER = PASS_ORDER.resolve - 10;

export const DEBUG_GRID_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
struct Grid {
  // x: origin absolute s mod 1000 (m); y: signed distance from the origin to s = 0 (m);
  // z: origin u (m); w: origin h (m).
  origin: vec4<f32>,
};
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> grid: Grid;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VOut {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o: VOut;
  o.pos = vec4<f32>(p, 0.0, 1.0);
  o.ndc = p;
  return o;
}

fn lines(coord: vec2<f32>, spacing: f32) -> f32 {
  let c = coord / spacing;
  let w = fwidth(c);
  let g = abs(fract(c - 0.5) - 0.5) / max(w, vec2<f32>(1e-6));
  return 1.0 - min(min(g.x, g.y), 1.0);
}

fn axis(d: f32) -> f32 {
  let w = fwidth(d);
  return 1.0 - min(abs(d) / max(w * 1.5, 1e-6), 1.0);
}

struct FOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
};

@fragment
fn fs(in: VOut) -> FOut {
  // A point on the near plane (depth 1 in reversed Z); the camera is at the origin.
  let near = frame.invViewProj * vec4<f32>(in.ndc, 1.0, 1.0);
  let nearValidW = abs(near.w) > 1e-12;
  let safeNearW = select(1.0, near.w, nearValidW);
  let rawDir = select(vec3<f32>(0.0, 0.0, 1.0), near.xyz / safeNearW, nearValidW);
  let dirLen2 = dot(rawDir, rawDir);
  let dir = select(vec3<f32>(0.0, 0.0, 1.0), rawDir * inverseSqrt(max(dirLen2, 1e-8)), dirLen2 > 1e-8);
  // The camera's height above h = 0.
  let camH = grid.origin.w + frame.originToCamera.z;
  // Derivatives below need uniform control flow, so a miss is discarded only at the end.
  // Ordered comparisons reject NaN/+Inf on Metal 3 fast-math so degenerate inputs always discard.
  let hit = (dir.z < -1e-4) && (camH > 0.0) && (camH <= 1e12);
  let miss = !hit;
  let safeNegZ = max(-dir.z, 1e-4);
  let t = select(camH / safeNegZ, 1.0, miss);
  let p = dir * t;
  // Ground coordinates, relative to the origin then to the 1000 m grid cell.
  let rel = p.xy + frame.originToCamera.xy;
  let sGrid = rel.x + grid.origin.x;
  let u = rel.y + grid.origin.z;
  let fade = exp(-t * 0.0015);
  var c = vec3<f32>(0.03, 0.035, 0.04);
  c += vec3<f32>(0.10) * lines(vec2<f32>(sGrid, u), 1.0) * exp(-t * 0.02);
  c += vec3<f32>(0.35) * lines(vec2<f32>(sGrid, u), 10.0) * exp(-t * 0.004);
  c += vec3<f32>(1.20) * lines(vec2<f32>(sGrid, u), 100.0) * fade;
  c = mix(c, vec3<f32>(3.0, 0.2, 0.15), axis(u) * fade);
  c = mix(c, vec3<f32>(0.2, 3.0, 0.3), axis(rel.x - grid.origin.y) * fade);
  // Metal-3-safe ordered range check: maps NaN, negative, or runaway HDR channels to 0.
  let safeC = select(vec3<f32>(0.0), c, (c >= vec3<f32>(0.0)) & (c <= vec3<f32>(16.0)));
  let clip = frame.viewProj * vec4<f32>(p, 1.0);
  if (miss) { discard; }
  var o: FOut;
  o.color = vec4<f32>(safeC, 1.0);
  let clipValidW = abs(clip.w) > 1e-6;
  let safeClipW = select(1.0, clip.w, clipValidW);
  let rawDepth = select(0.0, clip.z / safeClipW, clipValidW);
  let depthFinite = (rawDepth >= -1e20) && (rawDepth <= 1e20);
  o.depth = select(0.0, clamp(rawDepth, 0.0, 1.0), depthFinite);
  return o;
}
`;

// Spec-defined WebGPU bitflag fallbacks so DebugGridPass initializes cleanly in headless
// Node runtimes where browser WebGPU globals are absent.
const GPU_SHADER_STAGE_FRAGMENT = 0x2;
const GPU_BUFFER_USAGE_COPY_DST = 0x8;
const GPU_BUFFER_USAGE_UNIFORM = 0x40;
const MAX_GRID_F32_COORD = 1e20;

function gpuShaderStageFragment(): number {
  return (
    (globalThis as { GPUShaderStage?: { FRAGMENT?: number } }).GPUShaderStage?.FRAGMENT ??
    GPU_SHADER_STAGE_FRAGMENT
  );
}

function gpuUniformCopyDstUsage(): number {
  const usage = (globalThis as { GPUBufferUsage?: { UNIFORM?: number; COPY_DST?: number } })
    .GPUBufferUsage;
  return (
    (usage?.UNIFORM ?? GPU_BUFFER_USAGE_UNIFORM) | (usage?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST)
  );
}

function clampGridF32(v: number): number {
  const clamped = Math.max(-MAX_GRID_F32_COORD, Math.min(MAX_GRID_F32_COORD, v));
  return clamped === 0 ? 0 : clamped;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

class DebugGridPass implements RenderPass {
  readonly name = 'debug';
  readonly order = DEBUG_GRID_ORDER;
  #device: GPUDevice | null = null;
  #initToken = 0;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #params: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundTo: GPUBuffer | null = null;
  readonly #data = new Float32Array(4);
  readonly #dataU32 = new Uint32Array(this.#data.buffer);
  readonly #uploadedU32 = new Uint32Array(4);
  #hasUploaded = false;
  #lastUploadedBytes = 0;
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #desc: GPURenderPassDescriptor = {
    label: 'debug grid',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };

  /** Bytes uploaded to the uniform buffer on the most recent encode() call (0 on steady-state skip). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    const fragmentStage = gpuShaderStageFragment();
    const layout = device.createBindGroupLayout({
      label: 'debug grid',
      entries: [
        { binding: 0, visibility: fragmentStage, buffer: { type: 'uniform' } },
        { binding: 1, visibility: fragmentStage, buffer: { type: 'uniform' } },
      ],
    });
    const module = device.createShaderModule({ label: 'debug grid', code: DEBUG_GRID_WGSL });
    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'debug grid',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    };
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);
    if (this.#initToken !== token) return;
    let params: GPUBuffer;
    try {
      params = device.createBuffer({
        label: 'debug grid params',
        size: 16,
        usage: gpuUniformCopyDstUsage(),
      });
    } catch (err) {
      if (this.#initToken === token) this.destroy();
      throw err;
    }
    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#params = params;
  }

  setRing(_ring: RingSpec): void {}

  encode(ctx: FrameContext): void {
    this.#lastUploadedBytes = 0;
    const device = this.#device;
    if (!device || !this.#pipeline || !this.#layout || !this.#params) return;
    if (!ctx?.encoder || !ctx.frameUniforms || !ctx.colorView || !ctx.depthView) return;
    // In float64 here, so the shader sees only small numbers.
    const C = ctx.ring?.circumferenceM;
    const absS = ctx.origin?.absS;
    const u = ctx.origin?.u;
    const h = ctx.origin?.h;
    if (
      typeof C !== 'number' ||
      !Number.isFinite(C) ||
      !(C > 0) ||
      typeof absS !== 'number' ||
      !Number.isFinite(absS) ||
      typeof u !== 'number' ||
      !Number.isFinite(u) ||
      typeof h !== 'number' ||
      !Number.isFinite(h)
    ) {
      return;
    }
    if (this.#boundTo !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'debug grid',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#params } },
        ],
      });
      this.#boundTo = ctx.frameUniforms;
    }
    const d = this.#data;
    let sMod = absS % 1000;
    if (sMod < 0) sMod += 1000;
    if (sMod >= 1000 || sMod === 0) sMod = 0;
    d[0] = sMod;
    const rem = absS % C;
    let toZero = rem === 0 ? 0 : rem > 0 ? C - rem : -rem;
    if (toZero > C * 0.5) toZero -= C;
    d[1] = clampGridF32(toZero);
    d[2] = clampGridF32(u);
    d[3] = clampGridF32(h);

    const cur = this.#dataU32;
    const prev = this.#uploadedU32;
    const dirty =
      !this.#hasUploaded ||
      cur[0] !== prev[0] ||
      cur[1] !== prev[1] ||
      cur[2] !== prev[2] ||
      cur[3] !== prev[3];
    if (dirty) {
      device.queue.writeBuffer(this.#params, 0, d);
      prev[0] = cur[0] ?? 0;
      prev[1] = cur[1] ?? 0;
      prev[2] = cur[2] ?? 0;
      prev[3] = cur[3] ?? 0;
      this.#hasUploaded = true;
      this.#lastUploadedBytes = d.byteLength;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      const targets = (ctx as HifiFrameContext).targets;
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      pass = ctx.encoder.beginRenderPass(this.#desc);
      applySharedColorViewport(
        pass,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(3);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    const params = this.#params;
    this.#initToken++;
    this.#params = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundTo = null;
    this.#hasUploaded = false;
    this.#lastUploadedBytes = 0;
    this.#uploadedU32.fill(0);
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    safeDestroy(params);
  }
}

const factory: RenderPassFactory = () => new DebugGridPass();
export default factory;
