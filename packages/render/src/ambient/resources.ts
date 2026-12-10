// Per-device `@group(2)` bind-group registry and WGSL include helper for `#158 render-ambient`,
// matching the `ShadowResources.for(device)` / `shadowAtWgsl(1)` convention agreed with `#152`
// (`render-hifi-integration`) so lit passes (`terrain`, `trees`, `groundcover`) stay collision-free
// across groups 0 (pass), 1 (shadows), 2 (ambient), and 3 (surface materials).
//
// Defaults safely to a 1x1 stand-in packed texture with `gtaoStrength = 0` whenever
// `?flags=render-ambient` is disabled or the renderer runs on the `laptop` tier.
import { NEAR_M } from '../frame/camera.ts';
import ambientAtWgsl from './ambient-at.wgsl?raw';

/** Reserved bind-group index for ambient occlusion across M1.5 lit passes. */
export const AMBIENT_BIND_GROUP = 2;

/**
 * Pure occlusion helper WGSL stripped of the zero-binding `ambientAt` compatibility stub so
 * `ambientSampleWgsl(group)` can declare the real bound 3-arg `ambientAt` without redefinition.
 */
const STUB_MARKER = '// @ambient-stub-begin';
const AMBIENT_HELPERS_WGSL = ambientAtWgsl.includes(STUB_MARKER)
  ? ambientAtWgsl.slice(0, ambientAtWgsl.indexOf(STUB_MARKER))
  : ambientAtWgsl;

/**
 * Returns self-contained WGSL binding `AmbientResources.for(device).layout` at `@group(group)`
 * (default `AMBIENT_BIND_GROUP = 2`) and defining `ambientAt(screenUv, bakedHorizonAo, linearDepthM)`.
 */
export function ambientSampleWgsl(group: number = AMBIENT_BIND_GROUP): string {
  const g = Number.isFinite(group) ? Math.max(0, Math.floor(group)) : AMBIENT_BIND_GROUP;
  return `${AMBIENT_HELPERS_WGSL}
@group(${g}) @binding(0) var<uniform> ambientSampleParams: vec4<f32>;
@group(${g}) @binding(1) var ambientPackedTex: texture_2d<u32>;

fn ambientAt(screenUv: vec2<f32>, bakedHorizonAo: f32, linearDepthM: f32) -> f32 {
  return ambientAtExplicit(
    screenUv,
    bakedHorizonAo,
    linearDepthM,
    ambientSampleParams.x,
    ambientPackedTex,
  );
}
`;
}

const REGISTRY = new WeakMap<GPUDevice, AmbientResources>();

const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore lost-device / double-destroy errors during teardown.
  }
}

/** Per-device `@group(2)` layout and auto-defaulting cached bind groups updated by `AmbientPass`. */
export class AmbientResources {
  readonly layout: GPUBindGroupLayout;
  readonly #device: GPUDevice;
  readonly #paramsBuf: GPUBuffer;
  readonly #paramsF32 = new Float32Array([0, NEAR_M, 0, 0]);
  readonly #fallbackTex: GPUTexture;
  readonly #fallbackView: GPUTextureView;
  readonly #fallbackBg: GPUBindGroup;
  readonly #bgCache = new WeakMap<GPUTextureView, GPUBindGroup>();
  #currentBg: GPUBindGroup;
  #lastStrength = 0;
  #refCount = 0;
  #destroyed = false;

