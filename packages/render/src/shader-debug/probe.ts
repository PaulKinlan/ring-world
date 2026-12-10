// On-demand 1x1 compute readback helper for `?flags=shader-debug` (#265).
// Allocates GPU resources lazily on the first probe request and dispatches work only on
// frames with a pending request (zero GPU or memory overhead while idle).
import { FRAME_UNIFORMS_WGSL, type ShaderDebugProbe } from '@arcward/core';
import commonWgsl from './common.wgsl?raw';
import probeBodyWgsl from './probe.wgsl?raw';

export const SHADER_DEBUG_PROBE_WGSL = `${FRAME_UNIFORMS_WGSL}\n${commonWgsl}\n${probeBodyWgsl}`;

const PROBE_BYTES = 32; // vec4 posDepth + vec4 normalValid

// Spec-defined WebGPU bitflag fallbacks for headless Node runtimes without browser globals.
const GPU_SHADER_STAGE_COMPUTE = 0x4;
const GPU_BUFFER_USAGE_MAP_READ = 0x1;
const GPU_BUFFER_USAGE_COPY_SRC = 0x4;
const GPU_BUFFER_USAGE_COPY_DST = 0x8;
const GPU_BUFFER_USAGE_UNIFORM = 0x40;
const GPU_BUFFER_USAGE_STORAGE = 0x80;
const GPU_MAP_MODE_READ = 0x1;

function gpuShaderStageCompute(): number {
  return (
    (globalThis as { GPUShaderStage?: { COMPUTE?: number } }).GPUShaderStage?.COMPUTE ??
    GPU_SHADER_STAGE_COMPUTE
  );
}

function gpuBufferUsageBits(): {
  UNIFORM: number;
  COPY_DST: number;
  STORAGE: number;
  COPY_SRC: number;
  MAP_READ: number;
} {
  const u = (
    globalThis as {
      GPUBufferUsage?: {
        UNIFORM?: number;
        COPY_DST?: number;
        STORAGE?: number;
        COPY_SRC?: number;
        MAP_READ?: number;
      };
    }
  ).GPUBufferUsage;
  return {
    UNIFORM: u?.UNIFORM ?? GPU_BUFFER_USAGE_UNIFORM,
    COPY_DST: u?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST,
    STORAGE: u?.STORAGE ?? GPU_BUFFER_USAGE_STORAGE,
    COPY_SRC: u?.COPY_SRC ?? GPU_BUFFER_USAGE_COPY_SRC,
    MAP_READ: u?.MAP_READ ?? GPU_BUFFER_USAGE_MAP_READ,
  };
}

function gpuMapModeRead(): number {
  return (globalThis as { GPUMapMode?: { READ?: number } }).GPUMapMode?.READ ?? GPU_MAP_MODE_READ;
}

interface PendingProbe {
  readonly normX: number;
  readonly normY: number;
  readonly resolve: (probe: ShaderDebugProbe | null) => void;
}

