// Signal fires (`?flags=signal-fires`, design 52, task render-signal-fires).
// Near: a real fire. The hearth effect (`shelter-hearth`) already draws flame glow, embers
// and smoke with the shared light model, so this pass owns a private instance of it and
// hands it the near fires; nothing is forked. Far: one instanced draw of warm points placed
// on the ring with the terrain's own cylinder maths, clustered before upload.
// Nothing is drawn, uploaded or allocated per frame when there are no fires.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
  type SharedColorPipelinePair,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { ShelterHearthPass } from '../shelter-hearth/pass.ts';
import type { ShelterHearthSource } from '../shelter-hearth/types.ts';
import { safeSignalCairnDeltaS, wrapSignalCairnAbsS } from '../signal-cairns/types.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import { packFarFiresInto } from './far.ts';
import bodyWgsl from './signal-fires.wgsl?raw';
import {
  SIGNAL_FIRES_DAY_FAINT,
  SIGNAL_FIRES_FAR_FLOATS,
  SIGNAL_FIRES_FLAG,
  SIGNAL_FIRES_MAX_FAR,
  SIGNAL_FIRES_MAX_NEAR,
  SIGNAL_FIRES_PASS_ORDER,
  SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE,
  SIGNAL_FIRES_POINT_RADIUS_PX,
  SIGNAL_FIRES_REANCHOR_M,
  type SignalFireRenderInput,
} from './types.ts';

export const flag = SIGNAL_FIRES_FLAG;

const CONSTANTS_WGSL = `const FIRE_PEAK: f32 = ${SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE};
const FIRE_DAY_FAINT: f32 = ${SIGNAL_FIRES_DAY_FAINT};`;

/** The composed far-point shader, exported for tests and inspection. */
export const SIGNAL_FIRES_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  CYLINDER_MATH_WGSL,
  CONSTANTS_WGSL,
  bodyWgsl,
);

// Numeric WebGPU flags, so Node tests need no WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x8;
const GPU_USAGE_VERTEX = 0x20;
const GPU_USAGE_UNIFORM = 0x40;

const UNIFORM_FLOATS = 8;
const FAR_BYTES = SIGNAL_FIRES_MAX_FAR * SIGNAL_FIRES_FAR_FLOATS * 4;

// Premultiplied alpha; the shader writes alpha 0, so the light is added.
const BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

// What a signal fire looks like as a hearth: a camp fire, not a shelter chimney.
const FIRE_RADIUS_M = 1.6;
const FIRE_PLUME_HEIGHT_M = 14;
const FIRE_SMOKE = 0.7;

function safeDestroy(resource: { destroy(): void } | null): void {
  try {
    resource?.destroy();
  } catch {
    // The device may already be lost.
  }
}

export class SignalFiresPass implements RenderPass {
  readonly name = 'signal-fires';
  readonly order = SIGNAL_FIRES_PASS_ORDER;