  private constructor(device: GPUDevice) {
    this.#device = device;
    this.layout = device.createBindGroupLayout({
      label: 'ambient shared resources',
      entries: [
        { binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'uint', viewDimension: '2d' },
        },
      ],
    });
    this.#paramsBuf = device.createBuffer({
      label: 'ambient sample params',
      size: 16,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    let fallbackTex: GPUTexture | null = null;
    try {
      device.queue.writeBuffer(this.#paramsBuf, 0, this.#paramsF32);
      fallbackTex = device.createTexture({
        label: 'ambient fallback packed',
        size: { width: 1, height: 1 },
        format: 'r32uint',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      this.#fallbackTex = fallbackTex;
      this.#fallbackView = this.#fallbackTex.createView();
      this.#fallbackBg = this.#makeBindGroup(this.#fallbackView, 'ambient sample fallback');
      this.#currentBg = this.#fallbackBg;
    } catch (err) {
      safeDestroy(fallbackTex);
      safeDestroy(this.#paramsBuf);
      throw err;
    }
  }

  static for(device: GPUDevice): AmbientResources {
    let inst = REGISTRY.get(device);
    if (!inst || inst.#destroyed) {
      inst = new AmbientResources(device);
      REGISTRY.set(device, inst);
    }
    return inst;
  }

  /** Acquires a refcounted handle to the per-device `AmbientResources`. Call `.release()` on destroy. */
  static acquire(device: GPUDevice): AmbientResources {
    return AmbientResources.for(device).retain();
  }

  /** Whether GPU buffers and textures held by this instance have been destroyed. */
  get destroyed(): boolean {
    return this.#destroyed;
  }

  /** Active bind group matching `this.layout` (neutral stand-in when GTAO is inactive). */
  get bindGroup(): GPUBindGroup {
    return this.#currentBg;
  }

  /**
   * Neutral `1x1` stand-in bind group that never points at transient GTAO history textures.
   * Prepasses (`PASS_ORDER.prepass`) bind this so `AmbientPass` can safely destroy and resize
   * history targets later in the same command encoder before lit draws run.
   */
  get fallbackBindGroup(): GPUBindGroup {
    return this.#fallbackBg;
  }

  /** Current GTAO blend strength published to lit shaders (`0` = baked horizon occlusion only). */
  get gtaoStrength(): number {
    return this.#lastStrength;
  }

  /** Increments the holder refcount. Matches `ShadowResources.retain()`. */
  retain(): this {
    if (this.#destroyed) {
      throw new Error('Cannot retain destroyed AmbientResources');
    }
    this.#refCount += 1;
    return this;
  }

  /** Decrements the holder refcount and destroys GPU resources when the last holder releases. */
  release(): void {
    if (this.#destroyed) return;
    if (this.#refCount > 0) {
      this.#refCount -= 1;
    }
    if (this.#refCount === 0) {
      this.destroy();
    }
  }

  /** Destroys GPU resources immediately and evicts this instance from the device registry. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#refCount = 0;
    if (REGISTRY.get(this.#device) === this) {
      REGISTRY.delete(this.#device);
    }
    this.#currentBg = this.#fallbackBg;
    this.#lastStrength = 0;
    safeDestroy(this.#paramsBuf);
    safeDestroy(this.#fallbackTex);
  }

  /** Publishes the current frame's half-res packed `(ao, linZ)` view with zero steady-state allocs. */
  setPacked(view: GPUTextureView | null, gtaoStrength: number): void {
    if (this.#destroyed) return;
    const clamped =
      view && Number.isFinite(gtaoStrength) ? Math.max(0, Math.min(1, gtaoStrength)) : 0;
    if (clamped !== this.#lastStrength) {
      this.#lastStrength = clamped;
      this.#paramsF32[0] = clamped;
      this.#device.queue.writeBuffer(this.#paramsBuf, 0, this.#paramsF32);
    }
    if (!view || clamped <= 0) {
      this.#currentBg = this.#fallbackBg;
      return;
    }
    let bg = this.#bgCache.get(view);
    if (!bg) {
      bg = this.#makeBindGroup(view, 'ambient sample packed');
      this.#bgCache.set(view, bg);
    }
    this.#currentBg = bg;
  }

  /** Reverts lit-pass binding to the neutral baked-horizon-only stand-in (e.g. pass destroy). */
  clear(): void {
    this.setPacked(null, 0);
  }

  #makeBindGroup(view: GPUTextureView, label: string): GPUBindGroup {
    return this.#device.createBindGroup({
      label,
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.#paramsBuf } },
        { binding: 1, resource: view },
      ],
    });
  }
}
