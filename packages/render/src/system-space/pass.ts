// Auto-discovered star-centered whole-ring reveal pass (`?flags=system-space`, order 335, #1394).
// Zero per-frame allocations inside `encode()`, dual-pipeline coalescing into `sharedColorPass`
// regardless of `hasDepth`, and zero-draw fast-skip when surface exploring.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { buildSystemSpaceUniformsInto } from './scene.ts';
import systemSpaceBodyWgsl from './system-space.wgsl?raw';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_PASS_ORDER,
  SYSTEM_SPACE_UNIFORM_BYTES,
  SYSTEM_SPACE_UNIFORM_FLOATS,
  type SystemSpacePassStats,
  type SystemSpaceSnapshot,
} from './types.ts';

/** Feature flag gating whole-ring system-space reveal (`?flags=system-space`). */
export const flag = SYSTEM_SPACE_FLAG;

export const SYSTEM_SPACE_SHADER_WGSL = systemSpaceBodyWgsl;

const ALPHA_BLEND: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

const SYSTEM_SPACE_TARGETS_BLEND: GPUColorTargetState[] = [
  { format: SCENE_COLOR_FORMAT, blend: ALPHA_BLEND },
];
const SYSTEM_SPACE_TARGETS_OPAQUE: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT }];
const SYSTEM_SPACE_DEPTH_STENCIL: GPUDepthStencilState = {
  format: SCENE_DEPTH_FORMAT,
  depthWriteEnabled: false,
  depthCompare: 'always',
};

const SPEC_KEY_COLOR_BASE = 15; // hasShadows | hasBreaches | hasGates | hasArc
const SPEC_KEY_DEPTH_BASE = 47; // hasDepth | hasShadows | hasBreaches | hasGates | hasArc
const SPEC_SLOT_COUNT = 64;

export class SystemSpacePass implements RenderPass {
  readonly name = 'system-space';
  readonly order = SYSTEM_SPACE_PASS_ORDER;

  readonly stats: SystemSpacePassStats = {
    lastActive: false,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #pipelineColorOnly: GPURenderPipeline | null = null;
  #pipelineWithDepth: GPURenderPipeline | null = null;
  readonly #specPipes: Array<GPURenderPipeline | null> = new Array<GPURenderPipeline | null>(
    SPEC_SLOT_COUNT,
  ).fill(null);
  readonly #specPending: boolean[] = new Array<boolean>(SPEC_SLOT_COUNT).fill(false);
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;

  #snapshot: SystemSpaceSnapshot | null = null;
  #reducedMotion = false;
  readonly #uniformData = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
  readonly #frustumNormals = new Float32Array(12);

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'system-space',
    colorAttachments: [this.#colorAttachment],
  };

