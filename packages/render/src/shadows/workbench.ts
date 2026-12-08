// Standalone workbench for render-shadows (packages/render/workbench/shadows.html):
// - Smooth analytic terrain via FunctionTerrainSource (`heightfield.ts`) placed on the
//   inner ring cylinder (`cylinderCamRelPos`, `../wgsl/cylinder.ts`).
// - Grounded boxes, sloped boxes, a gate arch, a floating reference box, and boxes
//   placed across cascade boundaries (`48..54 m`, `125 m`, `370 m`), registered via
//   `registerShadowCaster`.
// - A self-contained lit pass calling `shadowAt(camRelPos, normal)` (`shadowAtWgsl(1)`),
//   plus star elevation/azimuth sliders, height-field level debug view, and `__wb` API
//   for `tools/bench/gpu-checks/render-shadows.ts`.
import {
  absS,
  deltaS,
  FRAME_UNIFORMS_WGSL,
  OBS_ENDPOINT,
  type ObsRecord,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  type Quality,
  type RenderPass,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { initObs, startHub } from '@arcward/obs';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import type { LightFill } from '../frame/uniforms.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { CascadeShadowPart } from './cascade-part.ts';
import {
  registerShadowCaster,
  SHADOW_CASTER_WGSL,
  SHADOW_DEPTH_STENCIL,
  SHADOW_FRONT_FACE,
  type ShadowCaster,
  shadowCasterLayout,
} from './casters.ts';
import { FunctionTerrainSource, type GroundFn } from './function-source.ts';
import { HeightfieldPart, HF_LEVELS } from './heightfield.ts';
import { hfHalfM, hfTileLevel } from './heightfield-math.ts';
import { ShadowsPass } from './pass.ts';
import { ShadowResources } from './resources.ts';
import { shadowAtWgsl } from './shadow-at.ts';
import type { Star } from './star.ts';

const DEG = Math.PI / 180;
const ANCHOR_S = 16_384;
const ANCHOR_U = 0;

export type ShadowDebugMode = 'lit' | 'hf-level' | 'cascade' | 'shadow';

const DEBUG_MODE_INDEX: Record<ShadowDebugMode, number> = {
  lit: 0,
  'hf-level': 1,
  cascade: 2,
  shadow: 3,
};

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function cosHill(
  ds: number,
  du: number,
  cs: number,
  cu: number,
  rs: number,
  ru: number,
  height: number,
  angleRad = 0,
): number {
  const ca = Math.cos(angleRad);
  const sa = Math.sin(angleRad);
  const xs = ds - cs;
  const xu = du - cu;
  const ls = (xs * ca + xu * sa) / rs;
  const lu = (-xs * sa + xu * ca) / ru;
  const r2 = ls * ls + lu * lu;
  if (r2 >= 1) return 0;
  return height * 0.5 * (1 + Math.cos(Math.PI * Math.sqrt(r2)));
}

/**
 * Ground height relative to the workbench anchor (metres).
 * - Central pad (ds 10..62, du -22..+12) stays flat at 2 m for clean base-contact checks.
 * - Right slope (du +12..+38) rises smoothly by 4.5 m (~14 deg) for slope acne checks.
 * - Left, right, and distant ridges cast long height-field shadows across levels 0..5
 *   without burying the central box pad at 4 deg elevation (at az ~40 deg).
 */
export function workbenchGroundLocal(ds: number, du: number): number {
  let h = 2.0;
  // Sloped ramp on the -u (left) side facing into the +s/+u sun so the flat pad stays sunlit down to 4 deg.
  const rampMask = smoothstep(4, 12, ds) * (1 - smoothstep(66, 84, ds));
  const rampRise = smoothstep(-14, -34, du) * (1 - smoothstep(-44, -62, du));
  h += 4.5 * rampMask * rampRise;

  h += cosHill(ds, du, 95, -50, 26, 22, 7.5, -0.3);
  h += cosHill(ds, du, 235, -145, 115, 65, 42, 0.35);
  h += cosHill(ds, du, 185, 345, 115, 75, 48, -0.35);
  h += cosHill(ds, du, 1080, 180, 210, 560, 48, 0.12);
  h += cosHill(ds, du, 2400, -450, 480, 900, 145, -0.2);
  h += cosHill(ds, du, 2650, 820, 520, 820, 160, 0.25);
  return h;
}

interface BoxSpec {
  cs: number;
  cu: number;
  sx: number;
  sy: number;
  sz: number;
  /** Offset above ground at the lowest corner; 0 sits flush, > 0 floats. */
  lift: number;
  color: [number, number, number];
}

const BOX_SPECS: readonly BoxSpec[] = [
  { cs: 22, cu: -4, sx: 2.6, sy: 2.6, sz: 2.6, lift: 0, color: [0.78, 0.74, 0.68] },
  { cs: 30, cu: -1, sx: 1.6, sy: 1.6, sz: 7.0, lift: 0, color: [0.74, 0.72, 0.7] },
  { cs: 17.5, cu: 2.6, sx: 0.85, sy: 0.85, sz: 0.85, lift: 0, color: [0.8, 0.76, 0.7] },
  { cs: 18.8, cu: 3.4, sx: 0.45, sy: 0.45, sz: 1.5, lift: 0, color: [0.82, 0.78, 0.72] },
  { cs: 38, cu: 5.5, sx: 1.2, sy: 1.2, sz: 4.5, lift: 0, color: [0.76, 0.72, 0.67] },
  { cs: 38, cu: 10.5, sx: 1.2, sy: 1.2, sz: 4.5, lift: 0, color: [0.76, 0.72, 0.67] },
  { cs: 38, cu: 8.0, sx: 1.4, sy: 6.4, sz: 1.0, lift: 4.5, color: [0.72, 0.68, 0.64] },
  { cs: 21.5, cu: 10.5, sx: 2.0, sy: 2.0, sz: 2.0, lift: 1.6, color: [0.82, 0.68, 0.56] },
  { cs: 36, cu: -22.5, sx: 2.4, sy: 2.4, sz: 3.4, lift: -0.05, color: [0.76, 0.73, 0.68] },
  { cs: 51.5, cu: 1.0, sx: 2.4, sy: 2.4, sz: 6.5, lift: 0, color: [0.75, 0.74, 0.72] },
  { cs: 125, cu: -5.5, sx: 4.0, sy: 4.0, sz: 11.0, lift: 0, color: [0.74, 0.71, 0.68] },
  { cs: 370, cu: 14, sx: 8.0, sy: 8.0, sz: 22.0, lift: 0, color: [0.72, 0.7, 0.68] },
  { cs: -5, cu: -9, sx: 2.4, sy: 2.4, sz: 6.0, lift: 0, color: [0.75, 0.72, 0.68] },
];

type V3 = [number, number, number];

function pushVertex(out: number[], p: V3, n: V3, c: readonly [number, number, number]): void {
  out.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], 1);
}

