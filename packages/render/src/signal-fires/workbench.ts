// Workbench scenes for signal fires (`workbench/signal-fires.html`): a ring of fires seen
// from the ground, nearby fires on real terrain, and a small basalt hearth-stone & boulder
// ring pass so real-GPU checks show firelight illuminating terrain, rocks and surroundings.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import type { SignalFireRenderInput } from './types.ts';

function onRing(ring: RingSpec, absSM: number, u: number, h = 0): RingPos {
  const wrapped = ((absSM % ring.circumferenceM) + ring.circumferenceM) % ring.circumferenceM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  return { ts0, s: wrapped - ts0 * TILE_BASE_M, u, h };
}

const hash = (n: number): number => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * `count` fires round the whole ring, gathered loosely around sixty places the way fires
 * gather along coasts and valleys, with a few strays. Deterministic.
 */
export function ringOfFires(ring: RingSpec, count: number): SignalFireRenderInput[] {
  const fires: SignalFireRenderInput[] = [];
  const n = Math.max(0, Math.floor(count));
  for (let i = 0; i < n; i++) {
    const place = i % 60;
    const stray = i % 9 === 0 ? 6 : 1;
    const t = hash(place) + (hash(i * 3 + 0.5) - 0.5) * 0.004 * stray;
    const u =
      ring.widthM * ((hash(place + 100) - 0.5) * 0.7 + (hash(i * 5 + 0.25) - 0.5) * 0.06 * stray);
    fires.push({
      pos: onRing(ring, t * ring.circumferenceM, u),
      strength: 0.5 + 0.5 * hash(i * 7 + 0.75),
    });
  }
  return fires;
}

/**
 * Up to four fires a short walk in front of a camera at `camAbsS`, looking along +s.
 * Optional `heightAt(absS, u)` grounds each fire on real terrain.
 */
export function firesNearby(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  heightAt?: (absSM: number, uM: number) => number,
): SignalFireRenderInput[] {
  const at = (ds: number, du: number): RingPos => {
    const s = camAbsS + ds;
    const u = camU + du;
    const h = heightAt ? heightAt(s, u) : 0;
    return onRing(ring, s, u, Number.isFinite(h) ? h : 0);
  };
  return [
    { pos: at(9, -1.5) },
    { pos: at(30, 8), strength: 0.8 },
    { pos: at(90, -20), strength: 0.6 },
    { pos: at(400, 60) },
  ];
}

const HEARTH_ROCKS_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  CYLINDER_MATH_WGSL,
  /* wgsl */ `
struct RockUniforms {
  // (camS, camU, camH, ringRadiusM)
  cam: vec4<f32>,
  // (skyLight, sunVisible, 0, 0)
  light: vec4<f32>,
}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> rocks: RockUniforms;

struct VIn {
  // (absS, u, h) in world ring coordinates
  @location(0) pos: vec3<f32>,
  // (nx, ny, nz, tone)
  @location(1) normTone: vec4<f32>,
}

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normTone: vec4<f32>,
}

@vertex
fn vs(in: VIn) -> VOut {
  var out: VOut;
  let rel = cylinderCamRelPos(
    in.pos.x - rocks.cam.x,
    in.pos.y - rocks.cam.y,
    in.pos.z,
    rocks.cam.z,
    rocks.cam.w,
  );
  out.pos = frame.viewProj * vec4<f32>(rel, 1.0);
  out.normTone = in.normTone;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let nLen2 = dot(in.normTone.xyz, in.normTone.xyz);
  let n = select(vec3<f32>(0.0, 0.0, 1.0), in.normTone.xyz * inverseSqrt(max(nLen2, 1e-8)), nLen2 > 1e-8);
  let sunD = normalize(frame.sunDir.xyz);
  let sunVis = clamp(rocks.light.y, 0.0, 1.0);
  let skyLight = clamp(rocks.light.x, 0.02, 1.5);
  let ndl = max(0.0, dot(n, sunD));
  let basalt = vec3<f32>(0.13, 0.125, 0.12) * in.normTone.w;
  let sunTerm = frame.sunColor.rgb * (ndl * sunVis * 0.85);
  let skyTint = vec3<f32>(0.24, 0.32, 0.48) * (skyLight * (0.28 + 0.22 * max(0.0, n.z)));
  let nightFill = vec3<f32>(0.008, 0.011, 0.018);
  return vec4<f32>(basalt * (sunTerm + skyTint + nightFill), 1.0);
}
`,
);

