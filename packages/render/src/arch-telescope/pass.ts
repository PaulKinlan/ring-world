// The arch telescope eyepiece (`?flags=arch-telescope`, idea G4, design 54, task
// `render-arch-telescope`). A circle in the middle of the picture: the scene behind it
// magnified, and the far place's patch drawn in at the centre, lit by the light at that
// place and hazed by the air between. Closed (no view set) it does nothing at all: no
// draw, no upload, no copy.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type LightSample,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import bodyWgsl from './arch-telescope.wgsl?raw';
import {
  clampTelescopeZoom,
  packTelescopeAux,
  telescopeAim,
  telescopeBasis,
  telescopeFarLight,
  telescopeFootprint,
  telescopeHaze,
  telescopePatchSize,
  telescopePatchUv,
} from './geometry.ts';
import {
  ARCH_TELESCOPE_COPY_SIZE,
  ARCH_TELESCOPE_FLAG,
  ARCH_TELESCOPE_MAX_PATCH_SIZE,
  ARCH_TELESCOPE_MIN_RANGE_M,
  ARCH_TELESCOPE_PASS_ORDER,
  ARCH_TELESCOPE_PATCH_SIZE,
  ARCH_TELESCOPE_RADIUS_FRACTION,
  ARCH_TELESCOPE_SLOPE_RANGE,
  type ArchTelescopeAim,
  type ArchTelescopePatchInput,
  type ArchTelescopeView,
} from './types.ts';

export const flag = ARCH_TELESCOPE_FLAG;

/** The composed eyepiece shader, exported for tests and inspection. */
export const ARCH_TELESCOPE_SHADER_WGSL = composeWgsl(FRAME_UNIFORMS_WGSL, bodyWgsl);

// Numeric WebGPU flags, so Node tests need no WebGPU globals.
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x8;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_TEX_COPY_DST = 0x2;
const GPU_TEX_BINDING = 0x4;

const UNIFORM_FLOATS = 28;
/** The footprint is measured over at most this much aim either side: the ring is narrow. */
const FOOTPRINT_SPAN_RAD = 2e-3;

// Premultiplied alpha: without a copy of the scene only the patch and the rim cover it.
const BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};
const N = ARCH_TELESCOPE_MAX_PATCH_SIZE;
const COPY = ARCH_TELESCOPE_COPY_SIZE;

function safeDestroy(resource: { destroy(): void } | null): void {
  try {
    resource?.destroy();
  } catch {
    // The device may already be lost.
  }
}

function validPatch(p: ArchTelescopePatchInput | null | undefined): p is ArchTelescopePatchInput {
  if (!p) return false;
  const n = telescopePatchSize(p);
  return (
    n > 0 &&
    p.stepM > 0 &&
    p.tilesAround0 > 0 &&
    !!p.origin &&
    p.heights instanceof Float32Array &&
    p.heights.length >= n * n &&
    p.albedo instanceof Uint8Array &&
    p.albedo.length >= n * n * 4 &&
    p.cloud instanceof Uint8Array &&
    p.cloud.length >= n * n &&
    p.cover instanceof Uint8Array &&
    p.cover.length >= n * n
  );
}

export class ArchTelescopePass implements RenderPass {
  readonly name = 'arch-telescope';
  readonly order = ARCH_TELESCOPE_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #sampler: GPUSampler | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #copyTexture: GPUTexture | null = null;
  #albedoTexture: GPUTexture | null = null;
  #auxTexture: GPUTexture | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #dir: [number, number, number] = [1, 0, 0];
  #zoom = 0;
  #open = false;
  #patch: ArchTelescopePatchInput | null = null;
  #patchDirty = false;