function pushFace(
  out: number[],
  centre: V3,
  tangent: V3,
  bitangent: V3,
  normal: V3,
  halfT: number,
  halfB: number,
  color: readonly [number, number, number],
): void {
  const pt = (st: number, sb: number): V3 => [
    centre[0] + tangent[0] * st * halfT + bitangent[0] * sb * halfB,
    centre[1] + tangent[1] * st * halfT + bitangent[1] * sb * halfB,
    centre[2] + tangent[2] * st * halfT + bitangent[2] * sb * halfB,
  ];
  const v0 = pt(-1, -1);
  const v1 = pt(1, -1);
  const v2 = pt(1, 1);
  const v3 = pt(-1, 1);
  pushVertex(out, v0, normal, color);
  pushVertex(out, v1, normal, color);
  pushVertex(out, v2, normal, color);
  pushVertex(out, v0, normal, color);
  pushVertex(out, v2, normal, color);
  pushVertex(out, v3, normal, color);
}

function buildBoxGeometry(): { lit: Float32Array; caster: Float32Array; vertexCount: number } {
  const lit: number[] = [];
  const caster: number[] = [];
  const X: V3 = [1, 0, 0];
  const Y: V3 = [0, 1, 0];
  const Z: V3 = [0, 0, 1];
  const NX: V3 = [-1, 0, 0];
  const NY: V3 = [0, -1, 0];
  const NZ: V3 = [0, 0, -1];

  for (const b of BOX_SPECS) {
    const hx = b.sx * 0.5;
    const hy = b.sy * 0.5;
    const hz = b.sz * 0.5;
    const zBase =
      Math.min(
        workbenchGroundLocal(b.cs - hx, b.cu - hy),
        workbenchGroundLocal(b.cs + hx, b.cu - hy),
        workbenchGroundLocal(b.cs - hx, b.cu + hy),
        workbenchGroundLocal(b.cs + hx, b.cu + hy),
      ) + b.lift;
    const cz = zBase + hz;
    const c = b.color;
    pushFace(lit, [b.cs, b.cu, cz + hz], X, Y, Z, hx, hy, c);
    pushFace(lit, [b.cs, b.cu, cz - hz], Y, X, NZ, hy, hx, c);
    pushFace(lit, [b.cs + hx, b.cu, cz], Y, Z, X, hy, hz, c);
    pushFace(lit, [b.cs - hx, b.cu, cz], Z, Y, NX, hz, hy, c);
    pushFace(lit, [b.cs, b.cu + hy, cz], Z, X, Y, hz, hx, c);
    pushFace(lit, [b.cs, b.cu - hy, cz], X, Z, NY, hx, hz, c);
  }
  for (let i = 0; i < lit.length; i += 10) {
    caster.push(lit[i] as number, lit[i + 1] as number, lit[i + 2] as number);
  }
  return {
    lit: new Float32Array(lit),
    caster: new Float32Array(caster),
    vertexCount: caster.length / 3,
  };
}

function groundNormal(ds: number, du: number): V3 {
  const eps = 0.25;
  const dhds =
    (workbenchGroundLocal(ds + eps, du) - workbenchGroundLocal(ds - eps, du)) / (2 * eps);
  const dhdu =
    (workbenchGroundLocal(ds, du + eps) - workbenchGroundLocal(ds, du - eps)) / (2 * eps);
  const len = Math.hypot(-dhds, -dhdu, 1);
  return [-dhds / len, -dhdu / len, 1 / len];
}

function buildGroundGeometry(): { vertices: Float32Array; indices: Uint32Array } {
  const N = 280;
  const stride = N + 1;
  const vertices = new Float32Array(stride * stride * 10);
  const coord = (t: number) => 140 * t + 3200 * t * t * t;
  let vi = 0;
  for (let iy = 0; iy <= N; iy++) {
    const ty = (iy / N) * 2 - 1;
    const du = coord(ty);
    for (let ix = 0; ix <= N; ix++) {
      const tx = (ix / N) * 2 - 1;
      const ds = coord(tx);
      const h = workbenchGroundLocal(ds, du);
      const n = groundNormal(ds, du);
      const slope = 1 - n[2];
      const padMask =
        smoothstep(6, 12, ds) *
        (1 - smoothstep(60, 68, ds)) *
        smoothstep(-16, -11, du) *
        (1 - smoothstep(13, 19, du));
      const rock = smoothstep(0.03, 0.18, slope);
      const grassR = 0.24 + rock * 0.19;
      const grassG = 0.34 + rock * 0.08;
      const grassB = 0.2 + rock * 0.2;
      const padR = 0.44;
      const padG = 0.43;
      const padB = 0.4;
      vertices[vi++] = ds;
      vertices[vi++] = du;
      vertices[vi++] = h;
      vertices[vi++] = n[0];
      vertices[vi++] = n[1];
      vertices[vi++] = n[2];
      vertices[vi++] = grassR + (padR - grassR) * padMask;
      vertices[vi++] = grassG + (padG - grassG) * padMask;
      vertices[vi++] = grassB + (padB - grassB) * padMask;
      vertices[vi++] = 1;
    }
  }
  const indices = new Uint32Array(N * N * 6);
  let ii = 0;
  for (let iy = 0; iy < N; iy++) {
    for (let ix = 0; ix < N; ix++) {
      const i00 = iy * stride + ix;
      const i10 = i00 + 1;
      const i01 = i00 + stride;
      const i11 = i01 + 1;
      indices[ii++] = i00;
      indices[ii++] = i10;
      indices[ii++] = i11;
      indices[ii++] = i00;
      indices[ii++] = i11;
      indices[ii++] = i01;
    }
  }
  return { vertices, indices };
}