function pushFacetedRock(
  verts: number[],
  indices: number[],
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  yaw: number,
  tone: number,
): void {
  // Low-poly 8-sided tapered boulder / hearth stone with crisp flat normals that catch firelight.
  const sides = 7;
  const ringPts = (zOff: number, scale: number, twist: number): [number, number, number][] => {
    const pts: [number, number, number][] = [];
    for (let i = 0; i < sides; i++) {
      const a = yaw + twist + (i / sides) * Math.PI * 2;
      const wobble = 0.84 + 0.32 * hash(cx * 3.1 + cy * 5.7 + i * 11.3 + zOff * 7.1);
      pts.push([
        cx + Math.cos(a) * rx * scale * wobble,
        cy + Math.sin(a) * ry * scale * wobble,
        cz + zOff,
      ]);
    }
    return pts;
  };
  const bot = ringPts(-rz * 0.25, 1.08, 0);
  const mid = ringPts(rz * 0.42, 0.96, 0.24);
  const top: [number, number, number] = [
    cx + Math.cos(yaw) * rx * 0.12,
    cy + Math.sin(yaw) * ry * 0.12,
    cz + rz,
  ];

  const pushTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    tScale: number,
  ) => {
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    // Orient outward from rock center.
    const mx = (a[0] + b[0] + c[0]) / 3 - cx;
    const my = (a[1] + b[1] + c[1]) / 3 - cy;
    const mz = (a[2] + b[2] + c[2]) / 3 - (cz + rz * 0.2);
    if (nx * mx + ny * my + nz * mz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const base = verts.length / 7;
    for (const p of [a, b, c]) {
      verts.push(p[0], p[1], p[2], nx, ny, nz, tone * tScale);
    }
    indices.push(base, base + 1, base + 2);
  };

  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    const b0 = bot[i] as [number, number, number];
    const b1 = bot[j] as [number, number, number];
    const m0 = mid[i] as [number, number, number];
    const m1 = mid[j] as [number, number, number];
    pushTri(b0, b1, m1, 0.92);
    pushTri(b0, m1, m0, 0.98);
    pushTri(m0, m1, top, 1.08);
  }
}

/**
 * Workbench-only opaque rock pass (order 210) placing a stone hearth ring and nearby basalt
 * boulders around the first near signal fire so real-GPU captures show firelight illuminating
 * surrounding rocks & terrain slopes cleanly.
 */
