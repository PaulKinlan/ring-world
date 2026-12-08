// On-demand 1x1 compute readback helper for `?flags=shader-debug` (#265).
// Allocates GPU resources lazily on the first probe request and dispatches work only on
// frames with a pending request (zero GPU or memory overhead while idle).
import { FRAME_UNIFORMS_WGSL, type ShaderDebugProbe } from '@arcward/core';
import commonWgsl from './common.wgsl?raw';
import probeBodyWgsl from './probe.wgsl?raw';

export const SHADER_DEBUG_PROBE_WGSL = `${FRAME_UNIFORMS_WGSL}\n${commonWgsl}\n${probeBodyWgsl}`;

const PROBE_BYTES = 32; // vec4 posDepth + vec4 normalValid

interface PendingProbe {
  readonly normX: number;
  readonly normY: number;
  readonly resolve: (probe: ShaderDebugProbe | null) => void;
}

/** Clamps a normalized viewport coordinate into `[0, 1]`, defaulting non-finite values to center. */
export function clampProbeCoord(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

/** Decodes the 8-float GPU compute probe output buffer into a typed `ShaderDebugProbe`. */
export function decodeProbeReadback(
  normX: number,
  normY: number,
  data: Float32Array,
): ShaderDebugProbe {
  const depth = data[3] ?? 0;
  if (!(depth > 0)) {
    return {
      normX,
      normY,
      depth: 0,
      distanceM: Number.POSITIVE_INFINITY,
      worldPos: null,
      normal: null,
    };
  }
  const wx = data[0] ?? 0;
  const wy = data[1] ?? 0;
  const wz = data[2] ?? 0;
  const validNormal = (data[7] ?? 0) > 0.5;
  return {
    normX,
    normY,
    depth,
    distanceM: Math.hypot(wx, wy, wz),
    worldPos: [wx, wy, wz],
    normal: validNormal ? [data[4] ?? 0, data[5] ?? 0, data[6] ?? 0] : null,
  };
}

export class ShaderDebugProbeSampler {
  #device: GPUDevice | null = null;
  #pipeline: GPUComputePipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #reqBuf: GPUBuffer | null = null;
  #outBuf: GPUBuffer | null = null;
  #readBuf: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;

  readonly #reqData = new Float32Array(4);
  #pending: PendingProbe | null = null;
  #queued: PendingProbe | null = null;
  #reading = false;
  #destroyed = false;
  #gen = 0;

  get hasPending(): boolean {
    return this.#pending !== null && !this.#reading && !this.#destroyed;
  }

  /** Queues a 1x1 depth/normal readback at `[normX, normY]`. Supersedes stale unsubmitted requests. */
  request(normX: number, normY: number): Promise<ShaderDebugProbe | null> {
    if (this.#destroyed) return Promise.resolve(null);
    const nx = clampProbeCoord(normX);
    const ny = clampProbeCoord(normY);
    return new Promise((resolve) => {
      const next: PendingProbe = { normX: nx, normY: ny, resolve };
      if (this.#reading || this.#pending !== null) {
        // Coalesce unencoded/queued probes so rapid pointer scrubs never queue unbounded work.
        this.#queued?.resolve(null);
        this.#queued = next;
        if (!this.#reading) {
          this.#pending?.resolve(null);
          this.#pending = this.#queued;
          this.#queued = null;
        }
        return;
      }
      this.#pending = next;
    });
  }

  encode(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    frameUniforms: GPUBuffer,
    depthView: GPUTextureView,
  ): void {
    if (this.#destroyed || this.#reading || !this.#pending) return;
    if (this.#device !== device) {
      this.#releaseGpuResources();
      this.#initGpuResources(device);
    }
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const reqBuf = this.#reqBuf;
    const outBuf = this.#outBuf;
    const readBuf = this.#readBuf;
    if (!pipeline || !layout || !reqBuf || !outBuf || !readBuf) return;

    if (
      !this.#bindGroup ||
      this.#boundUniforms !== frameUniforms ||
      this.#boundDepthView !== depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'shader-debug probe',
        layout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: reqBuf } },
          { binding: 2, resource: depthView },
          { binding: 3, resource: { buffer: outBuf } },
        ],
      });
      this.#boundUniforms = frameUniforms;
      this.#boundDepthView = depthView;
    }

    const req = this.#pending;
    this.#pending = null;
    this.#reading = true;
    const gen = this.#gen;

    this.#reqData[0] = req.normX;
    this.#reqData[1] = req.normY;
    this.#reqData[2] = 0;
    this.#reqData[3] = 0;
    device.queue.writeBuffer(reqBuf, 0, this.#reqData);

    const pass = encoder.beginComputePass({ label: 'shader-debug-probe' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this.#bindGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(outBuf, 0, readBuf, 0, PROBE_BYTES);

    const finishRead = () => {
      this.#reading = false;
      if (!this.#destroyed && gen === this.#gen && !this.#pending && this.#queued) {
        this.#pending = this.#queued;
        this.#queued = null;
      }
    };

    // Defer readback until after Renderer.frame() submits the command buffer synchronously.
    queueMicrotask(() => {
      if (this.#destroyed || gen !== this.#gen || this.#readBuf !== readBuf) {
        finishRead();
        req.resolve(null);
        return;
      }
      void device.queue
        .onSubmittedWorkDone()
        .then(() => {
          if (this.#destroyed || gen !== this.#gen || this.#readBuf !== readBuf) return;
          return readBuf.mapAsync(GPUMapMode.READ);
        })
        .then(() => {
          if (this.#destroyed || gen !== this.#gen || this.#readBuf !== readBuf) {
            finishRead();
            req.resolve(null);
            return;
          }
          const copy = new Float32Array(8);
          copy.set(new Float32Array(readBuf.getMappedRange(), 0, 8));
          readBuf.unmap();
          finishRead();
          req.resolve(decodeProbeReadback(req.normX, req.normY, copy));
        })
        .catch(() => {
          try {
            if (readBuf.mapState === 'mapped') readBuf.unmap();
          } catch {
            // Buffer may already be destroyed on device loss.
          }
          finishRead();
          req.resolve(null);
        });
    });
  }

  destroy(): void {
    this.#destroyed = true;
    this.#gen++;
    this.#pending?.resolve(null);
    this.#pending = null;
    this.#queued?.resolve(null);
    this.#queued = null;
    this.#reading = false;
    this.#releaseGpuResources();
  }

  #initGpuResources(device: GPUDevice): void {
    this.#device = device;
    const layout = device.createBindGroupLayout({
      label: 'shader-debug probe',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const module = device.createShaderModule({
      label: 'shader-debug probe',
      code: SHADER_DEBUG_PROBE_WGSL,
    });
    this.#pipeline = device.createComputePipeline({
      label: 'shader-debug probe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module, entryPoint: 'probe' },
    });
    this.#layout = layout;
    this.#reqBuf = device.createBuffer({
      label: 'shader-debug probe req',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#outBuf = device.createBuffer({
      label: 'shader-debug probe out',
      size: PROBE_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.#readBuf = device.createBuffer({
      label: 'shader-debug probe read',
      size: PROBE_BYTES,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
  }

  #releaseGpuResources(): void {
    this.#reqBuf?.destroy();
    this.#outBuf?.destroy();
    this.#readBuf?.destroy();
    this.#reqBuf = null;
    this.#outBuf = null;
    this.#readBuf = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundUniforms = null;
    this.#boundDepthView = null;
    this.#device = null;
  }
}