  readonly #hearth = new ShelterHearthPass({
    hearths: [],
    packOptions: { fallbackEnabled: false, maxInstances: SIGNAL_FIRES_MAX_NEAR },
  });

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipes: SharedColorPipelinePair | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #farBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #near: readonly SignalFireRenderInput[] = [];
  #nearCount = 0;
  #far: readonly SignalFireRenderInput[] = [];
  #farDirty = false;
  #farCount = 0;
  #pixelAngleRad = 0;
  readonly #anchor: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #farData = new Float32Array(SIGNAL_FIRES_MAX_FAR * SIGNAL_FIRES_FAR_FLOATS);
  readonly #uniforms = new Float32Array(UNIFORM_FLOATS);
  readonly #uploadedUniforms = new Float32Array(UNIFORM_FLOATS).fill(Number.NaN);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'signal-fires',
    colorAttachments: [this.#colorAttachment],
  };

  /** Points drawn on the arch last frame, after clustering. */
  lastFarCount = 0;
  /** Fires handed to the hearth effect last frame. */
  lastNearCount = 0;
  lastCoalesced = false;

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  /** Stills the flame flicker and smoke drift (`prefers-reduced-motion`). Far points never move. */
  setReducedMotion(reduced: boolean): void {
    this.#hearth.setReducedMotion(reduced);
  }

  /** Toggles deferred ground/rock firelight around near fires (enabled by default). */
  setFirelightEnabled(enabled: boolean): void {
    this.#hearth.setFirelightEnabled(enabled);
  }

  /** True when deferred ground firelight executed for near fires on the last frame. */
  get lastFirelightActive(): boolean {
    return this.#hearth.getStats().firelightDrawCalls > 0;
  }

  /**
   * Replaces the fires. `near` (at most four are kept) are drawn as fires; `far` become
   * points on the arch. `splitSignalFires` makes the two lists. Empty lists cost nothing.
   */
  setFires(near: readonly SignalFireRenderInput[], far: readonly SignalFireRenderInput[]): void {
    this.#near = Array.isArray(near) ? near : [];
    this.#syncNear();
    this.#far = Array.isArray(far) ? far : [];
    this.#farDirty = true;
  }

  /** Near fires as hearth sources; needs the ring, so it runs again when the ring arrives. */
  #syncNear(): void {
    const ring = this.#ring;
    const sources: ShelterHearthSource[] = [];
    if (ring) {
      for (const fire of this.#near) {
        if (sources.length >= SIGNAL_FIRES_MAX_NEAR) break;
        const p = fire?.pos;
        if (!p || !Number.isFinite(p.u) || !Number.isFinite(p.h)) continue;
        const s = wrapSignalCairnAbsS(p, ring.circumferenceM);
        if (!Number.isFinite(s)) continue;
        const strength =
          typeof fire.strength === 'number' && Number.isFinite(fire.strength)
            ? Math.min(1, Math.max(0, fire.strength))
            : 1;
        sources.push({
          s,
          u: p.u,
          h: p.h,
          warmth: 0.35 + 0.65 * strength,
          beaconLit: false,
          smokeDensity: FIRE_SMOKE,
          radiusM: FIRE_RADIUS_M,
          plumeHeightM: FIRE_PLUME_HEIGHT_M,
        });
      }
    }
    this.#nearCount = sources.length;
    this.#hearth.setHearths(sources);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#syncNear();
    await this.#hearth.init(device, ring);
    if (this.#initToken !== token) return;

    const layout = device.createBindGroupLayout({
      label: 'signal-fires',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_VERTEX, texture: { sampleType: 'depth' } },
      ],
    });
    const module = device.createShaderModule({
      label: 'signal-fires',
      code: SIGNAL_FIRES_SHADER_WGSL,
    });
    const pipes = await createSharedColorPipelines(
      device,
      {
        label: 'signal-fires',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: {
          module,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: SIGNAL_FIRES_FAR_FLOATS * 4,
              stepMode: 'instance',
              attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT, blend: BLEND }],
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      () => this.#initToken !== token,
    );
    if (!pipes || this.#initToken !== token) return;

    this.#uniformBuffer = device.createBuffer({
      label: 'signal-fires-uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });
    this.#farBuffer = device.createBuffer({
      label: 'signal-fires-far',
      size: FAR_BYTES,
      usage: GPU_USAGE_VERTEX | GPU_USAGE_COPY_DST,
    });
    this.#device = device;
    this.#layout = layout;
    this.#pipes = pipes;
    this.#farDirty = true;
    this.#uploadedUniforms.fill(Number.NaN);
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#hearth.setRing(ring);
    this.#syncNear();
    this.#farDirty = true;
  }

  encode(ctx: FrameContext): void {
    this.lastFarCount = 0;
    this.lastNearCount = 0;
    this.lastCoalesced = false;
    if (!this.#active || !this.#device || !ctx?.view) return;

    if (this.#nearCount > 0) {
      this.#hearth.encode(ctx);
      this.lastNearCount = this.#nearCount;
    }
    if (this.#far.length > 0) this.#encodeFar(ctx);
  }

  #encodeFar(ctx: FrameContext): void {
    const device = this.#device;
    const pipes = this.#pipes;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const farBuffer = this.#farBuffer;
    const ring = ctx.ring ?? this.#ring;
    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    const sharedPipe = pipes
      ? resolveSharedColorPipeline(shared, pipes.depthless, pipes.readOnlyDepth)
      : null;
    if (
      !device ||
      !pipes ||
      !layout ||
      !uniformBuffer ||
      !farBuffer ||
      !ring ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!sharedPipe && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      return;
    }
    const targetW = hifi.targets?.internalWidth;
    const targetH = hifi.targets?.internalHeight;
    const heightPx = targetH !== undefined && targetH >= 1 ? targetH : ctx.height;
    if (!(heightPx >= 1) || !(ctx.width >= 1)) return;

    const view = ctx.view;
    const cam = this.#camPos;
    cam.ts0 = Number.isFinite(view.ts0) ? view.ts0 : 0;
    cam.s = Number.isFinite(view.s) ? view.s : 0;
    cam.u = Number.isFinite(view.u) ? view.u : 0;
    cam.h = Number.isFinite(view.h) ? view.h : 0;
    const fov = Number.isFinite(view.fovRad) && view.fovRad > 0.05 ? view.fovRad : 1.15;
    const pixelAngleRad = fov / heightPx;

    const anchor = this.#anchor;
    let camDs = safeSignalCairnDeltaS(anchor, cam, ring.circumferenceM);
    let camDu = cam.u - anchor.u;
    if (
      this.#farDirty ||
      !(Math.abs(camDs) <= SIGNAL_FIRES_REANCHOR_M) ||
      !(Math.abs(camDu) <= SIGNAL_FIRES_REANCHOR_M) ||
      Math.abs(pixelAngleRad - this.#pixelAngleRad) > 0.05 * this.#pixelAngleRad
    ) {
      anchor.ts0 = cam.ts0;
      anchor.s = cam.s;
      anchor.u = cam.u;
      anchor.h = 0;
      camDs = 0;
      camDu = 0;
      this.#pixelAngleRad = pixelAngleRad;
      this.#farDirty = false;
      this.#farCount = packFarFiresInto(this.#farData, ring, anchor, pixelAngleRad, this.#far);
      if (this.#farCount > 0) {
        device.queue.writeBuffer(
          farBuffer,
          0,
          this.#farData,
          0,
          this.#farCount * SIGNAL_FIRES_FAR_FLOATS,
        );
      }
    }
    const count = this.#farCount;
    if (count === 0) return;

    const u = this.#uniforms;
    u[0] = camDs;
    u[1] = camDu;
    u[2] = cam.h;
    u[3] = ring.radiusM;
    u[4] = Math.max(1.25, (SIGNAL_FIRES_POINT_RADIUS_PX * heightPx) / 1080);
    const sent = this.#uploadedUniforms;
    if (
      u[0] !== sent[0] ||
      u[1] !== sent[1] ||
      u[2] !== sent[2] ||
      u[3] !== sent[3] ||
      u[4] !== sent[4]
    ) {
      device.queue.writeBuffer(uniformBuffer, 0, u, 0, UNIFORM_FLOATS);
      sent.set(u);
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'signal-fires',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.setVertexBuffer(0, farBuffer);
      shared.encoder.draw(4, count);
      this.lastCoalesced = true;
      this.lastFarCount = count;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipes.depthless);
      rp.setBindGroup(0, this.#bindGroup);
      rp.setVertexBuffer(0, farBuffer);
      rp.draw(4, count);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastFarCount = count;
  }

  destroy(): void {
    this.#initToken++;
    this.#hearth.destroy();
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#farBuffer);
    this.#uniformBuffer = null;
    this.#farBuffer = null;
    this.#pipes = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#device = null;
    this.#farCount = 0;
    this.#farDirty = true;
    this.lastFarCount = 0;
    this.lastNearCount = 0;
    this.lastCoalesced = false;
  }
}

const createSignalFiresPass: RenderPassFactory = () => new SignalFiresPass();
export default createSignalFiresPass;
