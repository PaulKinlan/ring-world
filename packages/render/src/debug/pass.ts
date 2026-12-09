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
  let miss = dir.z >= -1e-4 || camH <= 0.0;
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
  let clip = frame.viewProj * vec4<f32>(p, 1.0);
  if (miss) { discard; }
  var o: FOut;
  o.color = vec4<f32>(c, 1.0);
  let clipValidW = abs(clip.w) > 1e-6;
  let safeClipW = select(1.0, clip.w, clipValidW);
  o.depth = clamp(select(0.0, clip.z / safeClipW, clipValidW), 0.0, 1.0);
  return o;
}
`;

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

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    const layout = device.createBindGroupLayout({
      label: 'debug grid',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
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
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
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
    const device = this.#device;
    if (!device || !this.#pipeline || !this.#layout || !this.#params) return;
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
    d[1] = toZero;
    d[2] = u;
    d[3] = h;
    device.queue.writeBuffer(this.#params, 0, d);
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      pass = ctx.encoder.beginRenderPass(this.#desc);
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
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    safeDestroy(params);
  }
}

const factory: RenderPassFactory = () => new DebugGridPass();
export default factory;