const WB_UNIFORM_WGSL = /* wgsl */ `
struct WbParams {
  anchorToCam: vec4<f32>, // xyz: (camS - ANCHOR_S, camU - ANCHOR_U, camH), w: debug mode
  ringInfo: vec4<f32>,    // x: radiusM, yzw: unused
};
`;

const CASTER_SHADER_WGSL = /* wgsl */ `
${SHADOW_CASTER_WGSL}
${CYLINDER_MATH_WGSL}
${WB_UNIFORM_WGSL}
@group(1) @binding(0) var<uniform> wb: WbParams;

@vertex
fn vs(@location(0) anchorPos: vec3<f32>) -> @builtin(position) vec4<f32> {
  let ds = anchorPos.x - wb.anchorToCam.x;
  let du = anchorPos.y - wb.anchorToCam.y;
  let camRel = cylinderCamRelPos(ds, du, anchorPos.z, wb.anchorToCam.z, wb.ringInfo.x);
  return shadowCasterClip(camRel);
}
`;

const LIT_SHADER_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
${CYLINDER_MATH_WGSL}
${WB_UNIFORM_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> wb: WbParams;
${shadowAtWgsl(1)}

struct VIn {
  @location(0) anchorPos: vec3<f32>,
  @location(1) localNormal: vec3<f32>,
  @location(2) albedo: vec4<f32>,
};

struct VOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) camRel: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) albedo: vec3<f32>,
};

@vertex
fn vsLit(in: VIn) -> VOut {
  let ds = in.anchorPos.x - wb.anchorToCam.x;
  let du = in.anchorPos.y - wb.anchorToCam.y;
  let camRel = cylinderCamRelPos(ds, du, in.anchorPos.z, wb.anchorToCam.z, frame.ring.x);
  let normal = cylinderRotateNormal(in.localNormal, ds, frame.ring.x);
  var out: VOut;
  out.clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.camRel = camRel;
  out.normal = normal;
  out.albedo = in.albedo.rgb;
  return out;
}

fn levelTint(idx: i32) -> vec3<f32> {
  if (idx == 0) { return vec3<f32>(0.95, 0.30, 0.25); }
  if (idx == 1) { return vec3<f32>(0.95, 0.62, 0.18); }
  if (idx == 2) { return vec3<f32>(0.90, 0.88, 0.22); }
  if (idx == 3) { return vec3<f32>(0.32, 0.84, 0.34); }
  if (idx == 4) { return vec3<f32>(0.22, 0.80, 0.88); }
  if (idx == 5) { return vec3<f32>(0.30, 0.48, 0.96); }
  if (idx == 6) { return vec3<f32>(0.64, 0.36, 0.94); }
  return vec3<f32>(0.94, 0.38, 0.78);
}

fn hfDebugColor(worldPos: vec3<f32>) -> vec3<f32> {
  let count = i32(shadowU.hfInfo.x);
  if (count <= 0) {
    return vec3<f32>(0.35);
  }
  let offset = shadowRingOffset(worldPos);
  var c = vec3<f32>(0.35);
  var w = 1.0;
  for (var i = 0; i < count; i++) {
    let lv = shadowU.hfLevel[i];
    if (lv.w < 0.5) {
      continue;
    }
    let d = (offset - lv.xy) / lv.z;
    let edge = max(abs(d.x), abs(d.y));
    if (edge >= SHADOW_HF_USABLE) {
      continue;
    }
    let keep = 1.0 - smoothstep(SHADOW_HF_BLEND_FROM, SHADOW_HF_USABLE, edge);
    c = c - w * keep * (c - levelTint(i));
    w = w * (1.0 - keep);
    if (w <= 0.001) {
      break;
    }
  }
  return c;
}

fn cascadeDebugColor(worldPos: vec3<f32>) -> vec3<f32> {
  let count = i32(shadowU.cascadeInfo.x);
  if (count <= 0) {
    return vec3<f32>(0.45);
  }
  let dist = length(worldPos);
  for (var i = 0; i < count; i++) {
    let end = shadowU.cascadeFar[i];
    if (dist >= end) {
      continue;
    }
    let cur = levelTint(i);
    if (i == count - 1) {
      let fade = smoothstep(end - shadowU.cascadeInfo.w, end, dist);
      return mix(cur, vec3<f32>(0.45), fade);
    }
    let blendFrom = end * (1.0 - SHADOW_CASCADE_BLEND);
    if (dist > blendFrom) {
      return mix(cur, levelTint(i + 1), (dist - blendFrom) / (end - blendFrom));
    }
    return cur;
  }
  return vec3<f32>(0.45);
}