export function createSignalFireHearthRocksPass(
  fires: readonly SignalFireRenderInput[],
  heightAt: (absSM: number, uM: number) => number,
): RenderPass {
  let device: GPUDevice | null = null;
  let pipeline: GPURenderPipeline | null = null;
  let layout: GPUBindGroupLayout | null = null;
  let vertexBuf: GPUBuffer | null = null;
  let indexBuf: GPUBuffer | null = null;
  let uniformBuf: GPUBuffer | null = null;
  let bindGroup: GPUBindGroup | null = null;
  let boundFrameUniforms: GPUBuffer | null = null;
  let ring: RingSpec | null = null;
  let indexCount = 0;
  const uniforms = new Float32Array(8);
  const lightSample = createLightSample();
  const colorAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depthAtt: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  const passDesc: GPURenderPassDescriptor = {
    label: 'signal-fires-workbench-rocks',
    colorAttachments: [colorAtt],
    depthStencilAttachment: depthAtt,
  };

  return {
    name: 'signal-fires-workbench-rocks',
    order: 210,
    async init(dev: GPUDevice, spec: RingSpec) {
      ring = spec;
      const verts: number[] = [];
      const indices: number[] = [];
      const primary = fires[0];
      if (primary) {
        const fs = absS(primary.pos);
        const fu = primary.pos.u;
        // 9-stone hearth ring hugging the base of the primary near fire.
        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * Math.PI * 2 + 0.18;
          const rRing = 1.28 + 0.16 * hash(i * 19.3 + 2.1);
          const rs = fs + Math.cos(a) * rRing;
          const ru = fu + Math.sin(a) * rRing;
          const rh = heightAt(rs, ru);
          pushFacetedRock(
            verts,
            indices,
            rs,
            ru,
            rh,
            0.34 + 0.12 * hash(i * 7.1),
            0.3 + 0.12 * hash(i * 13.7),
            0.32 + 0.16 * hash(i * 23.1),
            a,
            0.85 + 0.25 * hash(i * 5.3),
          );
        }
        // Nearby boulders framing the campsite so directional firelight & back-face shadows read clearly.
        const boulders: readonly [number, number, number, number, number, number][] = [
          [-2.6, -2.9, 0.95, 0.8, 0.92, 0.4],
          [-1.4, 3.2, 1.15, 0.9, 1.05, 1.2],
          [3.6, -3.4, 1.35, 1.05, 1.28, 2.3],
          [4.2, 2.7, 1.25, 0.98, 1.18, 0.9],
          [-4.8, 1.8, 0.85, 0.72, 0.78, 1.8],
        ];
        for (const [ds, du, rx, ry, rz, yaw] of boulders) {
          const rs = fs + ds;
          const ru = fu + du;
          pushFacetedRock(verts, indices, rs, ru, heightAt(rs, ru), rx, ry, rz, yaw, 1.0);
        }
      }

      const vArr = new Float32Array(verts);
      const iArr = new Uint16Array(indices);
      indexCount = iArr.length;
      if (indexCount === 0) return;

      vertexBuf = dev.createBuffer({
        label: 'signal-fires-rocks-vb',
        size: vArr.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(vertexBuf, 0, vArr);
      indexBuf = dev.createBuffer({
        label: 'signal-fires-rocks-ib',
        size: Math.max(4, Math.ceil(iArr.byteLength / 4) * 4),
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      dev.queue.writeBuffer(indexBuf, 0, iArr);
      uniformBuf = dev.createBuffer({
        label: 'signal-fires-rocks-u',
        size: uniforms.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      layout = dev.createBindGroupLayout({
        label: 'signal-fires-rocks-bgl',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const mod = dev.createShaderModule({ label: 'signal-fires-rocks', code: HEARTH_ROCKS_WGSL });
      pipeline = await dev.createRenderPipelineAsync({
        label: 'signal-fires-rocks-pipe',
        layout: dev.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: {
          module: mod,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: 28,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x4' },
              ],
            },
          ],
        },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
      device = dev;
    },
    setRing(spec: RingSpec) {
      ring = spec;
    },
    encode(ctx: FrameContext) {
      if (
        !device ||
        !pipeline ||
        !vertexBuf ||
        !indexBuf ||
        !uniformBuf ||
        !layout ||
        indexCount === 0
      ) {
        return;
      }
      const spec = ctx.ring ?? ring;
      if (!spec || !ctx.view || !ctx.frameUniforms) return;
      const camS = absS(ctx.view);
      const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
      const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
      lightAtInto(
        spec,
        camS,
        camU,
        Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0,
        lightSample,
      );

      uniforms[0] = camS;
      uniforms[1] = camU;
      uniforms[2] = camH;
      uniforms[3] = spec.radiusM;
      uniforms[4] = lightSample.skyLight;
      uniforms[5] = lightSample.sunVisible;
      uniforms[6] = 0;
      uniforms[7] = 0;
      device.queue.writeBuffer(uniformBuf, 0, uniforms);

      if (!bindGroup || boundFrameUniforms !== ctx.frameUniforms) {
        bindGroup = device.createBindGroup({
          label: 'signal-fires-rocks-bg',
          layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: uniformBuf } },
          ],
        });
        boundFrameUniforms = ctx.frameUniforms;
      }

      const hifi = ctx as HifiFrameContext;
      const targetW = hifi.targets?.internalWidth;
      const targetH = hifi.targets?.internalHeight;
      let rp: GPURenderPassEncoder | null = null;
      try {
        colorAtt.view = ctx.colorView;
        depthAtt.view = ctx.depthView;
        rp = ctx.encoder.beginRenderPass(passDesc);
        applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
        rp.setPipeline(pipeline);
        rp.setBindGroup(0, bindGroup);
        rp.setVertexBuffer(0, vertexBuf);
        rp.setIndexBuffer(indexBuf, 'uint16');
        rp.drawIndexed(indexCount);
      } finally {
        try {
          rp?.end();
        } finally {
          colorAtt.view = undefined as unknown as GPUTextureView;
          depthAtt.view = undefined as unknown as GPUTextureView;
        }
      }
    },
    destroy() {
      vertexBuf?.destroy();
      indexBuf?.destroy();
      uniformBuf?.destroy();
      vertexBuf = null;
      indexBuf = null;
      uniformBuf = null;
      bindGroup = null;
      boundFrameUniforms = null;
      pipeline = null;
      layout = null;
      device = null;
      indexCount = 0;
    },
  };
}
