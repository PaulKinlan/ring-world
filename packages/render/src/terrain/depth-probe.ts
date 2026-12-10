// On-demand depth buffer height probe pass (order 250, runs only in tests & workbench GPU check).
// Reads a small grid of pixels from `ctx.depthView` (depth32float, reversed Z), unprojects
// camera-relative 3D positions via `frame.invViewProj`, and inverts the exact cylinder
// mapping on CPU in float64 to compare drawn ground heights directly against `heightAt`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';

const PROBE_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct ProbeReq {
  // xy: pixel coordinates (u32 packed as f32), zw: unused
  coords: array<vec4<f32>, 16>,
  count: vec4<u32>,
};

struct ProbeOut {
  // xyz: camera-relative 3D position (m), w: raw reversed-Z depth (0 = miss)
  hits: array<vec4<f32>, 16>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> req: ProbeReq;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var<storage, read_write> outBuf: ProbeOut;

@compute @workgroup_size(16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= req.count.x) { return; }
  let dims = max(vec2<i32>(textureDimensions(depthTex, 0)), vec2<i32>(1, 1));
  let px = clamp(i32(req.coords[idx].x), 0, dims.x - 1);
  let py = clamp(i32(req.coords[idx].y), 0, dims.y - 1);
  let d = textureLoad(depthTex, vec2<i32>(px, py), 0);
  if (d <= 0.0) {
    outBuf.hits[idx] = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return;
  }
  let invDims = 1.0 / vec2<f32>(dims);
  let ndcX = ((f32(px) + 0.5) * invDims.x) * 2.0 - 1.0;
  let ndcY = 1.0 - ((f32(py) + 0.5) * invDims.y) * 2.0;
  let unproj = frame.invViewProj * vec4<f32>(ndcX, ndcY, d, 1.0);
  if (abs(unproj.w) <= 1e-6) {
    outBuf.hits[idx] = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return;
  }
  let pos = unproj.xyz / unproj.w;
  outBuf.hits[idx] = vec4<f32>(pos, d);
}
`;

export interface DepthHeightSample {
  px: number;
  py: number;
  hit: boolean;
  depth: number;
  /** Signed arc distance from camera along s (m). */
  ds: number;
  /** Signed distance from camera along u (m). */
  du: number;
  /** Ring coordinates of the drawn hit point. */
  ts0: number;
  s: number;
  u: number;
  /** Height of the drawn pixel above datum (m), reconstructed from reversed-Z depth. */
  drawnH: number;
}

/** Inverts exact inner-cylinder placement in float64 without catastrophic cancellation. */
export function invertCylinder(
  x: number,
  y: number,
  z: number,
  camH: number,
  radiusM: number,
): { ds: number; du: number; h: number } {
  const theta = Math.atan2(x, radiusM - camH - z);
  const sinHalf = Math.sin(0.5 * theta);
  const cosTheta = Math.cos(theta);
  const h = (camH + z - 2 * radiusM * sinHalf * sinHalf) / cosTheta;
  return { ds: radiusM * theta, du: y, h };
}

interface PendingRead {
  coords: readonly (readonly [number, number])[];
  resolve(samples: DepthHeightSample[]): void;
  reject(err: unknown): void;
}

/** Diagnostic pass (order 250) that stays completely idle unless `samplePixels()` is called. */
export class DepthProbePass implements RenderPass {
  readonly name = 'depth-probe';
  readonly order = 250;

  #device: GPUDevice | null = null;
  #pipeline: GPUComputePipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #reqBuf: GPUBuffer | null = null;
  #outBuf: GPUBuffer | null = null;
  #readBuf: GPUBuffer | null = null;
  #pending: PendingRead | null = null;
  #reading = false;
  #initToken = 0;
  #readGen = 0;
  readonly #reqData = new Float32Array(17 * 4);
  readonly #reqU32 = new Uint32Array(this.#reqData.buffer);
  readonly #passDesc: GPUComputePassDescriptor = { label: 'depth-probe' };

  #destroyGpuResources(): void {
    this.#reqBuf?.destroy();
    this.#outBuf?.destroy();
    this.#readBuf?.destroy();
    this.#reqBuf = null;
    this.#outBuf = null;
    this.#readBuf = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.#destroyGpuResources();
    this.#reading = false;
    this.#readGen++;
    const token = ++this.#initToken;
    const stageCompute = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
    const bufUniformCopyDst =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        : 0x0040 | 0x0008;
    const bufStorageCopySrc =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
        : 0x0080 | 0x0004;
    const bufCopyDstMapRead =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
        : 0x0008 | 0x0001;
    const layout = device.createBindGroupLayout({
      label: 'depth-probe',
      entries: [
        { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 2, visibility: stageCompute, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: stageCompute, buffer: { type: 'storage' } },
      ],
    });
    const module = device.createShaderModule({ label: 'depth-probe', code: PROBE_WGSL });
    const pipeline = await device.createComputePipelineAsync({
      label: 'depth-probe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'main' },
    });
    if (token !== this.#initToken) return;
    let reqBuf: GPUBuffer | null = null;
    let outBuf: GPUBuffer | null = null;
    let readBuf: GPUBuffer | null = null;
    try {
      reqBuf = device.createBuffer({
        label: 'depth-probe req',
        size: this.#reqData.byteLength,
        usage: bufUniformCopyDst,
      });
      outBuf = device.createBuffer({
        label: 'depth-probe out',
        size: 16 * 16,
        usage: bufStorageCopySrc,
      });
      readBuf = device.createBuffer({
        label: 'depth-probe readback',
        size: 16 * 16,
        usage: bufCopyDstMapRead,
      });
    } catch (err) {
      readBuf?.destroy();
      outBuf?.destroy();
      reqBuf?.destroy();
      throw err;
    }
    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#reqBuf = reqBuf;
    this.#outBuf = outBuf;
    this.#readBuf = readBuf;
  }

  setRing(_ring: RingSpec): void {}

  /** Queues a one-shot depth readback on the next encoded frame (up to 16 pixel coordinates). */
  samplePixels(coords: readonly (readonly [number, number])[]): Promise<DepthHeightSample[]> {
    if (this.#pending || this.#reading) {
      return Promise.reject(new Error('depth probe already in flight'));
    }
    const capped = coords.slice(0, 16);
    return new Promise((resolve, reject) => {
      this.#pending = { coords: capped, resolve, reject };
    });
  }

  encode(ctx: FrameContext): void {
    const req = this.#pending;
    if (!req || this.#reading) return;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const reqBuf = this.#reqBuf;
    const outBuf = this.#outBuf;
    const readBuf = this.#readBuf;
    if (!device || !pipeline || !layout || !reqBuf || !outBuf || !readBuf) return;
    const hifi = ctx as {
      targets?: {
        internalWidth?: number;
        internalHeight?: number;
        outputWidth?: number;
        outputHeight?: number;
      };
    };
    const rawW = hifi.targets?.internalWidth ?? ctx.width;
    const rawH = hifi.targets?.internalHeight ?? ctx.height;
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW < 1 || rawH < 1) return;
    const width = Math.floor(rawW);
    const height = Math.floor(rawH);
    const rawOutW = hifi.targets?.outputWidth ?? ctx.width;
    const rawOutH = hifi.targets?.outputHeight ?? ctx.height;
    const outW = Number.isFinite(rawOutW) && rawOutW >= 1 ? Math.floor(rawOutW) : width;
    const outH = Number.isFinite(rawOutH) && rawOutH >= 1 ? Math.floor(rawOutH) : height;
    const scaleX = outW > 0 ? width / outW : 1;
    const scaleY = outH > 0 ? height / outH : 1;

    this.#pending = null;
    this.#reading = true;
    const readGen = this.#readGen;

    const n = req.coords.length;
    this.#reqData.fill(0);
    for (let i = 0; i < n; i++) {
      const pair = req.coords[i] as readonly [number, number];
      const px = Number.isFinite(pair[0]) ? pair[0] : 0;
      const py = Number.isFinite(pair[1]) ? pair[1] : 0;
      this.#reqData[i * 4] = Math.max(0, Math.min(width - 1, Math.floor(px * scaleX)));
      this.#reqData[i * 4 + 1] = Math.max(0, Math.min(height - 1, Math.floor(py * scaleY)));
    }
    this.#reqU32[16 * 4] = n >>> 0;

    let pass: GPUComputePassEncoder | null = null;
    try {
      device.queue.writeBuffer(reqBuf, 0, this.#reqData);
      const bg = device.createBindGroup({
        label: 'depth-probe',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: reqBuf } },
          { binding: 2, resource: ctx.depthView },
          { binding: 3, resource: { buffer: outBuf } },
        ],
      });
      pass = ctx.encoder.beginComputePass(this.#passDesc);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(1);
      pass.end();
      pass = null;
      ctx.encoder.copyBufferToBuffer(outBuf, 0, readBuf, 0, 16 * 16);
    } catch (err) {
      pass?.end();
      if (readGen === this.#readGen) this.#reading = false;
      req.reject(err);
      throw err;
    }

    const camTs0 = ctx.view.ts0;
    const camS = ctx.view.s;
    const camU = ctx.view.u;
    const camH = ctx.view.h;
    const radiusM = ctx.ring.radiusM;
    const C = ctx.ring.circumferenceM;
    const tiles0 = C / TILE_BASE_M;

    // Defer until after Renderer.frame() calls device.queue.submit() synchronously in this turn.
    queueMicrotask(() => {
      if (readGen !== this.#readGen || this.#device !== device || this.#readBuf !== readBuf) {
        if (readGen === this.#readGen) this.#reading = false;
        req.reject(new Error('depth probe destroyed'));
        return;
      }
      void device.queue
        .onSubmittedWorkDone()
        .then(() => {
          if (readGen !== this.#readGen || this.#readBuf !== readBuf) {
            throw new Error('depth probe destroyed');
          }
          return readBuf.mapAsync(GPUMapMode.READ);
        })
        .then(() => {
          let out: DepthHeightSample[];
          try {
            const data = new Float32Array(readBuf.getMappedRange());
            out = [];
            for (let i = 0; i < n; i++) {
              const pair = req.coords[i] as readonly [number, number];
              const x = data[i * 4] ?? 0;
              const y = data[i * 4 + 1] ?? 0;
              const z = data[i * 4 + 2] ?? 0;
              const depth = data[i * 4 + 3] ?? 0;
              if (depth <= 0) {
                out.push({
                  px: pair[0],
                  py: pair[1],
                  hit: false,
                  depth: 0,
                  ds: 0,
                  du: 0,
                  ts0: camTs0,
                  s: camS,
                  u: camU,
                  drawnH: 0,
                });
                continue;
              }
              const inv = invertCylinder(x, y, z, camH, radiusM);
              const sTotal = camS + inv.ds;
              const carry = Math.floor(sTotal / TILE_BASE_M);
              const ts0 = (((camTs0 + carry) % tiles0) + tiles0) % tiles0;
              const s = sTotal - carry * TILE_BASE_M;
              out.push({
                px: pair[0],
                py: pair[1],
                hit: true,
                depth,
                ds: inv.ds,
                du: inv.du,
                ts0,
                s,
                u: camU + inv.du,
                drawnH: inv.h,
              });
            }
          } finally {
            readBuf.unmap();
          }
          if (readGen === this.#readGen) this.#reading = false;
          req.resolve(out);
        })
        .catch((err) => {
          if (readGen === this.#readGen) this.#reading = false;
          req.reject(err);
        });
    });
  }

  destroy(): void {
    this.#initToken++;
    this.#readGen++;
    this.#reading = false;
    this.#pending?.reject(new Error('depth probe destroyed'));
    this.#pending = null;
    this.#destroyGpuResources();
  }
}