@fragment
fn fsLit(in: VOut) -> @location(0) vec4<f32> {
  let N = normalize(in.normal);
  let L = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let sh = shadowAt(in.camRel, N);
  let ndotl = max(dot(N, L), 0.0);

  // Calibrated exposure vs sun elevation so horizontal ground stays well-lit down to 4 deg.
  let sunBoost = mix(3.8, 1.35, smoothstep(0.05, 0.55, max(L.z, 0.0)));
  let warmth = mix(vec3<f32>(1.25, 0.78, 0.45), vec3<f32>(1.0, 0.98, 0.94), smoothstep(0.05, 0.45, max(L.z, 0.0)));
  let direct = frame.sunColor.rgb * warmth * (sunVis * ndotl * sh * sunBoost);
  let ambScale = 0.045 + 0.11 * clamp(L.z, 0.0, 1.0);
  let hemi = mix(vec3<f32>(0.65, 0.70, 0.80), vec3<f32>(0.80, 0.96, 1.25), N.z * 0.5 + 0.5);
  let ambient = hemi * ambScale * (0.25 + 0.75 * sunVis);

  let mode = i32(wb.anchorToCam.w + 0.5);
  var rgb = in.albedo * (direct + ambient);
  if (mode == 1) {
    rgb = hfDebugColor(in.camRel) * (0.28 + 0.72 * sh) * (0.35 + 0.65 * ndotl);
  } else if (mode == 2) {
    rgb = cascadeDebugColor(in.camRel) * (0.28 + 0.72 * sh) * (0.35 + 0.65 * ndotl);
  } else if (mode == 3) {
    rgb = vec3<f32>(sh);
  } else {
    let dist = length(in.camRel);
    let fog = 1.0 - exp(-dist * 0.00016);
    let horizon = mix(vec3<f32>(0.18, 0.14, 0.16), vec3<f32>(0.42, 0.56, 0.78), smoothstep(0.0, 0.35, max(L.z, 0.0)));
    rgb = mix(rgb, horizon * (0.2 + 0.8 * sunVis), fog * 0.65);
  }
  return vec4<f32>(rgb, 1.0);
}
`;

const SKY_SHADER_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;

struct SkyOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vsSky(@builtin(vertex_index) i: u32) -> SkyOut {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o: SkyOut;
  o.pos = vec4<f32>(p, 0.0, 1.0);
  o.ndc = p;
  return o;
}

@fragment
fn fsSky(in: SkyOut) -> @location(0) vec4<f32> {
  let near = frame.invViewProj * vec4<f32>(in.ndc, 1.0, 1.0);
  let dir = normalize(near.xyz / near.w);
  let sun = normalize(frame.sunDir.xyz);
  let sunVis = clamp(frame.sunDir.w, 0.0, 1.0);
  let elev = clamp(dir.z, 0.0, 1.0);
  let day = smoothstep(-0.04, 0.35, sun.z);
  let zenith = mix(vec3<f32>(0.02, 0.03, 0.07), vec3<f32>(0.14, 0.34, 0.72), day);
  let horizon = mix(vec3<f32>(0.16, 0.09, 0.08), vec3<f32>(0.56, 0.68, 0.86), day);
  var col = mix(horizon, zenith, pow(elev, 0.55));
  let mu = max(dot(dir, sun), 0.0);
  col += vec3<f32>(1.4, 0.85, 0.45) * pow(mu, 18.0) * 0.35 * smoothstep(-0.05, 0.15, sun.z);
  let disc = smoothstep(0.9996, 0.9999, dot(dir, sun));
  col += frame.sunColor.rgb * (disc * 8.0 * sunVis);
  return vec4<f32>(col, 1.0);
}
`;

