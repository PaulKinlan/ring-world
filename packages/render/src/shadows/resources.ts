// The GPU objects behind `shadowAt(...)`: the uniform block, the bind group layout and
// the bind group every lit pass binds. One per device, shared by the shadow pass (which
// fills it) and by the lit passes (which read it), so they never go out of step.
import {
  HF_SHADOW_FORMAT,
  SHADOW_BINDING,
  SHADOW_MAP_FORMAT,
  SHADOW_UNIFORM_FLOATS,
  SHADOW_UNIFORM_OFFSETS,
} from './layout.ts';

const BUFFER_UNIFORM_COPY_DST = 0x0040 | 0x0008;
const STAGE_VERTEX = 0x1;
const STAGE_FRAGMENT = 0x2;
const STAGE_COMPUTE = 0x4;
const TEX_BINDING_RENDER = 0x04 | 0x10;
const TEX_BINDING_COPY_DST = 0x04 | 0x02;

const byDevice = new WeakMap<GPUDevice, ShadowResources>();

export class ShadowResources {
  /**
   * The shadow uniform block on the CPU. `cascades` and `heightfield` write their own
   * fields (SHADOW_UNIFORM_OFFSETS) and call `markDirty()`; `flush()` uploads it.
   */
  readonly uniformData = new Float32Array(SHADOW_UNIFORM_FLOATS);
  readonly #uniformBits: Uint32Array;
  readonly #lastUploadedBits = new Uint32Array(SHADOW_UNIFORM_FLOATS);
  readonly uniformBuffer: GPUBuffer;
  /** Use at any group index in a lit pass's pipeline layout. Never changes. */
  readonly layout: GPUBindGroupLayout;
  readonly #device: GPUDevice;
  readonly #cascadeSampler: GPUSampler;
  readonly #linearSampler: GPUSampler;
  readonly #noCascades: GPUTexture;
  readonly #noHf: GPUTexture;
  readonly #white: GPUTexture;
  readonly #noCascadesView: GPUTextureView;
  readonly #noHfView: GPUTextureView;
  readonly #whiteView: GPUTextureView;
  #cascadeMap: GPUTextureView | null = null;
  #hfShadow: GPUTextureView | null = null;
  #cloudShadow: GPUTextureView | null = null;
  #contactShadow: GPUTextureView | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #dirty = true;
  #hasUploadedUniforms = false;
  #lastUploadedBytes = 0;
  #refCount = 0;
  #destroyed = false;

  /** The one instance for this device, created on first use. */
  static for(device: GPUDevice): ShadowResources {
    let r = byDevice.get(device);
    if (!r) {
      r = new ShadowResources(device);
      byDevice.set(device, r);
    }
    return r;
  }

  /**
   * Acquires a retained handle to this device's shared `ShadowResources`. Pair every call
   * with `release()` in the pass's `destroy()` so dropping one producer/consumer (e.g. a
   * failing `ShadowsPass`) keeps the stand-in resources alive for surviving lit passes.
   */
  static acquire(device: GPUDevice): ShadowResources {
    return ShadowResources.for(device).retain();
  }

  /** Whether the underlying GPU objects have been destroyed. */
  get destroyed(): boolean {
    return this.#destroyed;
  }