  setSystemState(snapshot: SystemSpaceSnapshot | null): void {
    this.#snapshot = snapshot ?? null;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      const mod = device.createShaderModule({
        label: 'system-space',
        code: systemSpaceBodyWgsl,
      });

      const layout = device.createBindGroupLayout({
        label: 'system-space',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'system-space',
        bindGroupLayouts: [layout],
      });

      const colorDesc: GPURenderPipelineDescriptor = {
        label: 'system-space-color',
        layout: pipelineLayout,
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: SYSTEM_SPACE_TARGETS_BLEND,
        },
        primitive: { topology: 'triangle-list' },
      };
      const depthDesc: GPURenderPipelineDescriptor = {
        label: 'system-space-depth',
        layout: pipelineLayout,
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: SYSTEM_SPACE_TARGETS_BLEND,
        },
        depthStencil: SYSTEM_SPACE_DEPTH_STENCIL,
        primitive: { topology: 'triangle-list' },
      };

      const [pipelineColorOnly, pipelineWithDepth] =
        typeof device.createRenderPipelineAsync === 'function'
          ? await Promise.all([
              device.createRenderPipelineAsync(colorDesc),
              device.createRenderPipelineAsync(depthDesc),
            ])
          : [device.createRenderPipeline(colorDesc), device.createRenderPipeline(depthDesc)];

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'system-space-uniforms',
        size: SYSTEM_SPACE_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const bindGroup = device.createBindGroup({
        label: 'system-space',
        layout,
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });

      this.#device = device;
      this.#shaderModule = mod;
      this.#pipelineLayout = pipelineLayout;
      this.#pipelineColorOnly = pipelineColorOnly;
      this.#pipelineWithDepth = pipelineWithDepth;
      this.#specPipes[SPEC_KEY_COLOR_BASE] = pipelineColorOnly;
      this.#specPipes[SPEC_KEY_DEPTH_BASE] = pipelineWithDepth;
      this.#uniformBuffer = uniformBuffer;
      this.#bindGroup = bindGroup;
      this.stats.lastBindGroupRebuilds++;
    } catch (err) {
      try {
        uniformBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastActive = false;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipelineColorOnly ||
      !this.#pipelineWithDepth ||
      !this.#uniformBuffer ||
      !this.#bindGroup ||
      !this.#ring
    ) {
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      return;
    }

    const active = buildSystemSpaceUniformsInto(
      this.#ring,
      ctx.view,
      ctx.width,
      ctx.height,
      this.#snapshot,
      this.#reducedMotion,
      this.#uniformData,
    );
    if (!active) return;

    this.#device.queue.writeBuffer(
      this.#uniformBuffer,
      0,
      this.#uniformData.buffer,
      this.#uniformData.byteOffset,
      SYSTEM_SPACE_UNIFORM_BYTES,
    );

    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    const hasDepth = Boolean(shared?.hasDepth);
    const d = this.#uniformData;
    const specKey =
      (hasDepth ? 32 : 0) |
      ((d[3] ?? 0) >= 0.9999 ? 16 : 0) |
      ((d[25] ?? 0) >= 0.5 ? 8 : 0) |
      ((d[22] ?? 0) > 0.009 ? 4 : 0) |
      (this.#anyConeInFrustum(32, 4, 0.5, 0.06) ? 2 : 0) |
      (this.#anyConeInFrustum(48, 4, 0.01, 0.06) ? 1 : 0);
    let pipeline = this.#specPipes[specKey];
    if (!pipeline) {
      this.#requestSpecPipeline(specKey, this.#initToken);
      pipeline =
        this.#specPipes[specKey] ?? (hasDepth ? this.#pipelineWithDepth : this.#pipelineColorOnly);
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      if (shared) {
        pass = shared.encoder;
        this.stats.lastCoalesced = true;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }

      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      if (shared) {
        const targetW = hifi.targets?.internalWidth;
        const targetH = hifi.targets?.internalHeight;
        const rawW =
          targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
        const rawH =
          targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
        const vpW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
        const vpH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
        if (vpW > 0 && vpH > 0) {
          if (typeof pass.setViewport === 'function') {
            pass.setViewport(0, 0, vpW, vpH, 0, 1);
          }
          if (typeof pass.setScissorRect === 'function') {
            pass.setScissorRect(0, 0, vpW, vpH);
          }
        }
      }
      pass.draw(3);
    } finally {
      if (!shared) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastActive = true;
    this.stats.lastDrawCalls = 1;
  }

  /** Conservative 0-alloc frustum-cone check so off-screen gate/arc beacons drop cleanly via override. */
  #anyConeInFrustum(
    baseOffset: number,
    count: number,
    minWeight: number,
    sinMargin: number,
  ): boolean {
    const d = this.#uniformData;
    let anyActive = false;
    for (let i = 0; i < count; i++) {
      if ((d[baseOffset + i * 4 + 3] ?? 0) > minWeight) {
        anyActive = true;
        break;
      }
    }
    if (!anyActive) return false;

    const tanHalfFov = d[7] ?? 0;
    const aspect = d[11] ?? 0;
    if (
      !Number.isFinite(tanHalfFov) ||
      !Number.isFinite(aspect) ||
      tanHalfFov <= 0 ||
      aspect <= 0 ||
      tanHalfFov * aspect > 10
    ) {
      return true;
    }

    const cx = d[0] ?? 0;
    const cy = d[1] ?? 0;
    const cz = d[2] ?? 0;
    const rx = d[4] ?? 1;
    const ry = d[5] ?? 0;
    const rz = d[6] ?? 0;
    const ux = d[8] ?? 0;
    const uy = d[9] ?? 0;
    const uz = d[10] ?? 1;
    const fx = d[12] ?? 0;
    const fy = d[13] ?? 1;
    const fz = d[14] ?? 0;
    const sxMax = tanHalfFov * aspect;
    const syMax = tanHalfFov;

    const okR = this.#writeFrustumNormal(
      0,
      fx + sxMax * rx,
      fy + sxMax * ry,
      fz + sxMax * rz,
      ux,
      uy,
      uz,
      fx,
      fy,
      fz,
    );
    const okL =
      okR &&
      this.#writeFrustumNormal(
        3,
        fx - sxMax * rx,
        fy - sxMax * ry,
        fz - sxMax * rz,
        ux,
        uy,
        uz,
        fx,
        fy,
        fz,
      );
    const okT =
      okL &&
      this.#writeFrustumNormal(
        6,
        fx + syMax * ux,
        fy + syMax * uy,
        fz + syMax * uz,
        rx,
        ry,
        rz,
        fx,
        fy,
        fz,
      );
    const okB =
      okT &&
      this.#writeFrustumNormal(
        9,
        fx - syMax * ux,
        fy - syMax * uy,
        fz - syMax * uz,
        rx,
        ry,
        rz,
        fx,
        fy,
        fz,
      );
    if (!okB) return true;

    const fn = this.#frustumNormals;
    const fn0 = fn[0] ?? 0;
    const fn1 = fn[1] ?? 0;
    const fn2 = fn[2] ?? 0;
    const fn3 = fn[3] ?? 0;
    const fn4 = fn[4] ?? 0;
    const fn5 = fn[5] ?? 0;
    const fn6 = fn[6] ?? 0;
    const fn7 = fn[7] ?? 0;
    const fn8 = fn[8] ?? 0;
    const fn9 = fn[9] ?? 0;
    const fn10 = fn[10] ?? 0;
    const fn11 = fn[11] ?? 0;
    const negMargin = -sinMargin;
    for (let i = 0; i < count; i++) {
      const idx = baseOffset + i * 4;
      if ((d[idx + 3] ?? 0) <= minWeight) continue;
      const dx = (d[idx] ?? 0) - cx;
      const dy = (d[idx + 1] ?? 0) - cy;
      const dz = (d[idx + 2] ?? 0) - cz;
      const l2 = dx * dx + dy * dy + dz * dz;
      if (l2 <= 0.0004) return true;
      const invL = 1 / Math.sqrt(l2);
      const px = dx * invL;
      const py = dy * invL;
      const pz = dz * invL;
      if (
        px * fn0 + py * fn1 + pz * fn2 >= negMargin &&
        px * fn3 + py * fn4 + pz * fn5 >= negMargin &&
        px * fn6 + py * fn7 + pz * fn8 >= negMargin &&
        px * fn9 + py * fn10 + pz * fn11 >= negMargin
      ) {
        return true;
      }
    }
    return false;
  }

  #writeFrustumNormal(
    slotOffset: number,
    ex: number,
    ey: number,
    ez: number,
    ox: number,
    oy: number,
    oz: number,
    fx: number,
    fy: number,
    fz: number,
  ): boolean {
    let nx = oy * ez - oz * ey;
    let ny = oz * ex - ox * ez;
    let nz = ox * ey - oy * ex;
    const len = Math.hypot(nx, ny, nz);
    if (len <= 1e-6) return false;
    const inv = 1 / len;
    nx *= inv;
    ny *= inv;
    nz *= inv;
    const dotF = nx * fx + ny * fy + nz * fz;
    if (Math.abs(dotF) <= 1e-6) return false;
    const sign = dotF < 0 ? -1 : 1;
    const fn = this.#frustumNormals;
    fn[slotOffset] = nx * sign;
    fn[slotOffset + 1] = ny * sign;
    fn[slotOffset + 2] = nz * sign;
    return true;
  }

  #requestSpecPipeline(key: number, token: number): void {
    const device = this.#device;
    const mod = this.#shaderModule;
    const layout = this.#pipelineLayout;
    if (!device || !mod || !layout || this.#specPending[key] || this.#specPipes[key]) {
      return;
    }
    this.#specPending[key] = true;
    const hasDepth = (key & 32) !== 0;
    const opaqueAlpha = (key & 16) !== 0;
    const desc: GPURenderPipelineDescriptor = {
      label: `system-space-spec-${key}`,
      layout,
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: {
        module: mod,
        entryPoint: 'fs',
        constants: {
          SS_HAS_SHADOWS: (key & 8) !== 0 ? 1 : 0,
          SS_HAS_BREACHES: (key & 4) !== 0 ? 1 : 0,
          SS_HAS_GATES: (key & 2) !== 0 ? 1 : 0,
          SS_HAS_ARC: (key & 1) !== 0 ? 1 : 0,
          SS_OPAQUE_ALPHA: opaqueAlpha ? 1 : 0,
        },
        targets: opaqueAlpha ? SYSTEM_SPACE_TARGETS_OPAQUE : SYSTEM_SPACE_TARGETS_BLEND,
      },
      ...(hasDepth ? { depthStencil: SYSTEM_SPACE_DEPTH_STENCIL } : {}),
      primitive: { topology: 'triangle-list' },
    };

    if (typeof device.createRenderPipelineAsync === 'function') {
      void device.createRenderPipelineAsync(desc).then(
        (pipe) => {
          this.#specPending[key] = false;
          if (this.#destroyed || this.#initToken !== token) return;
          this.#specPipes[key] = pipe;
        },
        () => {
          this.#specPending[key] = false;
        },
      );
    } else {
      try {
        const pipe = device.createRenderPipeline(desc);
        this.#specPending[key] = false;
        if (!this.#destroyed && this.#initToken === token) {
          this.#specPipes[key] = pipe;
        }
      } catch {
        this.#specPending[key] = false;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    try {
      this.#uniformBuffer?.destroy();
    } catch {}
    this.#uniformBuffer = null;
    this.#bindGroup = null;
    this.#shaderModule = null;
    this.#pipelineLayout = null;
    this.#pipelineColorOnly = null;
    this.#pipelineWithDepth = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(false);
    this.#device = null;
  }
}

const createSystemSpacePass: RenderPassFactory = () => new SystemSpacePass();

export default createSystemSpacePass;