class ShadowWorkbenchLitPass implements RenderPass {
  readonly name = 'shadow-lit';
  readonly order = PASS_ORDER.terrain;
  readonly #heightfield: HeightfieldPart;
  readonly #getDebugMode: () => ShadowDebugMode;
  #device: GPUDevice | null = null;
  #source: FunctionTerrainSource | null = null;
  #unregisterCaster: (() => void) | null = null;
  #groundVbo: GPUBuffer | null = null;
  #groundIbo: GPUBuffer | null = null;
  #groundIndexCount = 0;
  #boxLitVbo: GPUBuffer | null = null;
  #boxCasterVbo: GPUBuffer | null = null;
  #boxVertexCount = 0;
  #wbBuffer: GPUBuffer | null = null;
  #wbData = new Float32Array(8);
  #litPipeline: GPURenderPipeline | null = null;
  #skyPipeline: GPURenderPipeline | null = null;
  #litGroup0Layout: GPUBindGroupLayout | null = null;
  #litGroup0: GPUBindGroup | null = null;
  #boundFrameBuf: GPUBuffer | null = null;
  #casterGroup1: GPUBindGroup | null = null;
  #ringCirc = 0;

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
    label: 'shadow workbench lit',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };

  constructor(heightfield: HeightfieldPart, getDebugMode: () => ShadowDebugMode) {
    this.#heightfield = heightfield;
    this.#getDebugMode = getDebugMode;
  }

  init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.#device = device;
    this.#ringCirc = ring.circumferenceM;
    this.#buildTerrainSource(device, ring);

    const ground = buildGroundGeometry();
    this.#groundVbo = device.createBuffer({
      label: 'wb ground vbo',
      size: ground.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#groundVbo, 0, ground.vertices);
    this.#groundIbo = device.createBuffer({
      label: 'wb ground ibo',
      size: ground.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#groundIbo, 0, ground.indices);
    this.#groundIndexCount = ground.indices.length;

    const boxes = buildBoxGeometry();
    this.#boxLitVbo = device.createBuffer({
      label: 'wb boxes lit vbo',
      size: boxes.lit.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#boxLitVbo, 0, boxes.lit);
    this.#boxCasterVbo = device.createBuffer({
      label: 'wb boxes caster vbo',
      size: boxes.caster.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#boxCasterVbo, 0, boxes.caster);
    this.#boxVertexCount = boxes.vertexCount;

    this.#wbBuffer = device.createBuffer({
      label: 'wb params',
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const casterGroup1Layout = device.createBindGroupLayout({
      label: 'wb caster params',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    this.#casterGroup1 = device.createBindGroup({
      label: 'wb caster params',
      layout: casterGroup1Layout,
      entries: [{ binding: 0, resource: { buffer: this.#wbBuffer } }],
    });
    const casterModule = device.createShaderModule({
      label: 'wb caster',
      code: CASTER_SHADER_WGSL,
    });
    const casterPipeline = device.createRenderPipeline({
      label: 'wb box caster',
      layout: device.createPipelineLayout({
        bindGroupLayouts: [shadowCasterLayout(device), casterGroup1Layout],
      }),
      vertex: {
        module: casterModule,
        entryPoint: 'vs',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        ],
      },
      depthStencil: SHADOW_DEPTH_STENCIL,
      primitive: { topology: 'triangle-list', frontFace: SHADOW_FRONT_FACE, cullMode: 'back' },
    });

    const boxVbo = this.#boxCasterVbo;
    const boxVerts = this.#boxVertexCount;
    const casterGroup1 = this.#casterGroup1;
    const caster: ShadowCaster = {
      name: 'workbench-boxes',
      drawShadow(pass) {
        pass.setPipeline(casterPipeline);
        pass.setBindGroup(1, casterGroup1);
        pass.setVertexBuffer(0, boxVbo);
        pass.draw(boxVerts);
      },
    };
    this.#unregisterCaster = registerShadowCaster(device, caster);

    this.#litGroup0Layout = device.createBindGroupLayout({
      label: 'wb lit group0',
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
    const litModule = device.createShaderModule({ label: 'wb lit', code: LIT_SHADER_WGSL });
    const shadowLayout = ShadowResources.for(device).layout;
    this.#litPipeline = device.createRenderPipeline({
      label: 'wb lit',
      layout: device.createPipelineLayout({
        bindGroupLayouts: [this.#litGroup0Layout, shadowLayout],
      }),
      vertex: {
        module: litModule,
        entryPoint: 'vsLit',
        buffers: [
          {
            arrayStride: 40,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: litModule,
        entryPoint: 'fsLit',
        targets: [{ format: 'rgba16float' }],
      },
      primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    });

    const skyModule = device.createShaderModule({ label: 'wb sky', code: SKY_SHADER_WGSL });
    this.#skyPipeline = device.createRenderPipeline({
      label: 'wb sky',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#litGroup0Layout] }),
      vertex: { module: skyModule, entryPoint: 'vsSky' },
      fragment: { module: skyModule, entryPoint: 'fsSky', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
    });

    return Promise.resolve();
  }

  setRing(ring: RingSpec): void {
    this.#ringCirc = ring.circumferenceM;
    if (this.#device) this.#buildTerrainSource(this.#device, ring);
  }

  encode(ctx: Parameters<RenderPass['encode']>[0]): void {
    const device = this.#device;
    if (
      !device ||
      !this.#litPipeline ||
      !this.#skyPipeline ||
      !this.#litGroup0Layout ||
      !this.#wbBuffer ||
      !this.#groundVbo ||
      !this.#groundIbo ||
      !this.#boxLitVbo
    ) {
      return;
    }
    if (this.#boundFrameBuf !== ctx.frameUniforms) {
      this.#litGroup0 = device.createBindGroup({
        label: 'wb lit group0',
        layout: this.#litGroup0Layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#wbBuffer } },
        ],
      });
      this.#boundFrameBuf = ctx.frameUniforms;
    }

    const camS = absS(ctx.view);
    const d = this.#wbData;
    d[0] = deltaS(ANCHOR_S, camS, ctx.ring.circumferenceM);
    d[1] = ctx.view.u - ANCHOR_U;
    d[2] = ctx.view.h;
    d[3] = DEBUG_MODE_INDEX[this.#getDebugMode()];
    d[4] = ctx.ring.radiusM;
    device.queue.writeBuffer(this.#wbBuffer, 0, d);

    this.#color.view = ctx.colorView;
    this.#depth.view = ctx.depthView;
    const pass = ctx.encoder.beginRenderPass(this.#desc);
    pass.setPipeline(this.#litPipeline);
    pass.setBindGroup(0, this.#litGroup0);
    pass.setBindGroup(1, ShadowResources.for(device).bindGroup);
    pass.setVertexBuffer(0, this.#groundVbo);
    pass.setIndexBuffer(this.#groundIbo, 'uint32');
    pass.drawIndexed(this.#groundIndexCount);
    pass.setVertexBuffer(0, this.#boxLitVbo);
    pass.draw(this.#boxVertexCount);
    pass.setPipeline(this.#skyPipeline);
    pass.draw(3);
    pass.end();
  }

  destroy(): void {
    this.#unregisterCaster?.();
    this.#unregisterCaster = null;
    this.#heightfield.setTerrainSource(null);
    this.#source?.destroy();
    this.#source = null;
    this.#groundVbo?.destroy();
    this.#groundIbo?.destroy();
    this.#boxLitVbo?.destroy();
    this.#boxCasterVbo?.destroy();
    this.#wbBuffer?.destroy();
    this.#groundVbo = null;
    this.#groundIbo = null;
    this.#boxLitVbo = null;
    this.#boxCasterVbo = null;
    this.#wbBuffer = null;
    this.#litPipeline = null;
    this.#skyPipeline = null;
    this.#litGroup0 = null;
    this.#boundFrameBuf = null;
    this.#casterGroup1 = null;
    this.#device = null;
  }

  #buildTerrainSource(device: GPUDevice, ring: RingSpec): void {
    this.#source?.destroy();
    const C = this.#ringCirc || ring.circumferenceM;
    const ground: GroundFn = (s, u) => workbenchGroundLocal(deltaS(ANCHOR_S, s, C), u - ANCHOR_U);
    const capacity = Math.min(256, device.limits.maxTextureArrayLayers);
    const source = new FunctionTerrainSource(device, ground, C, capacity);
    for (let level = 0; level < HF_LEVELS.hero; level++) {
      const margin = level <= 1 ? 128 : 0;
      source.addSquare(hfTileLevel(level), ANCHOR_S, ANCHOR_U, hfHalfM(level) + margin);
    }
    this.#source = source;
    this.#heightfield.setTerrainSource(source);
  }
}

export interface ShadowSceneOptions {
  elevationDeg?: number;
  azimuthDeg?: number;
  quality?: Quality;
  debugMode?: ShadowDebugMode;
  hud?: boolean;
  sweep?: boolean;
  walk?: boolean;
  cam?: {
    ds?: number;
    du?: number;
    h?: number;
    yaw?: number;
    pitch?: number;
    fovDeg?: number;
  };
}

type HistSummary = { count: number; p50: number; p95: number; p99: number; max: number };

function summarizeWindows(windows: readonly (ObsRecord & { k: 'hist' })[]): HistSummary | null {
  if (windows.length === 0) return null;
  let total = 0;
  let p95 = 0;
  let p99 = 0;
  let max = 0;
  const pairs: { p50: number; count: number }[] = [];
  for (const w of windows) {
    total += w.count;
    if (w.p95 > p95) p95 = w.p95;
    if (w.p99 > p99) p99 = w.p99;
    if (w.max > max) max = w.max;
    pairs.push({ p50: w.p50, count: w.count });
  }
  pairs.sort((a, b) => a.p50 - b.p50);
  const half = total / 2;
  let acc = 0;
  let p50 = pairs[0]?.p50 ?? 0;
  for (const p of pairs) {
    acc += p.count;
    if (acc >= half) {
      p50 = p.p50;
      break;
    }
  }
  return { count: total, p50, p95, p99, max };
}

export async function mountShadowsWorkbench(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const num = (k: string, d: number) => {
    const v = Number(q.get(k));
    return q.has(k) && Number.isFinite(v) ? v : d;
  };

  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  const statsEl = document.getElementById('stats') as HTMLElement;
  const dockEl = document.getElementById('dock') as HTMLElement;
  const toggleBtn = document.getElementById('toggle-hud') as HTMLButtonElement;
  const errEl = document.getElementById('err') as HTMLElement;
  const elevInput = document.getElementById('elev') as HTMLInputElement;
  const elevVal = document.getElementById('elev-val') as HTMLElement;
  const azimInput = document.getElementById('azim') as HTMLInputElement;
  const azimVal = document.getElementById('azim-val') as HTMLElement;
  const sweepBtn = document.getElementById('btn-sweep') as HTMLButtonElement;
  const hfBtn = document.getElementById('btn-hf-level') as HTMLButtonElement;
  const cascadeBtn = document.getElementById('btn-cascade') as HTMLButtonElement;
  const shadowBtn = document.getElementById('btn-shadow-only') as HTMLButtonElement;
  const qualityBtn = document.getElementById('btn-quality') as HTMLButtonElement;
  const walkBtn = document.getElementById('btn-walk') as HTMLButtonElement;
  const resetBtn = document.getElementById('btn-reset') as HTMLButtonElement;
  const elevPresetBtns = [...document.querySelectorAll<HTMLButtonElement>('button[data-elev]')];

  const initialDebug: ShadowDebugMode =
    q.get('hf') === '1' || q.get('debug') === 'hf-level'
      ? 'hf-level'
      : q.get('debug') === 'cascade'
        ? 'cascade'
        : q.get('debug') === 'shadow'
          ? 'shadow'
          : 'lit';

  const state = {
    quality: (q.get('quality') === 'high' ? 'high' : 'low') as Quality,
    elevationDeg: Math.max(-10, Math.min(90, num('elev', 30))),
    azimuthDeg: ((num('az', 40) % 360) + 360) % 360,
    debugMode: initialDebug,
    hud: q.get('hud') !== '0',
    sweep: q.get('sweep') === '1',
    sweepSpeedDegPerSec: 12,
    walk: q.get('walk') === '1',
    walkPhase: 0,
    ds: num('ds', 0),
    du: num('du', 0),
    h: num('h', workbenchGroundLocal(0, 0) + 12.5),
    yaw: num('yaw', 0.05),
    pitch: num('pitch', -0.22),
    fovDeg: num('fov', 60),
    ready: false,
    fatal: '',
    adapter: '',
    fps: 0,
  };

  const ring: RingSpec = { ...debugRing(), ringClass: 'orbital', widthM: 600_000 };

  initObs({ thread: 'main', dev: true });
  const histWindows = new Map<string, (ObsRecord & { k: 'hist' })[]>();
  const errors: string[] = [];
  const hub = startHub({
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: 'workbench',
      gen: ring.gen,
      address: 'seed:shadows-workbench',
      quality: state.quality,
      gpu: '?',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 5000,
    telemetry: q.get('telemetry') === '1',
    observePage: true,
  });
  hub.addSink({
    name: 'shadows-workbench',
    write(records) {
      for (const r of records) {
        if (r.k === 'hist') {
          let list = histWindows.get(r.n);
          if (!list) {
            list = [];
            histWindows.set(r.n, list);
          }
          list.push(r);
        } else if (r.k === 'error') {
          errors.push(r.msg);
        } else if (r.k === 'event' && r.n === 'gpu' && r.d) {
          state.adapter =
            `${String(r.d.vendor || '')} ${String(r.d.architecture || '')} ${String(r.d.description || '')}`.trim();
          hub.setContext({ gpu: state.adapter || '?' });
        }
      }
    },
  });

  const starState: Star = { x: 0, y: 0, z: 1, visible: 1, angularRadius: 0.0047 };
  const updateStarState = () => {
    const el = state.elevationDeg * DEG;
    const az = state.azimuthDeg * DEG;
    const ce = Math.cos(el);
    starState.x = ce * Math.cos(az);
    starState.y = ce * Math.sin(az);
    starState.z = Math.sin(el);
    starState.visible = starState.z > 0 ? 1 : 0;
  };
  updateStarState();

  const readStar = (
    _ctx: Parameters<typeof HeightfieldPart.prototype.encode>[0],
    out: Star,
  ): Star => {
    out.x = starState.x;
    out.y = starState.y;
    out.z = starState.z;
    out.visible = starState.visible;
    out.angularRadius = starState.angularRadius;
    return out;
  };

  const starLightFill: LightFill = (r, view, sunDir, sunColor, light, time) => {
    sunDir[0] = starState.x;
    sunDir[1] = starState.y;
    sunDir[2] = starState.z;
    sunDir[3] = starState.visible;
    const c = r.star.colorRGB;
    sunColor[0] = c[0];
    sunColor[1] = c[1];
    sunColor[2] = c[2];
    sunColor[3] = starState.angularRadius;
    light.fill(0);
    time[0] = view.timeS;
    time[1] = 0.5;
  };

  const heightfield = new HeightfieldPart(readStar);
  const cascades = new CascadeShadowPart({ star: readStar });
  const shadowsPass = new ShadowsPass(heightfield, cascades);
  const litPass = new ShadowWorkbenchLitPass(heightfield, () => state.debugMode);

  const view = new FakeView();
  const renderer = new Renderer({
    canvas,
    flags: new Set(),
    quality: state.quality,
    view,
    readable: q.get('readable') === '1',
    passes: [
      { id: 'shadows', module: { default: () => shadowsPass } },
      { id: 'shadow-lit', module: { default: () => litPass } },
    ],
    onFatal(reason) {
      state.fatal = reason;
      errEl.textContent = reason;
      errEl.hidden = false;
    },
  });
  renderer.uniforms.lightFill = starLightFill;
  renderer.setRing(ring);

  const syncView = (jump = true) => {
    const absPosS = ANCHOR_S + state.ds;
    const ts0 = Math.floor(absPosS / TILE_BASE_M);
    const localS = absPosS - ts0 * TILE_BASE_M;
    view.set(
      {
        ts0,
        s: localS,
        u: ANCHOR_U + state.du,
        h: state.h,
        yaw: state.yaw,
        pitch: state.pitch,
        fovRad: state.fovDeg * DEG,
      },
      jump,
    );
  };

  const hideAllChrome = q.get('hud') === '0';
  const syncControls = () => {
    elevInput.value = String(state.elevationDeg);
    elevVal.textContent = `${state.elevationDeg.toFixed(1)}°`;
    azimInput.value = String(Math.round(state.azimuthDeg));
    azimVal.textContent = `${Math.round(state.azimuthDeg)}°`;
    sweepBtn.setAttribute('aria-pressed', String(state.sweep));
    sweepBtn.textContent = state.sweep ? 'Sweep: on' : 'Sweep';
    hfBtn.setAttribute('aria-pressed', String(state.debugMode === 'hf-level'));
    hfBtn.textContent = state.debugMode === 'hf-level' ? 'HF level: on' : 'HF level: off';
    cascadeBtn.setAttribute('aria-pressed', String(state.debugMode === 'cascade'));
    cascadeBtn.textContent = state.debugMode === 'cascade' ? 'Cascades: on' : 'Cascades: off';
    shadowBtn.setAttribute('aria-pressed', String(state.debugMode === 'shadow'));
    shadowBtn.textContent = state.debugMode === 'shadow' ? 'Shadow term: on' : 'Shadow term: off';
    qualityBtn.textContent = `Quality: ${state.quality}`;
    walkBtn.setAttribute('aria-pressed', String(state.walk));
    walkBtn.textContent = state.walk ? 'Walk: on' : 'Walk';
    for (const b of elevPresetBtns) {
      const target = Number(b.dataset.elev);
      b.setAttribute('aria-pressed', String(Math.abs(target - state.elevationDeg) < 0.25));
    }
    statsEl.hidden = !state.hud;
    dockEl.hidden = !state.hud;
    toggleBtn.hidden = hideAllChrome && !state.hud;
    toggleBtn.textContent = state.hud ? 'Hide UI (H)' : 'Show UI (H)';
  };

  const settleShadows = async () => {
    const expectedLevels = HF_LEVELS[QUALITY_LEVEL_OF[state.quality]];
    let idle = 0;
    for (let i = 0; i < 120; i++) {
      renderer.frame();
      const st = heightfield.stats;
      const done =
        state.elevationDeg <= 0
          ? st.activeLevel < 0
          : st.validLevels >= expectedLevels && st.activeLevel < 0;
      idle = done ? idle + 1 : 0;
      if (idle >= 2) break;
    }
    if (renderer.device) await renderer.device.queue.onSubmittedWorkDone();
    await new Promise<void>((res) =>
      requestAnimationFrame(() => requestAnimationFrame(() => res())),
    );
  };

  const applyScene = (opts: ShadowSceneOptions) => {
    if (opts.quality && opts.quality !== state.quality) {
      state.quality = opts.quality;
      renderer.setQuality(state.quality);
      hub.setContext({ quality: state.quality });
    }
    if (typeof opts.elevationDeg === 'number' && Number.isFinite(opts.elevationDeg)) {
      state.elevationDeg = Math.max(-10, Math.min(90, opts.elevationDeg));
    }
    if (typeof opts.azimuthDeg === 'number' && Number.isFinite(opts.azimuthDeg)) {
      state.azimuthDeg = ((opts.azimuthDeg % 360) + 360) % 360;
    }
    if (opts.debugMode) state.debugMode = opts.debugMode;
    if (typeof opts.hud === 'boolean') state.hud = opts.hud;
    if (typeof opts.sweep === 'boolean') state.sweep = opts.sweep;
    if (typeof opts.walk === 'boolean') state.walk = opts.walk;
    if (opts.cam) {
      if (typeof opts.cam.ds === 'number') state.ds = opts.cam.ds;
      if (typeof opts.cam.du === 'number') state.du = opts.cam.du;
      if (typeof opts.cam.h === 'number') state.h = opts.cam.h;
      if (typeof opts.cam.yaw === 'number') state.yaw = opts.cam.yaw;
      if (typeof opts.cam.pitch === 'number') state.pitch = opts.cam.pitch;
      if (typeof opts.cam.fovDeg === 'number') state.fovDeg = opts.cam.fovDeg;
    }
    updateStarState();
    syncView(true);
    syncControls();
  };

  const wbHandle = {
    stats() {
      const hists: Record<string, HistSummary> = {};
      for (const [name, list] of histWindows) {
        const s = summarizeWindows(list);
        if (s) hists[name] = s;
      }
      return {
        ready: state.ready,
        fatal: state.fatal,
        fps: state.fps,
        frames: renderer.stats.frames,
        quality: state.quality,
        viewport: { width: canvas.width, height: canvas.height },
        passes: [...renderer.stats.passes],
        adapter: state.adapter,
        errors: [...errors],
        hists,
        shadows: {
          elevationDeg: state.elevationDeg,
          azimuthDeg: state.azimuthDeg,
          debugMode: state.debugMode,
          heightfield: { ...heightfield.stats },
          cascades: { ...cascades.stats },
        },
      };
    },
    async setScene(opts: ShadowSceneOptions): Promise<void> {
      applyScene(opts);
      await settleShadows();
    },
    setSweep(on: boolean, speedDegPerSec = 12) {
      state.sweep = on;
      state.sweepSpeedDegPerSec = speedDegPerSec;
      syncControls();
    },
    setWalk(on: boolean) {
      state.walk = on;
      syncControls();
    },
    resetMetrics() {
      hub.flush();
      histWindows.clear();
    },
    flushMetrics() {
      hub.flush();
    },
  };
  (globalThis as unknown as { __wb: typeof wbHandle }).__wb = wbHandle;

  elevInput.addEventListener('input', () => {
    applyScene({ elevationDeg: Number(elevInput.value) });
  });
  azimInput.addEventListener('input', () => {
    applyScene({ azimuthDeg: Number(azimInput.value) });
  });
  for (const b of elevPresetBtns) {
    b.addEventListener('click', () => {
      applyScene({ elevationDeg: Number(b.dataset.elev) });
    });
  }
  sweepBtn.addEventListener('click', () => applyScene({ sweep: !state.sweep }));
  hfBtn.addEventListener('click', () =>
    applyScene({ debugMode: state.debugMode === 'hf-level' ? 'lit' : 'hf-level' }),
  );
  cascadeBtn.addEventListener('click', () =>
    applyScene({ debugMode: state.debugMode === 'cascade' ? 'lit' : 'cascade' }),
  );
  shadowBtn.addEventListener('click', () =>
    applyScene({ debugMode: state.debugMode === 'shadow' ? 'lit' : 'shadow' }),
  );
  qualityBtn.addEventListener('click', () =>
    applyScene({ quality: state.quality === 'low' ? 'high' : 'low' }),
  );
  walkBtn.addEventListener('click', () => applyScene({ walk: !state.walk }));
  resetBtn.addEventListener('click', () =>
    applyScene({
      walk: false,
      cam: {
        ds: 0,
        du: 0,
        h: workbenchGroundLocal(0, 0) + 12.5,
        yaw: 0.05,
        pitch: -0.22,
        fovDeg: 60,
      },
    }),
  );
  toggleBtn.addEventListener('click', () => applyScene({ hud: !state.hud }));

  const keys = new Set<string>();
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    state.yaw += dx * 0.004;
    state.pitch = Math.max(-1.45, Math.min(1.45, state.pitch - dy * 0.004));
    syncView(true);
  });
  canvas.addEventListener('pointerup', () => {
    dragging = false;
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'h' || e.key === 'H') {
      applyScene({ hud: !state.hud });
      return;
    }
    keys.add(e.code);
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.resize(window.innerWidth, window.innerHeight, dpr);
  };
  window.addEventListener('resize', resize);

  try {
    await renderer.start();
    resize();
    const tEnd = performance.now() + 5000;
    while (renderer.stats.passes.length < 2 && performance.now() < tEnd) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!renderer.stats.passes.includes('shadows')) {
      throw new Error(`shadows pass missing (passes: ${renderer.stats.passes.join(', ')})`);
    }
    syncView(true);
    syncControls();
    await settleShadows();
    state.ready = true;
  } catch (err) {
    state.fatal = err instanceof Error ? err.message : String(err);
    errEl.textContent = state.fatal;
    errEl.hidden = false;
    return;
  }

  let prevMs = performance.now();
  let fpsCount = 0;
  let fpsStart = prevMs;
  const renderStatsText = () => {
    const row = (n: string) => {
      const last = histWindows.get(n)?.at(-1);
      const s = last ?? summarizeWindows(histWindows.get(n) ?? []);
      return s
        ? `${n.padEnd(16)} p50 ${s.p50.toFixed(3).padStart(6)}  p95 ${s.p95.toFixed(3).padStart(6)}  max ${s.max.toFixed(3).padStart(6)} ms`
        : `${n.padEnd(16)} (waiting: 5 s window)`;
    };
    const hf = heightfield.stats;
    const cs = cascades.stats;
    statsEl.textContent = [
      `${state.fps.toFixed(1)} fps  ${canvas.width}x${canvas.height}  quality=${state.quality}  elev=${state.elevationDeg.toFixed(1)}°  az=${Math.round(state.azimuthDeg)}°  view=${state.debugMode}`,
      `hf valid=${hf.validLevels} active=${hf.activeLevel} updates=${hf.updates}   cascades=${cs.cascades} casters=${cs.casters} passes=${cs.passes}`,
      'drag to look, WASD/Q/E to move, H hide UI',
      '',
      row('gpu.shadows'),
      row('gpu.shadow-lit'),
      row('gpu.tonemap'),
      row('render.frame'),
      row('render.encode'),
      ...(errors.length ? ['', `errors (${errors.length}):`, ...errors.slice(-4)] : []),
    ].join('\n');
  };

  const loop = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - prevMs) / 1000));
    prevMs = now;
    let moved = false;
    if (state.sweep) {
      state.azimuthDeg = (state.azimuthDeg + state.sweepSpeedDegPerSec * dt) % 360;
      updateStarState();
      azimInput.value = String(Math.round(state.azimuthDeg));
      azimVal.textContent = `${Math.round(state.azimuthDeg)}°`;
    }
    if (state.walk) {
      state.walkPhase += dt;
      // Cross level 0's 48 m recenter threshold repeatedly within the 6 s bench window.
      state.ds = Math.sin(state.walkPhase * 0.65) * 72;
      state.du = Math.cos(state.walkPhase * 0.45) * 28;
      state.h = workbenchGroundLocal(state.ds, state.du) + 12.5;
      moved = true;
    }
    const speed = 24 * dt;
    const fw = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    const rt = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    const up = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
    if (fw !== 0 || rt !== 0 || up !== 0) {
      const cy = Math.cos(state.yaw);
      const sy = Math.sin(state.yaw);
      state.ds += (fw * cy - rt * sy) * speed;
      state.du += (fw * sy + rt * cy) * speed;
      state.h += up * speed;
      moved = true;
    }
    if (moved) syncView(true);

    renderer.frame(now);
    fpsCount++;
    if (now - fpsStart >= 400) {
      state.fps = (fpsCount * 1000) / (now - fpsStart);
      fpsCount = 0;
      fpsStart = now;
      if (state.hud) renderStatsText();
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  window.addEventListener('beforeunload', () => {
    renderer.destroy();
  });
}

void mountShadowsWorkbench();