  /** Byte count uploaded by the most recent `flush()` call (`0` when clean or bit-identical). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** Increments the shared ownership reference count and returns `this`. */
  retain(): this {
    if (this.#destroyed) throw new Error('ShadowResources already destroyed');
    this.#refCount++;
    return this;
  }

  /** Decrements the ownership reference count, destroying GPU resources when it reaches 0. */
  release(): void {
    if (this.#destroyed) return;
    if (this.#refCount > 0) this.#refCount--;
    if (this.#refCount === 0) this.destroy();
  }

  private constructor(device: GPUDevice) {
    this.#device = device;
    this.#uniformBits = new Uint32Array(
      this.uniformData.buffer,
      this.uniformData.byteOffset,
      SHADOW_UNIFORM_FLOATS,
    );
    const uniformBuffer = device.createBuffer({
      label: 'shadow uniforms',
      size: SHADOW_UNIFORM_FLOATS * 4,
      usage:
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          : BUFFER_UNIFORM_COPY_DST,
    });
    let noCascades: GPUTexture | undefined;
    let noHf: GPUTexture | undefined;
    let white: GPUTexture | undefined;
    try {
      const stageVertex =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : STAGE_VERTEX;
      const stageFragment =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : STAGE_FRAGMENT;
      const stageCompute =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : STAGE_COMPUTE;
      const visibility = stageFragment | stageVertex | stageCompute;
      const fragCompute = stageFragment | stageCompute;
      const texBindingRender =
        typeof GPUTextureUsage !== 'undefined'
          ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT
          : TEX_BINDING_RENDER;
      const texBindingCopyDst =
        typeof GPUTextureUsage !== 'undefined'
          ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
          : TEX_BINDING_COPY_DST;
      this.layout = device.createBindGroupLayout({
        label: 'shadowAt',
        entries: [
          { binding: SHADOW_BINDING.uniforms, visibility, buffer: { type: 'uniform' } },
          {
            binding: SHADOW_BINDING.cascadeMap,
            visibility,
            texture: { sampleType: 'depth', viewDimension: '2d-array' },
          },
          {
            binding: SHADOW_BINDING.cascadeSampler,
            visibility: fragCompute,
            sampler: { type: 'comparison' },
          },
          {
            binding: SHADOW_BINDING.hfShadow,
            visibility,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          {
            binding: SHADOW_BINDING.linearSampler,
            visibility: fragCompute,
            sampler: { type: 'filtering' },
          },
          {
            binding: SHADOW_BINDING.cloudShadow,
            visibility,
            texture: { sampleType: 'float', viewDimension: '2d' },
          },
          {
            binding: SHADOW_BINDING.contactShadow,
            visibility,
            texture: { sampleType: 'float', viewDimension: '2d' },
          },
        ],
      });
      this.#cascadeSampler = device.createSampler({
        label: 'shadow compare',
        compare: 'less',
        magFilter: 'linear',
        minFilter: 'linear',
      });
      this.#linearSampler = device.createSampler({
        label: 'shadow linear',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      // Stand-ins, so the bind group is complete before any shadow exists. With a cascade
      // count and a level count of zero in the uniforms, `shadowAt` never samples them.
      noCascades = device.createTexture({
        label: 'no cascades',
        size: { width: 1, height: 1, depthOrArrayLayers: 1 },
        format: SHADOW_MAP_FORMAT,
        usage: texBindingRender,
      });
      noHf = device.createTexture({
        label: 'no height-field shadow',
        size: { width: 1, height: 1, depthOrArrayLayers: 1 },
        format: HF_SHADOW_FORMAT,
        usage: texBindingCopyDst,
      });
      white = device.createTexture({
        label: 'no cloud shadow',
        size: { width: 1, height: 1 },
        format: 'r8unorm',
        usage: texBindingCopyDst,
      });
      const one = new Uint8Array([255, 255, 255, 255]);
      // 1x1 rgba16float [1, 0, 0, 1] (0x3c00 = 1.0f16); unused when hfInfo.x == 0.
      const oneHf = new Uint16Array([0x3c00, 0, 0, 0x3c00]);
      device.queue.writeTexture({ texture: noHf }, oneHf, { bytesPerRow: 8 }, [1, 1, 1]);
      device.queue.writeTexture({ texture: white }, one, { bytesPerRow: 4 }, [1, 1]);
      this.#noCascadesView = noCascades.createView({ dimension: '2d-array' });
      this.#noHfView = noHf.createView({ dimension: '2d-array' });
      this.#whiteView = white.createView();
    } catch (err) {
      white?.destroy();
      noHf?.destroy();
      noCascades?.destroy();
      uniformBuffer.destroy();
      throw err;
    }
    this.uniformBuffer = uniformBuffer;
    this.#noCascades = noCascades;
    this.#noHf = noHf;
    this.#white = white;
    // Cloud shadow map starts detached (1x1 white stand-in): mark contactInfo.w = 1 so
    // `shadowCloudAt` skips the full-screen mat4 multiply + texture fetch until attached.
    this.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo + 3] = 1;
  }

  /** Call after writing to `uniformData`. */
  markDirty(): void {
    this.#dirty = true;
  }

  /** Uploads the uniform block if it changed. The shadow pass calls this once a frame. */
  flush(): void {
    if (this.#destroyed || !this.#dirty) {
      this.#lastUploadedBytes = 0;
      return;
    }
    this.#dirty = false;
    const bits = this.#uniformBits;
    const prev = this.#lastUploadedBits;
    if (this.#hasUploadedUniforms) {
      let changed = false;
      for (let i = 0; i < bits.length; i++) {
        if (bits[i] !== prev[i]) {
          changed = true;
          break;
        }
      }
      if (!changed) {
        this.#lastUploadedBytes = 0;
        return;
      }
    }
    prev.set(bits);
    this.#hasUploadedUniforms = true;
    const d = this.uniformData;
    this.#lastUploadedBytes = d.byteLength;
    this.#device.queue.writeBuffer(this.uniformBuffer, 0, d.buffer, d.byteOffset, d.byteLength);
  }

  /** The cascade depth array (a '2d-array' view of every layer), or null for none. */
  setCascadeMap(view: GPUTextureView | null): void {
    if (view === this.#cascadeMap) return;
    this.#cascadeMap = view;
    this.#bindGroup = null;
    if (!view) this.#zero(SHADOW_UNIFORM_OFFSETS.cascadeInfo);
  }

  /** The height-field shadow array (a '2d-array' view of every level), or null for none. */
  setHfShadow(view: GPUTextureView | null): void {
    if (view === this.#hfShadow) return;
    this.#hfShadow = view;
    this.#bindGroup = null;
    if (!view) this.#zero(SHADOW_UNIFORM_OFFSETS.hfInfo);
  }

  /** The cloud shadow map from the cloud pass, or null for none. */
  setCloudShadow(view: GPUTextureView | null): void {
    const slot = SHADOW_UNIFORM_OFFSETS.contactInfo + 3;
    const disabled = view ? 0 : 1;
    let flagChanged = false;
    if (this.uniformData[slot] !== disabled) {
      this.uniformData[slot] = disabled;
      this.#dirty = true;
      flagChanged = true;
    }
    if (view !== this.#cloudShadow) {
      this.#cloudShadow = view;
      this.#bindGroup = null;
    }
    // Flush on cloud-shadow attachment transitions so standalone callers (e.g. CloudsPass
    // without ShadowsPass) keep `contactInfo.w` synchronized with the bound texture.
    if (flagChanged && !this.#destroyed) {
      this.flush();
    }
  }

  /** Screen-space contact shadow texture (hero tier), or null when disabled. */
  setContactShadow(view: GPUTextureView | null, fadeStartM = 30, fadeEndM = 45): void {
    const O = SHADOW_UNIFORM_OFFSETS;
    const u = this.uniformData;
    const enabled = view ? 1 : 0;
    if (
      u[O.contactInfo] !== enabled ||
      u[O.contactInfo + 1] !== fadeStartM ||
      u[O.contactInfo + 2] !== fadeEndM
    ) {
      u[O.contactInfo] = enabled;
      u[O.contactInfo + 1] = fadeStartM;
      u[O.contactInfo + 2] = fadeEndM;
      this.#dirty = true;
    }
    if (view === this.#contactShadow) return;
    this.#contactShadow = view;
    this.#bindGroup = null;
  }

  /**
   * The bind group for `layout`. Ask for it each frame instead of keeping it: it is a new
   * object only after one of the textures was replaced.
   */
  get bindGroup(): GPUBindGroup {
    if (this.#bindGroup) return this.#bindGroup;
    this.#bindGroup = this.#device.createBindGroup({
      label: 'shadowAt',
      layout: this.layout,
      entries: [
        { binding: SHADOW_BINDING.uniforms, resource: { buffer: this.uniformBuffer } },
        { binding: SHADOW_BINDING.cascadeMap, resource: this.#cascadeMap ?? this.#noCascadesView },
        { binding: SHADOW_BINDING.cascadeSampler, resource: this.#cascadeSampler },
        { binding: SHADOW_BINDING.hfShadow, resource: this.#hfShadow ?? this.#noHfView },
        { binding: SHADOW_BINDING.linearSampler, resource: this.#linearSampler },
        { binding: SHADOW_BINDING.cloudShadow, resource: this.#cloudShadow ?? this.#whiteView },
        { binding: SHADOW_BINDING.contactShadow, resource: this.#contactShadow ?? this.#whiteView },
      ],
    });
    return this.#bindGroup;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#refCount = 0;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedBytes = 0;
    byDevice.delete(this.#device);
    this.uniformBuffer.destroy();
    this.#noCascades.destroy();
    this.#noHf.destroy();
    this.#white.destroy();
    this.#bindGroup = null;
  }

  #zero(offset: number): void {
    this.uniformData.fill(0, offset, offset + 4);
    this.#dirty = true;
  }
}