  readonly #aim: ArchTelescopeAim = { absS: 0, u: 0, rangeM: 0, cosIncidence: 0 };
  readonly #uv = { x: 0, y: 0 };
  readonly #light: LightSample = { sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 };
  readonly #aux = new Uint8Array(N * N * 4);
  readonly #uniforms = new Float32Array(UNIFORM_FLOATS);
  readonly #copySrc: GPUTexelCopyTextureInfo = {
    texture: undefined as unknown as GPUTexture,
    origin: { x: 0, y: 0 },
  };
  readonly #copyDst: GPUTexelCopyTextureInfo = { texture: undefined as unknown as GPUTexture };
  readonly #copyExtent: GPUExtent3DDictStrict = { width: 1, height: 1, depthOrArrayLayers: 1 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'arch-telescope',
    colorAttachments: [this.#colorAttachment],
  };
  // Set to the patch's own size at upload: a smaller patch fills the corner of the texture.
  readonly #texLayout = { bytesPerRow: N * 4, rowsPerImage: N };
  readonly #texSize = { width: N, height: N, depthOrArrayLayers: 1 };
  #patchSize = ARCH_TELESCOPE_PATCH_SIZE;

  /** Draw calls made last frame: 0 when closed, 1 when open. */
  lastDraws = 0;
  /** True when last frame drew the patch (there was one, and the aim met the ring far enough away). */
  lastPatchDrawn = false;
  /** Star visible at the far place last frame, 0 (night) to 1. */
  lastFarSunVisible = 0;
  /** Sky light at the far place last frame, 0 to 1. */
  lastFarSkyLight = 0;
  /** Haze between here and the far place last frame, 0 to 0.85. */
  lastHaze = 0;

  /** True while a view is set. */
  get open(): boolean {
    return this.#open;
  }

  /**
   * Opens the eyepiece on `dir` at `zoom` (4 to 200) with the far place's patch, or closes
   * it with null. `dir` is the aim in the local frame; the eyepiece magnifies the scene
   * round where that falls on the picture. `patch` may be null while one is being made:
   * the magnified scene is drawn alone. The same patch object is uploaded once.
   */
  setView(view: ArchTelescopeView | null): void {
    if (!view || !Array.isArray(view.dir) || view.dir.length < 3) {
      this.#open = false;
      this.#patch = null;
      this.#patchDirty = false;
      return;
    }
    const [x, y, z] = view.dir as readonly number[];
    const len = Math.hypot(x as number, y as number, z as number);
    if (!(len > 0) || !Number.isFinite(len)) {
      this.#open = false;
      return;
    }
    this.#dir = [(x as number) / len, (y as number) / len, (z as number) / len];
    this.#zoom = clampTelescopeZoom(view.zoom);
    const patch = validPatch(view.patch) ? view.patch : null;
    if (patch !== this.#patch) {
      this.#patch = patch;
      this.#patchDirty = patch !== null;
    }
    this.#open = true;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    const layout = device.createBindGroupLayout({
      label: 'arch-telescope',
      entries: [
        { binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const module = device.createShaderModule({
      label: 'arch-telescope',
      code: ARCH_TELESCOPE_SHADER_WGSL,
    });
    const pipeline = await device.createRenderPipelineAsync({
      label: 'arch-telescope',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT, blend: BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    if (this.#initToken !== token) return;

    this.#uniformBuffer = device.createBuffer({
      label: 'arch-telescope-uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });
    this.#sampler = device.createSampler({
      label: 'arch-telescope',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.#copyTexture = device.createTexture({
      label: 'arch-telescope-scene',
      size: { width: COPY, height: COPY },
      format: SCENE_COLOR_FORMAT,
      usage: GPU_TEX_COPY_DST | GPU_TEX_BINDING,
    });
    this.#albedoTexture = device.createTexture({
      label: 'arch-telescope-albedo',
      size: { width: N, height: N },
      format: 'rgba8unorm',
      usage: GPU_TEX_COPY_DST | GPU_TEX_BINDING,
    });
    this.#auxTexture = device.createTexture({
      label: 'arch-telescope-aux',
      size: { width: N, height: N },
      format: 'rgba8unorm',
      usage: GPU_TEX_COPY_DST | GPU_TEX_BINDING,
    });
    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#patchDirty = this.#patch !== null;
  }

  setRing(ring: RingSpec): void {
    // A patch belongs to the ring it was made for.
    if (this.#ring !== ring) {
      this.#patch = null;
      this.#patchDirty = false;
    }
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDraws = 0;
    this.lastPatchDrawn = false;
    if (!this.#open) return;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const sampler = this.#sampler;
    const copyTexture = this.#copyTexture;
    const albedoTexture = this.#albedoTexture;
    const auxTexture = this.#auxTexture;
    const ring = ctx?.ring ?? this.#ring;
    if (
      !device ||
      !pipeline ||
      !layout ||
      !uniformBuffer ||
      !sampler ||
      !copyTexture ||
      !albedoTexture ||
      !auxTexture ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.colorView ||
      typeof ctx.encoder?.beginRenderPass !== 'function'
    ) {
      return;
    }
    const hifi = ctx as HifiFrameContext;
    const width = Math.floor(hifi.targets?.internalWidth ?? ctx.width);
    const height = Math.floor(hifi.targets?.internalHeight ?? ctx.height);
    if (!(width >= 8) || !(height >= 8)) return;

    const view = ctx.view;
    const zoom = this.#zoom;
    const dir = this.#dir;
    const fov = Number.isFinite(view.fovRad) && view.fovRad > 0.05 ? view.fovRad : 1.15;
    const radiusPx = Math.max(4, Math.min(width, height) * ARCH_TELESCOPE_RADIUS_FRACTION);
    const focalPx = height / (2 * Math.tan(fov / 2));
    // Radians from the middle of the eyepiece to its edge, once magnified.
    const fieldRad = Math.atan(radiusPx / zoom / focalPx);
    const basis = telescopeBasis(
      Number.isFinite(view.yaw) ? view.yaw : 0,
      Number.isFinite(view.pitch) ? view.pitch : 0,
    );
    const dot = (a: readonly number[], b: readonly number[]): number =>
      (a[0] as number) * (b[0] as number) +
      (a[1] as number) * (b[1] as number) +
      (a[2] as number) * (b[2] as number);

    const u = this.#uniforms;
    u.fill(0);
    u[0] = width / 2;
    u[1] = height / 2;
    u[2] = radiusPx;
    u[3] = zoom;

    // The scene behind the eyepiece: a small square round where the aim falls on the picture.
    const sceneTexture = hifi.targets?.sceneColorTexture;
    const forwardness = dot(dir, basis.forward);
    if (
      sceneTexture &&
      forwardness > 0.2 &&
      typeof ctx.encoder.copyTextureToTexture === 'function'
    ) {
      const aimX = width / 2 + (dot(dir, basis.right) / forwardness) * focalPx;
      const aimY = height / 2 - (dot(dir, basis.up) / forwardness) * focalPx;
      const side = Math.min(COPY, width, height, Math.ceil((2 * radiusPx) / zoom) + 4);
      const x0 = Math.max(0, Math.min(width - side, Math.round(aimX - side / 2)));
      const y0 = Math.max(0, Math.min(height - side, Math.round(aimY - side / 2)));
      if (Number.isFinite(x0) && Number.isFinite(y0) && side >= 1) {
        this.#copySrc.texture = sceneTexture;
        (this.#copySrc.origin as GPUOrigin3DDict).x = x0;
        (this.#copySrc.origin as GPUOrigin3DDict).y = y0;
        this.#copyDst.texture = copyTexture;
        this.#copyExtent.width = side;
        this.#copyExtent.height = side;
        ctx.encoder.copyTextureToTexture(this.#copySrc, this.#copyDst, this.#copyExtent);
        this.#copySrc.texture = undefined as unknown as GPUTexture;
        this.#copyDst.texture = undefined as unknown as GPUTexture;
        u[4] = aimX - x0;
        u[5] = aimY - y0;
        u[6] = 1 / COPY;
        u[7] = 1;
      }
    }

    // The far place: where the aim meets the ring, its light, and the patch over it.
    const eye = view;
    const aim = telescopeAim(ring, eye, dir, this.#aim);
    const patch = this.#patch;
    if (aim && aim.rangeM >= ARCH_TELESCOPE_MIN_RANGE_M) {
      const light = telescopeFarLight(ring, aim.absS, aim.u, ctx.timeS, this.#light);
      this.lastFarSunVisible = light.sunVisible;
      this.lastFarSkyLight = light.skyLight;
      this.lastHaze = telescopeHaze(ring, dir[2], aim.cosIncidence);
      const foot = patch
        ? telescopeFootprint(
            ring,
            eye,
            dir,
            basis.right,
            basis.up,
            Math.min(fieldRad * 0.5, FOOTPRINT_SPAN_RAD),
          )
        : null;
      if (patch && foot) {
        if (this.#patchDirty) {
          const n = telescopePatchSize(patch);
          this.#patchSize = n;
          this.#texLayout.bytesPerRow = n * 4;
          this.#texLayout.rowsPerImage = n;
          this.#texSize.width = n;
          this.#texSize.height = n;
          device.queue.writeTexture(
            { texture: albedoTexture },
            patch.albedo,
            this.#texLayout,
            this.#texSize,
          );
          device.queue.writeTexture(
            { texture: auxTexture },
            packTelescopeAux(patch, this.#aux),
            this.#texLayout,
            this.#texSize,
          );
          this.#patchDirty = false;
        }
        const invWidth = 1 / (this.#patchSize * patch.stepM);
        telescopePatchUv(patch, aim.absS, aim.u, this.#uv);
        u[8] = foot.sRight * invWidth;
        u[9] = foot.uRight * invWidth;
        u[10] = foot.sUp * invWidth;
        u[11] = foot.uUp * invWidth;
        u[12] = this.#uv.x;
        u[13] = this.#uv.y;
        u[14] = 1;
        this.lastPatchDrawn = true;
      }
      u[16] = light.sunDirLocal[0];
      u[17] = light.sunDirLocal[1];
      u[18] = light.sunDirLocal[2];
      u[19] = light.sunVisible;
      u[20] = light.skyLight;
      u[21] = this.lastHaze;
    }
    u[15] = fieldRad;
    u[22] = ARCH_TELESCOPE_SLOPE_RANGE;
    // The patch fills this fraction of the texture each way.
    u[23] = this.#patchSize / N;
    const tint = ring.atmosphere?.tintRGB;
    u[24] = tint?.[0] ?? 0.3;
    u[25] = tint?.[1] ?? 0.5;
    u[26] = tint?.[2] ?? 1;
    device.queue.writeBuffer(uniformBuffer, 0, u, 0, UNIFORM_FLOATS);

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'arch-telescope',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: sampler },
          { binding: 3, resource: copyTexture.createView() },
          { binding: 4, resource: albedoTexture.createView() },
          { binding: 5, resource: auxTexture.createView() },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      const r = Math.ceil(radiusPx) + 1;
      const sx = Math.max(0, Math.floor(width / 2 - r));
      const sy = Math.max(0, Math.floor(height / 2 - r));
      applySharedColorViewport(rp, width, height, ctx.width, ctx.height);
      rp.setScissorRect(sx, sy, Math.min(width - sx, 2 * r), Math.min(height - sy, 2 * r));
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
      this.lastDraws = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#copyTexture);
    safeDestroy(this.#albedoTexture);
    safeDestroy(this.#auxTexture);
    this.#uniformBuffer = null;
    this.#copyTexture = null;
    this.#albedoTexture = null;
    this.#auxTexture = null;
    this.#sampler = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#device = null;
    this.#patchDirty = this.#patch !== null;
    this.lastDraws = 0;
    this.lastPatchDrawn = false;
  }
}

const createArchTelescopePass: RenderPassFactory = () => new ArchTelescopePass();
export default createArchTelescopePass;
