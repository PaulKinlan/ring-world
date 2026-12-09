// Interactive workbench for 3D models (`pnpm wb models`, `docs/tasks/render-model-workbench.md`, #1113).
// Inspects any model under any star class, ring condition, province palette, and LOD (or 2,000 instances
// of three models for real-GPU budget checks against `BUDGETS.modelsGpuMs = 0.8 ms`).
//
// TEMP DRAFT MIRROR: Staged in parallel while #1095 (`contract-models`, PR #1089),
// #1100 (`render-model-reader`, PR #1151), and #1102 (`render-model-pass`, PR #1125) land on `main`.
// Once they merge, replace the local mirror types & pass below with direct `@arcward/core` and
// `../src/models/{store,pass}.ts` imports.
import { materials, provinceStyles, starClasses } from '@arcward/content';
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type Quality,
  type RenderPass,
  type RingSpec,
  type StarClass,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { debugRing } from '../src/debug/ring.ts';
import { Renderer } from '../src/frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../src/frame/targets.ts';
import { FakeView } from '../src/frame/testing.ts';

// ── Local contract mirror matching PR #1089 (`contract-models`) ───────────────
const MODELS_GPU_BUDGET_MS = 0.8;
const MODEL_INSTANCE_STRIDE = 8;
const MODEL_VERTEX_STRIDE_BYTES = 24;

type ModelKind = 'prop' | 'ruin' | 'station' | 'craft';
type RingCondition = RingSpec['condition'];
type ForcedLod = 'auto' | 0 | 1 | 2;
type WorkbenchMode = 'inspect' | 'bench2000';

interface ModelLodRange {
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly maxDistanceM: number;
}

interface GeneratedModel {
  readonly id: string;
  readonly label: string;
  readonly kind: ModelKind;
  readonly vertexBytes: Uint8Array<ArrayBuffer>;
  readonly indices: Uint16Array<ArrayBuffer>;
  readonly lods: readonly [ModelLodRange, ModelLodRange, ModelLodRange];
  readonly radiusM: number;
  readonly centerH: number;
}

// ── Octahedral normal + 24-byte `MODEL_VERTEX_LAYOUT` packer ──────────────────
function octEncodeSnorm16(nx: number, ny: number, nz: number): [number, number] {
  const len = Math.hypot(nx, ny, nz) || 1;
  let x = nx / len;
  let y = ny / len;
  const z = nz / len;
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  x /= l1;
  y /= l1;
  if (z < 0) {
    const ox = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
    const oy = (1 - Math.abs(x)) * (y >= 0 ? 1 : -1);
    x = ox;
    y = oy;
  }
  const toS16 = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * 32767)));
  return [toS16(x), toS16(y)];
}

class MeshBuilder {
  readonly #verts: number[] = [];
  readonly #indices: number[] = [];
  #minX = Number.POSITIVE_INFINITY;
  #minY = Number.POSITIVE_INFINITY;
  #minZ = Number.POSITIVE_INFINITY;
  #maxX = Number.NEGATIVE_INFINITY;
  #maxY = Number.NEGATIVE_INFINITY;
  #maxZ = Number.NEGATIVE_INFINITY;

  get vertexCount(): number {
    return this.#verts.length / 12;
  }

  get indexCount(): number {
    return this.#indices.length;
  }

  addVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    matId: number,
    ao: number,
    edgeWear: number,
  ): number {
    const idx = this.vertexCount;
    this.#verts.push(x, y, z, nx, ny, nz, u, v, matId, ao, edgeWear, 0);
    if (x < this.#minX) this.#minX = x;
    if (y < this.#minY) this.#minY = y;
    if (z < this.#minZ) this.#minZ = z;
    if (x > this.#maxX) this.#maxX = x;
    if (y > this.#maxY) this.#maxY = y;
    if (z > this.#maxZ) this.#maxZ = z;
    return idx;
  }

  addBox(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    matId: number,
    aoBase = 0.88,
    wearBase = 0.3,
  ): void {
    const hx = sx * 0.5;
    const hy = sy * 0.5;
    const hz = sz * 0.5;
    const faces: ReadonlyArray<{
      n: readonly [number, number, number];
      c: ReadonlyArray<readonly [number, number, number, number, number]>;
    }> = [
      {
        n: [0, 0, 1],
        c: [
          [-hx, -hy, hz, 0, 0],
          [hx, -hy, hz, 1, 0],
          [hx, hy, hz, 1, 1],
          [-hx, hy, hz, 0, 1],
        ],
      },
      {
        n: [0, 0, -1],
        c: [
          [-hx, hy, -hz, 0, 0],
          [hx, hy, -hz, 1, 0],
          [hx, -hy, -hz, 1, 1],
          [-hx, -hy, -hz, 0, 1],
        ],
      },
      {
        n: [1, 0, 0],
        c: [
          [hx, -hy, -hz, 0, 0],
          [hx, hy, -hz, 1, 0],
          [hx, hy, hz, 1, 1],
          [hx, -hy, hz, 0, 1],
        ],
      },
      {
        n: [-1, 0, 0],
        c: [
          [-hx, hy, -hz, 0, 0],
          [-hx, -hy, -hz, 1, 0],
          [-hx, -hy, hz, 1, 1],
          [-hx, hy, hz, 0, 1],
        ],
      },
      {
        n: [0, 1, 0],
        c: [
          [hx, hy, -hz, 0, 0],
          [-hx, hy, -hz, 1, 0],
          [-hx, hy, hz, 1, 1],
          [hx, hy, hz, 0, 1],
        ],
      },
      {
        n: [0, -1, 0],
        c: [
          [-hx, -hy, -hz, 0, 0],
          [hx, -hy, -hz, 1, 0],
          [hx, -hy, hz, 1, 1],
          [-hx, -hy, hz, 0, 1],
        ],
      },
    ];
    for (const face of faces) {
      const base = this.vertexCount;
      for (const [dx, dy, dz, u, v] of face.c) {
        const zWorld = cz + dz;
        const ao = Math.max(0.35, Math.min(1, aoBase * (0.72 + 0.28 * Math.min(1, zWorld / 4))));
        const wear = Math.max(0, Math.min(1, wearBase + (dz > 0 ? 0.28 : 0)));
        this.addVertex(
          cx + dx,
          cy + dy,
          zWorld,
          face.n[0],
          face.n[1],
          face.n[2],
          u,
          v,
          matId,
          ao,
          wear,
        );
      }
      this.#indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  addPrism(
    sides: number,
    z0: number,
    z1: number,
    r0: number,
    r1: number,
    matId: number,
    wear = 0.35,
  ): void {
    const step = (Math.PI * 2) / sides;
    for (let i = 0; i < sides; i++) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      const c0 = Math.cos(a0);
      const s0 = Math.sin(a0);
      const c1 = Math.cos(a1);
      const s1 = Math.sin(a1);
      const nx = Math.cos((a0 + a1) * 0.5);
      const ny = Math.sin((a0 + a1) * 0.5);
      const base = this.vertexCount;
      const ao0 = Math.min(1, 0.65 + 0.35 * Math.min(1, z0 / 5));
      const ao1 = Math.min(1, 0.72 + 0.28 * Math.min(1, z1 / 5));
      this.addVertex(c0 * r0, s0 * r0, z0, nx, ny, 0.12, i / sides, 0, matId, ao0, wear * 0.6);
      this.addVertex(
        c1 * r0,
        s1 * r0,
        z0,
        nx,
        ny,
        0.12,
        (i + 1) / sides,
        0,
        matId,
        ao0,
        wear * 0.6,
      );
      this.addVertex(c1 * r1, s1 * r1, z1, nx, ny, 0.12, (i + 1) / sides, 1, matId, ao1, wear);
      this.addVertex(c0 * r1, s0 * r1, z1, nx, ny, 0.12, i / sides, 1, matId, ao1, wear);
      this.#indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    // Top cap
    const center = this.addVertex(0, 0, z1, 0, 0, 1, 0.5, 0.5, matId, 1, wear + 0.2);
    for (let i = 0; i < sides; i++) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      const v0 = this.addVertex(
        Math.cos(a0) * r1,
        Math.sin(a0) * r1,
        z1,
        0,
        0,
        1,
        0.5 + 0.5 * Math.cos(a0),
        0.5 + 0.5 * Math.sin(a0),
        matId,
        0.96,
        wear + 0.25,
      );
      const v1 = this.addVertex(
        Math.cos(a1) * r1,
        Math.sin(a1) * r1,
        z1,
        0,
        0,
        1,
        0.5 + 0.5 * Math.cos(a1),
        0.5 + 0.5 * Math.sin(a1),
        matId,
        0.96,
        wear + 0.25,
      );
      this.#indices.push(center, v0, v1);
    }
  }

  finish(
    id: string,
    label: string,
    kind: ModelKind,
    lods: readonly [ModelLodRange, ModelLodRange, ModelLodRange],
  ): GeneratedModel {
    const vCount = this.vertexCount;
    const buf = new ArrayBuffer(vCount * MODEL_VERTEX_STRIDE_BYTES);
    const view = new DataView(buf);
    for (let i = 0; i < vCount; i++) {
      const src = i * 12;
      const dst = i * MODEL_VERTEX_STRIDE_BYTES;
      view.setFloat32(dst + 0, this.#verts[src] ?? 0, true);
      view.setFloat32(dst + 4, this.#verts[src + 1] ?? 0, true);
      view.setFloat32(dst + 8, this.#verts[src + 2] ?? 0, true);
      const [ox, oy] = octEncodeSnorm16(
        this.#verts[src + 3] ?? 0,
        this.#verts[src + 4] ?? 0,
        this.#verts[src + 5] ?? 1,
      );
      view.setInt16(dst + 12, ox, true);
      view.setInt16(dst + 14, oy, true);
      view.setUint16(
        dst + 16,
        Math.round(Math.max(0, Math.min(1, this.#verts[src + 6] ?? 0)) * 65535),
        true,
      );
      view.setUint16(
        dst + 18,
        Math.round(Math.max(0, Math.min(1, this.#verts[src + 7] ?? 0)) * 65535),
        true,
      );
      view.setUint8(dst + 20, Math.max(0, Math.min(7, Math.round(this.#verts[src + 8] ?? 0))));
      view.setUint8(
        dst + 21,
        Math.round(Math.max(0, Math.min(1, this.#verts[src + 9] ?? 1)) * 255),
      );
      view.setUint8(
        dst + 22,
        Math.round(Math.max(0, Math.min(1, this.#verts[src + 10] ?? 0)) * 255),
      );
      view.setUint8(dst + 23, 0);
    }
    const padCount = (this.#indices.length + 1) & ~1;
    const idxBuf = new ArrayBuffer(padCount * 2);
    const indices = new Uint16Array(idxBuf);
    for (let i = 0; i < this.#indices.length; i++) {
      indices[i] = this.#indices[i] ?? 0;
    }
    const radiusM = Math.max(
      1,
      Math.hypot(
        Math.max(Math.abs(this.#minX), Math.abs(this.#maxX)),
        Math.max(Math.abs(this.#minY), Math.abs(this.#maxY)),
        Math.max(Math.abs(this.#minZ), Math.abs(this.#maxZ)),
      ),
    );
    const centerH = 0.5 * (this.#minZ + this.#maxZ);
    return { id, label, kind, vertexBytes: new Uint8Array(buf), indices, lods, radiusM, centerH };
  }
}

function buildTestModels(): GeneratedModel[] {
  // 1. Builder Ruin Obelisk (3 real LODs)
  const ob = new MeshBuilder();
  const ob0Start = ob.indexCount;
  ob.addBox(0, 0, 0.45, 3.6, 3.6, 0.9, 0, 0.78, 0.42);
  ob.addBox(0, 0, 1.15, 2.7, 2.7, 0.5, 0, 0.85, 0.5);
  ob.addPrism(8, 1.4, 7.6, 1.12, 0.62, 0, 0.36);
  ob.addPrism(8, 7.6, 8.9, 0.62, 0.08, 1, 0.65);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ob.addBox(Math.cos(a) * 0.92, Math.sin(a) * 0.92, 4.3, 0.24, 0.24, 5.2, 2, 0.92, 0.55);
  }
  const ob0Count = ob.indexCount - ob0Start;
  const ob1Start = ob.indexCount;
  ob.addBox(0, 0, 0.6, 3.4, 3.4, 1.2, 0, 0.8, 0.4);
  ob.addPrism(6, 1.2, 8.8, 1.05, 0.18, 0, 0.4);
  const ob1Count = ob.indexCount - ob1Start;
  const ob2Start = ob.indexCount;
  ob.addPrism(4, 0, 8.8, 1.35, 0.2, 0, 0.45);
  const ob2Count = ob.indexCount - ob2Start;
  const obelisk = ob.finish('ruin-obelisk', 'Ruin Obelisk', 'ruin', [
    { firstIndex: ob0Start, indexCount: ob0Count, maxDistanceM: 45 },
    { firstIndex: ob1Start, indexCount: ob1Count, maxDistanceM: 140 },
    { firstIndex: ob2Start, indexCount: ob2Count, maxDistanceM: 600 },
  ]);

  // 2. Builder Gateway Arch (3 real LODs)
  const ar = new MeshBuilder();
  const ar0Start = ar.indexCount;
  for (const s of [-1, 1]) {
    ar.addBox(s * 2.4, 0, 0.4, 1.9, 1.9, 0.8, 0, 0.78, 0.4);
    ar.addBox(s * 2.4, 0, 3.3, 1.35, 1.35, 5.0, 0, 0.86, 0.36);
    ar.addBox(s * 2.4, 0, 6.0, 1.65, 1.65, 0.45, 1, 0.92, 0.55);
    ar.addBox(s * 1.78, 0, 5.1, 0.35, 0.95, 1.4, 2, 0.9, 0.5);
  }
  ar.addBox(0, 0, 6.65, 6.8, 1.55, 0.95, 0, 0.94, 0.48);
  ar.addBox(0, 0, 7.35, 5.4, 1.15, 0.5, 1, 0.98, 0.65);
  ar.addBox(0, 0, 6.65, 1.1, 1.75, 1.25, 2, 0.96, 0.6);
  const ar0Count = ar.indexCount - ar0Start;
  const ar1Start = ar.indexCount;
  ar.addBox(-2.4, 0, 3.1, 1.45, 1.45, 6.2, 0, 0.84, 0.38);
  ar.addBox(2.4, 0, 3.1, 1.45, 1.45, 6.2, 0, 0.84, 0.38);
  ar.addBox(0, 0, 6.75, 6.6, 1.55, 1.15, 1, 0.94, 0.52);
  const ar1Count = ar.indexCount - ar1Start;
  const ar2Start = ar.indexCount;
  ar.addBox(-2.4, 0, 3.2, 1.4, 1.4, 6.4, 0, 0.84, 0.4);
  ar.addBox(2.4, 0, 3.2, 1.4, 1.4, 6.4, 0, 0.84, 0.4);
  ar.addBox(0, 0, 6.8, 6.4, 1.4, 1.0, 0, 0.92, 0.5);
  const ar2Count = ar.indexCount - ar2Start;
  const arch = ar.finish('ruin-arch', 'Builder Arch', 'ruin', [
    { firstIndex: ar0Start, indexCount: ar0Count, maxDistanceM: 60 },
    { firstIndex: ar1Start, indexCount: ar1Count, maxDistanceM: 180 },
    { firstIndex: ar2Start, indexCount: ar2Count, maxDistanceM: 750 },
  ]);

  // 3. Open-Air Flycycle Hull (3 real LODs)
  const fc = new MeshBuilder();
  const fc0Start = fc.indexCount;
  fc.addBox(0, 0, 1.05, 3.2, 0.72, 0.42, 1, 0.9, 0.35);
  fc.addBox(1.55, 0, 1.12, 1.1, 0.52, 0.32, 1, 0.95, 0.45);
  fc.addBox(-0.35, 0, 1.45, 0.95, 0.58, 0.35, 2, 0.92, 0.25);
  fc.addBox(-1.4, 0, 1.25, 0.85, 0.45, 0.55, 1, 0.88, 0.5);
  for (const s of [-1, 1]) {
    fc.addBox(0.3, s * 0.72, 0.95, 2.3, 0.28, 0.24, 1, 0.85, 0.48);
    fc.addBox(-0.95, s * 0.78, 0.98, 0.55, 0.34, 0.3, 2, 0.95, 0.65);
    fc.addBox(1.2, s * 0.58, 1.0, 0.9, 0.16, 0.14, 1, 0.92, 0.4);
  }
  const fc0Count = fc.indexCount - fc0Start;
  const fc1Start = fc.indexCount;
  fc.addBox(0.15, 0, 1.08, 3.9, 0.72, 0.44, 1, 0.9, 0.38);
  fc.addBox(0.1, -0.72, 0.95, 2.2, 0.28, 0.24, 1, 0.85, 0.45);
  fc.addBox(0.1, 0.72, 0.95, 2.2, 0.28, 0.24, 1, 0.85, 0.45);
  const fc1Count = fc.indexCount - fc1Start;
  const fc2Start = fc.indexCount;
  fc.addBox(0.1, 0, 1.08, 3.8, 1.5, 0.46, 1, 0.88, 0.4);
  const fc2Count = fc.indexCount - fc2Start;
  const flycycle = fc.finish('craft-flycycle', 'Flycycle Hull', 'craft', [
    { firstIndex: fc0Start, indexCount: fc0Count, maxDistanceM: 35 },
    { firstIndex: fc1Start, indexCount: fc1Count, maxDistanceM: 120 },
    { firstIndex: fc2Start, indexCount: fc2Count, maxDistanceM: 450 },
  ]);

  return [obelisk, arch, flycycle];
}

// ── Colour-free instanced WebGPU preview pass (`gpu.models`) ──────────────────
const MODELS_WGSL = /* wgsl */ `
struct PaletteUniforms {
  stone: vec4<f32>,
  metal: vec4<f32>,
  accent: vec4<f32>,
  weather: vec4<f32>, // x: wear/moss 0..1, y: dirt 0..1, z: sunWarmth, w: pad
};

struct ModelInstance {
  posYaw: vec4<f32>,    // xyz cam-rel m, w yaw rad
  params: vec4<f32>,    // x scale, y modelIndex, z tintSeed, w fade
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> pal: PaletteUniforms;
@group(0) @binding(2) var<storage, read> instances: array<ModelInstance>;

struct VIn {
  @location(0) pos: vec3<f32>,
  @location(1) normalOct: vec2<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) masks: vec4<f32>,
};

struct VOut {
  @builtin(position) clip: vec4<f32>,
  @location(0) camRel: vec3<f32>,
  @location(1) worldN: vec3<f32>,
  @location(2) masks: vec4<f32>,
  @location(3) seedFade: vec2<f32>,
};

fn octDecode(e: vec2<f32>) -> vec3<f32> {
  var v = vec3<f32>(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) {
    let sx = select(-1.0, 1.0, v.x >= 0.0);
    let sy = select(-1.0, 1.0, v.y >= 0.0);
    v = vec3<f32>((1.0 - abs(v.y)) * sx, (1.0 - abs(v.x)) * sy, v.z);
  }
  return normalize(v);
}

@vertex
fn vs(in: VIn, @builtin(instance_index) ii: u32) -> VOut {
  let inst = instances[ii];
  let c = cos(inst.posYaw.w);
  let s = sin(inst.posYaw.w);
  let sc = inst.params.x;
  let localP = vec3<f32>(
    (in.pos.x * c - in.pos.y * s) * sc,
    (in.pos.x * s + in.pos.y * c) * sc,
    in.pos.z * sc,
  );
  let n0 = octDecode(in.normalOct);
  let worldN = normalize(vec3<f32>(n0.x * c - n0.y * s, n0.x * s + n0.y * c, n0.z));
  let camRel = inst.posYaw.xyz + localP;
  var out: VOut;
  out.clip = frame.viewProj * vec4<f32>(camRel, 1.0);
  out.camRel = camRel;
  out.worldN = worldN;
  out.masks = in.masks;
  out.seedFade = vec2<f32>(inst.params.z, inst.params.w);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  let N = normalize(in.worldN);
  let V = normalize(-in.camRel);
  let L = normalize(frame.sunDir.xyz);
  let matId = i32(round(in.masks.x * 255.0));
  let ao = in.masks.y;
  let edgeWear = in.masks.z;
  let seed = in.seedFade.x;

  var baseCol = pal.stone.rgb;
  var rough = 0.78;
  var f0 = 0.04;
  if (matId == 1) {
    baseCol = pal.metal.rgb;
    rough = 0.34;
    f0 = 0.14;
  } else if (matId >= 2) {
    baseCol = pal.accent.rgb;
    rough = 0.45;
    f0 = 0.07;
  }

  // Deterministic per-instance tint + ring condition weathering (edge wear & top-face moss/dust).
  let seedShift = 0.90 + 0.20 * fract(seed * 1.6180339);
  baseCol *= seedShift;
  let wearAmt = clamp(pal.weather.x * (0.4 + 0.9 * edgeWear), 0.0, 1.0);
  let dustCol = vec3<f32>(0.24, 0.22, 0.18);
  let mossCol = vec3<f32>(0.10, 0.18, 0.08);
  let upMoss = smoothstep(0.45, 0.88, N.z) * pal.weather.x * 0.65;
  baseCol = mix(baseCol, dustCol, wearAmt * 0.42);
  baseCol = mix(baseCol, mossCol, upMoss);
  rough = clamp(rough + wearAmt * 0.28 + upMoss * 0.2, 0.18, 0.96);

  let ndl = max(dot(N, L), 0.0);
  let sunRad = frame.sunColor.rgb * frame.sunDir.w;
  var direct = vec3<f32>(0.0);
  if (ndl > 0.0 && frame.sunDir.w > 0.0) {
    let hv = L + V;
    let hLen2 = dot(hv, hv);
    var spec = 0.0;
    if (hLen2 > 1e-8) {
      let H = hv * inverseSqrt(hLen2);
      let ndh = max(dot(N, H), 0.0);
      let shininess = mix(72.0, 6.0, rough * rough);
      let denom = shininess - shininess * ndh + 1.0;
      spec = (ndh / (denom * denom)) * (shininess + 2.0) * (1.0 / 25.132741);
    }
    direct = (baseCol * ndl + vec3<f32>(f0 * spec)) * sunRad;
  }
  let skyFill = vec3<f32>(0.14, 0.20, 0.30) * (0.28 + 0.72 * frame.sunDir.w);
  let groundFill = vec3<f32>(0.05, 0.05, 0.045) * (0.28 + 0.72 * frame.sunDir.w);
  let hemi = mix(groundFill, skyFill, N.z * 0.5 + 0.5);
  return vec4<f32>(baseCol * hemi * ao + direct, 1.0);
}
`;

interface GpuModelMesh {
  readonly model: GeneratedModel;
  readonly vb: GPUBuffer;
  readonly ib: GPUBuffer;
}

class WorkbenchModelsPass implements RenderPass {
  readonly name = 'models';
  readonly order = PASS_ORDER.terrain + 15;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #bgl: GPUBindGroupLayout | null = null;
  #paletteBuf: GPUBuffer | null = null;
  #instanceBuf: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #cachedFrameUniforms: GPUBuffer | null = null;
  #meshes: GpuModelMesh[] = [];
  readonly #paletteData = new Float32Array(16);
  #paletteDirty = true;
  #instanceData = new Float32Array(2048 * MODEL_INSTANCE_STRIDE);
  #drawBuckets: Array<{ modelIdx: number; lod: 0 | 1 | 2; first: number; count: number }> = [];
  #instanceCount = 0;
  #instancesDirty = false;
  #models: readonly GeneratedModel[];

  drawnInstances = 0;
  drawnTriangles = 0;
  activeLodLabel = 'auto';

  constructor(models: readonly GeneratedModel[]) {
    this.#models = models;
  }

  setPalette(
    stone: readonly [number, number, number],
    metal: readonly [number, number, number],
    accent: readonly [number, number, number],
    wear: number,
  ): void {
    this.#paletteData.set([stone[0], stone[1], stone[2], 1], 0);
    this.#paletteData.set([metal[0], metal[1], metal[2], 1], 4);
    this.#paletteData.set([accent[0], accent[1], accent[2], 1], 8);
    this.#paletteData.set([wear, wear * 0.6, 0, 0], 12);
    this.#paletteDirty = true;
  }

  setInstances(
    packed: Float32Array,
    count: number,
    buckets: Array<{ modelIdx: number; lod: 0 | 1 | 2; first: number; count: number }>,
    lodLabel: string,
  ): void {
    const floats = count * MODEL_INSTANCE_STRIDE;
    if (this.#instanceData.length < floats) {
      this.#instanceData = new Float32Array(Math.max(floats, 2048 * MODEL_INSTANCE_STRIDE));
    }
    this.#instanceData.set(packed.subarray(0, floats), 0);
    this.#instanceCount = count;
    this.#drawBuckets = buckets;
    this.activeLodLabel = lodLabel;
    this.#instancesDirty = true;
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    this.#device = device;
    const mod = device.createShaderModule({
      label: 'models-workbench',
      code: `${FRAME_UNIFORMS_WGSL}\n${MODELS_WGSL}`,
    });
    const bgl = device.createBindGroupLayout({
      label: 'models-workbench-bgl',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.#bgl = bgl;
    this.#pipeline = device.createRenderPipeline({
      label: 'models-workbench-pipe',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
      vertex: {
        module: mod,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: MODEL_VERTEX_STRIDE_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'snorm16x2' },
              { shaderLocation: 2, offset: 16, format: 'unorm16x2' },
              { shaderLocation: 3, offset: 20, format: 'unorm8x4' },
            ],
          },
        ],
      },
      fragment: {
        module: mod,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT }],
      },
      primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'back' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    });
    this.#paletteBuf = device.createBuffer({
      label: 'models-workbench-palette',
      size: 64,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.#instanceBuf = device.createBuffer({
      label: 'models-workbench-instances',
      size: 4096 * MODEL_INSTANCE_STRIDE * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.#meshes = this.#models.map((model) => {
      const vb = device.createBuffer({
        label: `model-vb-${model.id}`,
        size: Math.max(24, model.vertexBytes.byteLength),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(vb, 0, model.vertexBytes);
      const ib = device.createBuffer({
        label: `model-ib-${model.id}`,
        size: Math.max(4, model.indices.byteLength),
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(ib, 0, model.indices);
      return { model, vb, ib };
    });
    this.#paletteDirty = true;
    this.#instancesDirty = true;
  }

  setRing(_ring: RingSpec): void {}

  encode(ctx: FrameContext): void {
    this.drawnInstances = 0;
    this.drawnTriangles = 0;
    if (
      !this.#device ||
      !this.#pipeline ||
      !this.#bgl ||
      !this.#paletteBuf ||
      !this.#instanceBuf ||
      this.#instanceCount === 0
    ) {
      return;
    }
    if (this.#paletteDirty) {
      this.#device.queue.writeBuffer(this.#paletteBuf, 0, this.#paletteData);
      this.#paletteDirty = false;
    }
    if (this.#instancesDirty) {
      const floats = Math.min(this.#instanceCount, 4096) * MODEL_INSTANCE_STRIDE;
      this.#device.queue.writeBuffer(this.#instanceBuf, 0, this.#instanceData, 0, floats);
      this.#instancesDirty = false;
    }
    if (!this.#bindGroup || this.#cachedFrameUniforms !== ctx.frameUniforms) {
      this.#cachedFrameUniforms = ctx.frameUniforms;
      this.#bindGroup = this.#device.createBindGroup({
        label: 'models-workbench-bg',
        layout: this.#bgl,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#paletteBuf } },
          { binding: 2, resource: { buffer: this.#instanceBuf } },
        ],
      });
    }
    const pass = ctx.encoder.beginRenderPass({
      label: 'models',
      colorAttachments: [
        {
          view: ctx.colorView,
          loadOp: 'clear',
          clearValue: { r: 0.055, g: 0.085, b: 0.135, a: 1 },
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: ctx.depthView,
        depthLoadOp: 'clear',
        depthClearValue: 0,
        depthStoreOp: 'store',
      },
    });
    try {
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      for (const b of this.#drawBuckets) {
        const mesh = this.#meshes[b.modelIdx];
        if (!mesh || b.count <= 0) continue;
        const range = mesh.model.lods[b.lod];
        if (!range || range.indexCount <= 0) continue;
        pass.setVertexBuffer(0, mesh.vb);
        pass.setIndexBuffer(mesh.ib, 'uint16');
        pass.drawIndexed(range.indexCount, b.count, range.firstIndex, 0, b.first);
        this.drawnInstances += b.count;
        this.drawnTriangles += Math.floor(range.indexCount / 3) * b.count;
      }
    } finally {
      pass.end();
    }
  }

  destroy(): void {
    for (const m of this.#meshes) {
      m.vb.destroy();
      m.ib.destroy();
    }
    this.#meshes = [];
    this.#paletteBuf?.destroy();
    this.#instanceBuf?.destroy();
    this.#paletteBuf = null;
    this.#instanceBuf = null;
    this.#bindGroup = null;
    this.#cachedFrameUniforms = null;
    this.#pipeline = null;
    this.#bgl = null;
    this.#device = null;
  }
}

// ── UI + Renderer bootstrap ───────────────────────────────────────────────────
const params = new URLSearchParams(location.search);
const canvas = document.getElementById('c') as HTMLCanvasElement;
const statsEl = document.getElementById('stats') as HTMLPreElement;
const controlsEl = document.getElementById('controls') as HTMLDivElement;
const modeSel = document.getElementById('mode') as HTMLSelectElement;
const modelSel = document.getElementById('model') as HTMLSelectElement;
const lodSel = document.getElementById('lod') as HTMLSelectElement;
const starSel = document.getElementById('star') as HTMLSelectElement;
const condSel = document.getElementById('condition') as HTMLSelectElement;
const provSel = document.getElementById('province') as HTMLSelectElement;
const todInput = document.getElementById('tod') as HTMLInputElement;
const orbitToggle = document.getElementById('orbit') as HTMLInputElement;
const resetBtn = document.getElementById('reset') as HTMLButtonElement;

if (params.get('hud') === '0') {
  statsEl.style.display = 'none';
  controlsEl.style.display = 'none';
}

for (const sc of starClasses) {
  const opt = document.createElement('option');
  opt.value = sc.id;
  opt.textContent = `${sc.id} — ${sc.name}`;
  starSel.append(opt);
}
if (starClasses.some((s) => s.id === 'G')) starSel.value = 'G';

for (const ps of provinceStyles) {
  const opt = document.createElement('option');
  opt.value = ps.id;
  opt.textContent = ps.name;
  provSel.append(opt);
}

const testModels = buildTestModels();
const pass = new WorkbenchModelsPass(testModels);
const view = new FakeView();
const activeRing: RingSpec = debugRing();

let mode: WorkbenchMode = params.get('mode') === 'bench2000' ? 'bench2000' : 'inspect';
let selectedModelId = params.get('model') ?? 'ruin-obelisk';
let forcedLod: ForcedLod = 'auto';
let dayFrac = 0.42;
let yaw = 0.65;
let pitch = -0.32;
let radius = mode === 'bench2000' ? 145 : 15;
let uncapturedErrors = 0;
let adapterName = 'unknown';
let ready = false;
let fatalMsg = '';

modeSel.value = mode;
modelSel.value = selectedModelId;

const CONDITION_WEAR: Readonly<Record<RingCondition, number>> = {
  pristine: 0.08,
  weathered: 0.42,
  failing: 0.72,
  wrecked: 0.96,
};

function materialColorWithOffset(
  key: string,
  offsets: Readonly<Record<string, readonly [number, number, number]>> | undefined,
  fallback: readonly [number, number, number],
): readonly [number, number, number] {
  const base = materials.find((m) => m.key === key)?.baseColorRGB ?? fallback;
  const off = offsets?.[key];
  return [
    Math.max(0.02, Math.min(0.95, base[0] + (off ? off[0] : 0))),
    Math.max(0.02, Math.min(0.95, base[1] + (off ? off[1] : 0))),
    Math.max(0.02, Math.min(0.95, base[2] + (off ? off[2] : 0))),
  ];
}

function updatePalette(): void {
  const ps = provinceStyles.find((p) => p.id === provSel.value) ?? provinceStyles[0];
  const off = ps?.paletteOffsets;
  const rock = materialColorWithOffset('rock', off, [0.3, 0.28, 0.25]);
  const sand = materialColorWithOffset('sand', off, [0.58, 0.44, 0.24]);
  const stone: readonly [number, number, number] = [
    Math.min(0.95, rock[0] * 1.15),
    Math.min(0.95, rock[1] * 1.15),
    Math.min(0.95, rock[2] * 1.15),
  ];
  const metal: readonly [number, number, number] = [
    Math.min(0.95, 0.16 + rock[0] * 0.3),
    Math.min(0.95, 0.18 + rock[1] * 0.3),
    Math.min(0.95, 0.22 + rock[2] * 0.3),
  ];
  const accent: readonly [number, number, number] = [sand[0], sand[1], sand[2]];
  const cond = (condSel.value as RingCondition) || 'pristine';
  pass.setPalette(stone, metal, accent, CONDITION_WEAR[cond] ?? 0.2);
}

const packedScratch = new Float32Array(2048 * MODEL_INSTANCE_STRIDE);

function chooseAutoLod(model: GeneratedModel, distM: number): 0 | 1 | 2 {
  if (distM < model.lods[0].maxDistanceM) return 0;
  if (distM < model.lods[1].maxDistanceM) return 1;
  return 2;
}

function rebuildInstances(): void {
  const camS = -Math.cos(pitch) * Math.cos(yaw) * radius;
  const camU = -Math.cos(pitch) * Math.sin(yaw) * radius;
  const focusH =
    mode === 'bench2000' ? 4.0 : (testModels.find((m) => m.id === selectedModelId)?.centerH ?? 3.5);
  const camH = Math.max(1.2, focusH - Math.sin(pitch) * radius);

  if (mode === 'inspect') {
    const idx = Math.max(
      0,
      testModels.findIndex((m) => m.id === selectedModelId),
    );
    const model = testModels[idx] as GeneratedModel;
    const lod: 0 | 1 | 2 = forcedLod === 'auto' ? chooseAutoLod(model, radius) : forcedLod;
    packedScratch[0] = -camS;
    packedScratch[1] = -camU;
    packedScratch[2] = -camH;
    packedScratch[3] = 0;
    packedScratch[4] = 1;
    packedScratch[5] = idx;
    packedScratch[6] = 0.37;
    packedScratch[7] = 1;
    pass.setInstances(
      packedScratch,
      1,
      [{ modelIdx: idx, lod, first: 0, count: 1 }],
      `LOD ${lod}${forcedLod === 'auto' ? ' (auto)' : ' (forced)'}`,
    );
    return;
  }

  // Bench scene: 2,000 instances across all 3 models (667 + 667 + 666 = 2,000) grouped by (model, lod).
  const total = 2000;
  const cols = 45;
  const spacing = 10.5;
  const half = (cols - 1) * 0.5 * spacing;
  const groups = new Map<string, number[]>();
  for (let i = 0; i < total; i++) {
    const gx = i % cols;
    const gy = Math.floor(i / cols);
    const wx = gx * spacing - half;
    const wy = gy * spacing - half;
    const modelIdx = i % 3;
    const model = testModels[modelIdx] as GeneratedModel;
    const dx = wx - camS;
    const dy = wy - camU;
    const dz = -camH;
    const dist = Math.hypot(dx, dy, dz);
    const lod: 0 | 1 | 2 = forcedLod === 'auto' ? chooseAutoLod(model, dist) : forcedLod;
    const key = `${modelIdx}:${lod}`;
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(i);
  }

  let cursor = 0;
  const buckets: Array<{ modelIdx: number; lod: 0 | 1 | 2; first: number; count: number }> = [];
  for (let m = 0; m < 3; m++) {
    for (const lod of [0, 1, 2] as const) {
      const list = groups.get(`${m}:${lod}`);
      if (!list || list.length === 0) continue;
      const first = cursor;
      for (const i of list) {
        const gx = i % cols;
        const gy = Math.floor(i / cols);
        const wx = gx * spacing - half;
        const wy = gy * spacing - half;
        const o = cursor * MODEL_INSTANCE_STRIDE;
        packedScratch[o + 0] = wx - camS;
        packedScratch[o + 1] = wy - camU;
        packedScratch[o + 2] = -camH;
        packedScratch[o + 3] = ((i * 2654435761) >>> 0) * ((Math.PI * 2) / 4294967296);
        packedScratch[o + 4] = 0.85 + ((i * 73) % 30) / 100;
        packedScratch[o + 5] = m;
        packedScratch[o + 6] = ((i * 193) % 997) / 997;
        packedScratch[o + 7] = 1;
        cursor += 1;
      }
      buckets.push({ modelIdx: m, lod, first, count: list.length });
    }
  }
  pass.setInstances(
    packedScratch,
    cursor,
    buckets,
    forcedLod === 'auto' ? 'auto (0/1/2)' : `LOD ${forcedLod} (forced)`,
  );
}

function updateView(): void {
  const focusH =
    mode === 'bench2000' ? 4.0 : (testModels.find((m) => m.id === selectedModelId)?.centerH ?? 3.5);
  const camS = -Math.cos(pitch) * Math.cos(yaw) * radius;
  const camU = -Math.cos(pitch) * Math.sin(yaw) * radius;
  const camH = Math.max(1.2, focusH - Math.sin(pitch) * radius);
  view.set(
    {
      ts0: 0,
      s: camS,
      u: camU,
      h: camH,
      yaw,
      pitch,
      fovRad: 1.05,
      timeS: dayFrac * 3600,
    },
    true,
  );
  rebuildInstances();
}

let dragging = false;
let lastX = 0;
let lastY = 0;
canvas.addEventListener('pointerdown', (e) => {
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
  orbitToggle.checked = false;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  yaw += (e.clientX - lastX) * 0.0065;
  pitch = Math.max(-1.42, Math.min(0.35, pitch - (e.clientY - lastY) * 0.0055));
  lastX = e.clientX;
  lastY = e.clientY;
});
canvas.addEventListener('pointerup', () => {
  dragging = false;
});
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    radius = Math.max(4, Math.min(420, radius * (1 + e.deltaY * 0.001)));
  },
  { passive: false },
);

const resetView = () => {
  yaw = 0.65;
  pitch = mode === 'bench2000' ? -0.34 : -0.28;
  radius = mode === 'bench2000' ? 145 : 14;
};
resetBtn.addEventListener('click', resetView);
addEventListener('keydown', (e) => {
  if (e.code === 'KeyR' && !e.ctrlKey && !e.metaKey && !e.altKey) resetView();
});

modeSel.addEventListener('change', () => {
  mode = modeSel.value === 'bench2000' ? 'bench2000' : 'inspect';
  resetView();
});
modelSel.addEventListener('change', () => {
  selectedModelId = modelSel.value;
});
lodSel.addEventListener('change', () => {
  const v = lodSel.value;
  forcedLod = v === '0' ? 0 : v === '1' ? 1 : v === '2' ? 2 : 'auto';
});
condSel.addEventListener('change', updatePalette);
provSel.addEventListener('change', updatePalette);
todInput.addEventListener('input', () => {
  dayFrac = Number(todInput.value);
});

const renderer = new Renderer({
  canvas,
  flags: new Set(['models']),
  quality: (params.get('tier') as Quality) || 'low',
  readable: params.get('bench') === '1',
  passes: [{ id: 'models', module: { default: () => pass } }],
  view,
  input: null,
  onFatal(reason) {
    fatalMsg = reason;
  },
  onDevice(gpu) {
    adapterName = `${gpu.info.vendor || 'gpu'} · ${gpu.info.architecture || gpu.info.description || 'webgpu'}`;
    gpu.device.addEventListener('uncapturederror', () => {
      uncapturedErrors += 1;
    });
  },
});

renderer.uniforms.lightFill = (_ring, _v, sunDir, sunColor, light, time) => {
  const sc = starClasses.find((s) => s.id === (starSel.value as StarClass)) ?? starClasses[0];
  const elev = Math.sin(dayFrac * Math.PI);
  const az = (dayFrac - 0.5) * Math.PI * 1.4;
  const lx = Math.cos(az) * Math.max(0.2, Math.cos(elev * 0.9));
  const ly = Math.sin(az) * Math.max(0.2, Math.cos(elev * 0.9));
  const lz = Math.max(-0.2, Math.sin(elev * 1.35));
  const inv = 1 / Math.hypot(lx, ly, lz);
  sunDir[0] = lx * inv;
  sunDir[1] = ly * inv;
  sunDir[2] = lz * inv;
  const vis = Math.max(0, Math.min(1, (lz + 0.08) * 3.5));
  sunDir[3] = vis;
  const rgb = sc ? sc.colorRGB : [1, 0.96, 0.9];
  sunColor[0] = rgb[0] * 1.65;
  sunColor[1] = rgb[1] * 1.65;
  sunColor[2] = rgb[2] * 1.65;
  sunColor[3] = 0.005;
  light.fill(0);
  time[0] = dayFrac * 3600;
  time[1] = dayFrac;
  time[3] = vis;
};

updatePalette();
await renderer.start();
renderer.setRing(activeRing);
ready = true;

const resize = (w?: number, h?: number) => {
  const dpr = w !== undefined ? 1 : Math.min(devicePixelRatio || 1, 2);
  const pw = w ?? Math.max(1, Math.floor(innerWidth * dpr));
  const ph = h ?? Math.max(1, Math.floor(innerHeight * dpr));
  renderer.resize(pw, ph, dpr);
};
addEventListener('resize', () => resize());
resize();

const readHist = (name: string) => {
  const h = obs.hist(name);
  return {
    count: h.count,
    p50: h.percentile(0.5),
    p95: h.percentile(0.95),
    p99: h.percentile(0.99),
    max: h.max,
  };
};

interface ModelsWbOpts {
  mode?: WorkbenchMode;
  model?: string;
  lod?: ForcedLod;
  star?: StarClass;
  condition?: RingCondition;
  province?: string;
  dayFrac?: number;
  quality?: Quality;
  width?: number;
  height?: number;
  yaw?: number;
  pitch?: number;
  radius?: number;
  autoOrbit?: boolean;
}

(globalThis as { __modelsWorkbench?: unknown }).__modelsWorkbench = {
  setState(opts: ModelsWbOpts) {
    if (opts.mode !== undefined) {
      mode = opts.mode;
      modeSel.value = mode;
    }
    if (opts.model !== undefined) {
      selectedModelId = opts.model;
      modelSel.value = selectedModelId;
    }
    if (opts.lod !== undefined) {
      forcedLod = opts.lod;
      lodSel.value = String(opts.lod);
    }
    if (opts.star !== undefined) starSel.value = opts.star;
    if (opts.condition !== undefined) condSel.value = opts.condition;
    if (opts.province !== undefined) provSel.value = opts.province;
    if (opts.dayFrac !== undefined) {
      dayFrac = opts.dayFrac;
      todInput.value = String(dayFrac);
    }
    if (opts.autoOrbit !== undefined) orbitToggle.checked = opts.autoOrbit;
    if (opts.quality !== undefined) renderer.setQuality(opts.quality);
    if (opts.width !== undefined && opts.height !== undefined) resize(opts.width, opts.height);
    if (opts.yaw !== undefined) yaw = opts.yaw;
    if (opts.pitch !== undefined) pitch = opts.pitch;
    if (opts.radius !== undefined) radius = opts.radius;
    updatePalette();
    updateView();
  },
  clearHists() {
    obs.hist('gpu.models').reset();
    obs.hist('render.frame').reset();
    obs.hist('render.encode').reset();
  },
  stepFrames(n: number) {
    for (let i = 0; i < n; i++) {
      updateView();
      renderer.frame();
    }
  },
  stats() {
    return {
      ready,
      fatal: fatalMsg,
      adapter: adapterName,
      uncapturedErrors,
      drawnInstances: pass.drawnInstances,
      drawnTriangles: pass.drawnTriangles,
      lod: pass.activeLodLabel,
      budgetMs: MODELS_GPU_BUDGET_MS,
      gpuModels: readHist('gpu.models'),
      renderFrame: readHist('render.frame'),
      renderEncode: readHist('render.encode'),
    };
  },
};

function tick(): void {
  if (orbitToggle.checked && !dragging) {
    yaw += mode === 'bench2000' ? 0.002 : 0.006;
  }
  updateView();
  renderer.frame();
  if (statsEl.style.display !== 'none') {
    const g = obs.hist('gpu.models');
    const f = obs.hist('render.frame');
    statsEl.textContent = [
      `adapter: ${adapterName}`,
      `mode: ${mode} | instances: ${pass.drawnInstances} | tris: ${pass.drawnTriangles.toLocaleString()}`,
      `lod: ${pass.activeLodLabel} | star: ${starSel.value} | cond: ${condSel.value}`,
      `gpu.models p50/p95: ${g.percentile(0.5).toFixed(3)} / ${g.percentile(0.95).toFixed(3)} ms (budget ${MODELS_GPU_BUDGET_MS} ms)`,
      `render.frame p50: ${f.percentile(0.5).toFixed(3)} ms | errors: ${uncapturedErrors}`,
    ].join('\n');
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