/** Clamps a normalized viewport coordinate into `[0, 1]`, defaulting non-finite values to center. */
export function clampProbeCoord(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  const clamped = Math.max(0, Math.min(1, value));
  return clamped === 0 ? 0 : clamped;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Decodes the 8-float GPU compute probe output buffer into a typed `ShaderDebugProbe`. */
export function decodeProbeReadback(
  normX: number,
  normY: number,
  data: Float32Array,
): ShaderDebugProbe {
  const safeNormX = clampProbeCoord(normX);
  const safeNormY = clampProbeCoord(normY);
  const depth = data?.[3] ?? 0;
  const wx = data?.[0] ?? 0;
  const wy = data?.[1] ?? 0;
  const wz = data?.[2] ?? 0;
  const dist = Math.hypot(wx, wy, wz);
  if (
    !Number.isFinite(depth) ||
    !(depth > 0) ||
    !Number.isFinite(wx) ||
    !Number.isFinite(wy) ||
    !Number.isFinite(wz) ||
    !Number.isFinite(dist)
  ) {
    return {
      normX: safeNormX,
      normY: safeNormY,
      depth: 0,
      distanceM: Number.POSITIVE_INFINITY,
      worldPos: null,
      normal: null,
    };
  }
  const nx = data?.[4] ?? 0;
  const ny = data?.[5] ?? 0;
  const nz = data?.[6] ?? 0;
  const validNormal =
    (data?.[7] ?? 0) > 0.5 && Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz);
  return {
    normX: safeNormX,
    normY: safeNormY,
    depth,
    distanceM: dist,
    worldPos: [wx, wy, wz],
    normal: validNormal ? [nx, ny, nz] : null,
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
  #active: PendingProbe | null = null;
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
    if (!device || !encoder || !frameUniforms || !depthView) {
      this.#failPendingProbes();
      return;
    }
    if (this.#device !== device) {
      this.#gen++;
      this.#releaseGpuResources();
      try {
        this.#initGpuResources(device);
      } catch {
        this.#failPendingProbes();
        return;
      }
    }
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const reqBuf = this.#reqBuf;
    const outBuf = this.#outBuf;
    const readBuf = this.#readBuf;
    if (!pipeline || !layout || !reqBuf || !outBuf || !readBuf) {
      this.#failPendingProbes();
      return;
    }

    if (
      !this.#bindGroup ||
      this.#boundUniforms !== frameUniforms ||
      this.#boundDepthView !== depthView
    ) {
      try {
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
      } catch {
        this.#bindGroup = null;
        this.#boundUniforms = null;
        this.#boundDepthView = null;
        this.#failPendingProbes();
        return;
      }
    }

    const req = this.#pending;
    this.#pending = null;
    this.#active = req;
    this.#reading = true;
    const gen = this.#gen;

    const finishRead = (result: ShaderDebugProbe | null) => {
      if (this.#active === req) this.#active = null;
      if (gen === this.#gen) {
        this.#reading = false;
        if (!this.#destroyed && !this.#pending && this.#queued) {
          this.#pending = this.#queued;
          this.#queued = null;
        }
      }
      req.resolve(result);
    };

    this.#reqData[0] = req.normX;
    this.#reqData[1] = req.normY;
    this.#reqData[2] = 0;
    this.#reqData[3] = 0;
    try {
      device.queue.writeBuffer(reqBuf, 0, this.#reqData);
      const pass = encoder.beginComputePass({ label: 'shader-debug-probe' });
      try {
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, this.#bindGroup);
        pass.dispatchWorkgroups(1);
      } finally {
        pass.end();
      }
      encoder.copyBufferToBuffer(outBuf, 0, readBuf, 0, PROBE_BYTES);
    } catch {
      finishRead(null);
      return;
    }

    const safeUnmap = () => {
      try {
        if (readBuf.mapState === 'mapped') readBuf.unmap();
      } catch {
        // Buffer may already be destroyed on device loss.
      }
    };

    // Defer readback until after Renderer.frame() submits the command buffer synchronously.
    queueMicrotask(() => {
      if (this.#destroyed || gen !== this.#gen || this.#readBuf !== readBuf) {
        finishRead(null);
        return;
      }
      let workDone: Promise<unknown>;
      try {
        workDone = Promise.resolve(device.queue.onSubmittedWorkDone());
      } catch {
        finishRead(null);
        return;
      }
      void workDone
        .then(() => {
          if (this.#destroyed || gen !== this.#gen || this.#readBuf !== readBuf) return false;
          return Promise.resolve(readBuf.mapAsync(gpuMapModeRead())).then(() => true);
        })
        .then((mapped) => {
          if (!mapped || this.#destroyed || gen !== this.#gen || this.#readBuf !== readBuf) {
            if (mapped) safeUnmap();
            finishRead(null);
            return;
          }
          const copy = new Float32Array(8);
          try {
            copy.set(new Float32Array(readBuf.getMappedRange(), 0, 8));
          } finally {
            safeUnmap();
          }
          finishRead(decodeProbeReadback(req.normX, req.normY, copy));
        })
        .catch(() => {
          safeUnmap();
          finishRead(null);
        });
    });
  }

  /** Resets sampler state for pass re-initialization after `destroy()` or device recovery. */
  reset(): void {
    this.#destroyed = false;
    this.#gen++;
    this.#pending?.resolve(null);
    this.#pending = null;
    this.#active?.resolve(null);
    this.#active = null;
    this.#queued?.resolve(null);
    this.#queued = null;
    this.#reading = false;
    this.#releaseGpuResources();
  }

  destroy(): void {
    this.#destroyed = true;
    this.#gen++;
    this.#pending?.resolve(null);
    this.#pending = null;
    this.#active?.resolve(null);
    this.#active = null;
    this.#queued?.resolve(null);
    this.#queued = null;
    this.#reading = false;
    this.#releaseGpuResources();
  }

  #failPendingProbes(): void {
    const pending = this.#pending;
    const queued = this.#queued;
    this.#pending = null;
    this.#queued = null;
    pending?.resolve(null);
    queued?.resolve(null);
  }

  #initGpuResources(device: GPUDevice): void {
    try {
      const computeStage = gpuShaderStageCompute();
      const usage = gpuBufferUsageBits();
      const layout = device.createBindGroupLayout({
        label: 'shader-debug probe',
        entries: [
          { binding: 0, visibility: computeStage, buffer: { type: 'uniform' } },
          { binding: 1, visibility: computeStage, buffer: { type: 'uniform' } },
          { binding: 2, visibility: computeStage, texture: { sampleType: 'depth' } },
          { binding: 3, visibility: computeStage, buffer: { type: 'storage' } },
        ],
      });
      const module = device.createShaderModule({
        label: 'shader-debug probe',
        code: SHADER_DEBUG_PROBE_WGSL,
      });
      const pipeline = device.createComputePipeline({
        label: 'shader-debug probe',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module, entryPoint: 'probe' },
      });
      this.#reqBuf = device.createBuffer({
        label: 'shader-debug probe req',
        size: 16,
        usage: usage.UNIFORM | usage.COPY_DST,
      });
      this.#outBuf = device.createBuffer({
        label: 'shader-debug probe out',
        size: PROBE_BYTES,
        usage: usage.STORAGE | usage.COPY_SRC,
      });
      this.#readBuf = device.createBuffer({
        label: 'shader-debug probe read',
        size: PROBE_BYTES,
        usage: usage.MAP_READ | usage.COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#device = device;
    } catch (err) {
      this.#releaseGpuResources();
      throw err;
    }
  }

  #releaseGpuResources(): void {
    const reqBuf = this.#reqBuf;
    const outBuf = this.#outBuf;
    const readBuf = this.#readBuf;
    this.#reqBuf = null;
    this.#outBuf = null;
    this.#readBuf = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundUniforms = null;
    this.#boundDepthView = null;
    this.#device = null;
    safeDestroy(reqBuf);
    safeDestroy(outBuf);
    safeDestroy(readBuf);
  }
}
