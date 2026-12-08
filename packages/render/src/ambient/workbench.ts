// Standalone WebGPU workbench for `#158 render-ambient`: renders a concave valley bowl forest
// floor with flared tree trunks, fallen logs, boulders, and canopy shading cards into reversed-Z
// depth, octahedral `normalRoughness`, and screen-space `motion` vectors; runs the real GPU
// `HorizonOcclusionBaker` and `AmbientPass` (order 160); and shades indirect ambient light via
// `ambientAt` + `applyAmbientOcclusion` without altering direct star irradiance.
import { emptyViewState, FRAME_UNIFORMS_BYTES, type Quality } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import { createGpu } from '../device/device.ts';
import { mat4, viewProjection } from '../frame/camera.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  AMBIENT_AT_WGSL,
  AMBIENT_HERO_GPU_BUDGET_MS,
  AMBIENT_TARGET_FORMAT,
  AmbientPass,
  HorizonOcclusionBaker,
  renderTargetExtent,
} from './pass.ts';

type ViewMode = 'lit' | 'no-ao' | 'split' | 'combined' | 'gtao' | 'horizon' | 'direct-diff';
type CameraPreset = 'floor' | 'trunk-halo' | 'valley';

const MODES: readonly ViewMode[] = [
  'lit',
  'no-ao',
  'split',
  'combined',
  'gtao',
  'horizon',
  'direct-diff',
];
const MODE_INDEX: Readonly<Record<ViewMode, number>> = {
  lit: 0,
  'no-ao': 1,
  split: 2,
  combined: 3,
  gtao: 4,
  horizon: 5,
  'direct-diff': 6,
};

interface CameraPose {
  x: number;
  y: number;
  zAboveGround: number;
  yaw: number;
  pitch: number;
  fovY: number;
}

const PRESETS: Readonly<Record<CameraPreset, CameraPose>> = {
  floor: { x: -12.6, y: -2.4, zAboveGround: 2.15, yaw: 0.16, pitch: -0.22, fovY: 0.96 },
  'trunk-halo': { x: -7.6, y: 0.0, zAboveGround: 1.95, yaw: 0.0, pitch: -0.1, fovY: 0.88 },
  valley: { x: -38.0, y: -22.0, zAboveGround: 22.0, yaw: 0.52, pitch: -0.34, fovY: 1.0 },
};

const FIELD_N = 129;
const FIELD_TEXEL_M = 1.25;
const FIELD_SPAN_M = (FIELD_N - 1) * FIELD_TEXEL_M;
const FIELD_HALF_M = FIELD_SPAN_M * 0.5;

function terrainHeight(x: number, y: number): number {
  const r = Math.hypot(x, y);
  // Concave bowl rising into sheltering ridges around a sunlit central clearing.
  const bowlT = Math.max(0, (r - 13) / 56);
  const bowl = 25 * bowlT * bowlT * (1.25 + 0.25 * Math.cos(Math.atan2(y, x) * 3 - 0.6));
  const undul =
    0.42 * Math.sin(x * 0.14 + 0.4) * Math.cos(y * 0.13 - 0.3) +
    0.18 * Math.sin((x + y) * 0.31) +
    0.11 * Math.cos((x - y * 1.3) * 0.48);
  // Keep a smooth gentle apron immediately behind the solitary halo-check trunk along +x.
  const clearDist = Math.hypot((x - 14) * 0.55, y);
  const clearBlend = Math.min(1, Math.max(0, (clearDist - 5) / 8));
  const riseBehind = x > 10 ? 0.09 * Math.max(0, x - 10) : 0;
  return bowl + undul * (0.25 + 0.75 * clearBlend) + riseBehind;
}

function terrainNormal(x: number, y: number): [number, number, number] {
  const e = 0.25;
  const hx = (terrainHeight(x + e, y) - terrainHeight(x - e, y)) / (2 * e);
  const hy = (terrainHeight(x, y + e) - terrainHeight(x, y - e)) / (2 * e);
  const inv = 1 / Math.hypot(hx, hy, 1);
  return [-hx * inv, -hy * inv, inv];
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface MeshBuilder {
  verts: number[]; // pos3, norm3, col3, isTerrain1 (10 floats)
  indices: number[];
  pushVertex(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    isTerrain: number,
  ): number;
  tri(a: number, b: number, c: number): void;
}

function createMeshBuilder(): MeshBuilder {
  const verts: number[] = [];
  const indices: number[] = [];
  return {
    verts,
    indices,
    pushVertex(px, py, pz, nx, ny, nz, r, g, b, isTerrain) {
      const idx = verts.length / 10;
      const len = Math.hypot(nx, ny, nz) || 1;
      verts.push(px, py, pz, nx / len, ny / len, nz / len, r, g, b, isTerrain);
      return idx;
    },
    tri(a, b, c) {
      indices.push(a, b, c);
    },
  };
}

function addTerrainMesh(mb: MeshBuilder, heights: Float32Array): void {
  const base = mb.verts.length / 10;
  for (let iy = 0; iy < FIELD_N; iy++) {
    const y = -FIELD_HALF_M + iy * FIELD_TEXEL_M;
    for (let ix = 0; ix < FIELD_N; ix++) {
      const x = -FIELD_HALF_M + ix * FIELD_TEXEL_M;
      const z = terrainHeight(x, y);
      heights[iy * FIELD_N + ix] = z;
      const [nx, ny, nz] = terrainNormal(x, y);
      const slope = 1 - nz;
      const moss = 0.5 + 0.5 * Math.sin(x * 0.27) * Math.cos(y * 0.23);
      const meadowR = 0.22 + 0.14 * moss + 0.22 * slope;
      const meadowG = 0.34 + 0.11 * (1 - moss) + 0.08 * slope;
      const meadowB = 0.16 + 0.05 * moss + 0.14 * slope;
      mb.pushVertex(x, y, z, nx, ny, nz, meadowR, meadowG, meadowB, 1);
    }
  }
  for (let iy = 0; iy < FIELD_N - 1; iy++) {
    for (let ix = 0; ix < FIELD_N - 1; ix++) {
      const i00 = base + iy * FIELD_N + ix;
      const i10 = i00 + 1;
      const i01 = i00 + FIELD_N;
      const i11 = i01 + 1;
      mb.tri(i00, i10, i11);
      mb.tri(i00, i11, i01);
    }
  }
}

function addFlaredTrunk(
  mb: MeshBuilder,
  cx: number,
  cy: number,
  radiusBase: number,
  height: number,
  leanX: number,
  leanY: number,
  phase: number,
  tint: number,
): void {
  const groundZ = terrainHeight(cx, cy) - 0.28;
  const rings = 9;
  const segs = 16;
  const base = mb.verts.length / 10;
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const z = groundZ + t * height;
    const flare = Math.exp(-t * 8.5) * 0.62;
    const taper = 1 - 0.52 * t;
    const ox = cx + leanX * t * t;
    const oy = cy + leanY * t * t;
    for (let s = 0; s <= segs; s++) {
      const ang = (s / segs) * Math.PI * 2;
      const flute = 1 + flare * (0.55 + 0.45 * Math.cos(ang * 5 + phase));
      const bark = 1 + 0.04 * Math.sin(ang * 9 + t * 18 + phase);
      const rad = radiusBase * taper * flute * bark;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const mossK = Math.max(0, 1 - t * 4.5);
      const cr = 0.24 * tint * (1 - mossK) + 0.16 * mossK;
      const cg = 0.17 * tint * (1 - mossK) + 0.26 * mossK;
      const cb = 0.12 * tint * (1 - mossK) + 0.11 * mossK;
      mb.pushVertex(ox + ca * rad, oy + sa * rad, z, ca, sa, flare * 0.55, cr, cg, cb, 0);
    }
  }
  const stride = segs + 1;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = base + r * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      mb.tri(a, b, d);
      mb.tri(a, d, c);
    }
  }
}

function addEllipsoid(
  mb: MeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  rx: number,
  ry: number,
  rz: number,
  rCol: number,
  gCol: number,
  bCol: number,
  latSegs: number,
  lonSegs: number,
  lumpy: number,
  phase: number,
): void {
  const base = mb.verts.length / 10;
  for (let la = 0; la <= latSegs; la++) {
    const v = la / latSegs;
    const theta = v * Math.PI;
    const st = Math.sin(theta);
    const ct = Math.cos(theta);
    for (let lo = 0; lo <= lonSegs; lo++) {
      const u = lo / lonSegs;
      const phi = u * Math.PI * 2;
      const dx = st * Math.cos(phi);
      const dy = st * Math.sin(phi);
      const dz = ct;
      const bump =
        1 +
        lumpy *
          (0.6 * Math.sin(dx * 3.8 + phase) * Math.cos(dy * 3.5 - phase) +
            0.4 * Math.sin(dz * 4.4 + phi * 2));
      const shade = 0.86 + 0.14 * (dz * 0.5 + 0.5);
      mb.pushVertex(
        cx + dx * rx * bump,
        cy + dy * ry * bump,
        cz + dz * rz * bump,
        dx / rx,
        dy / ry,
        dz / rz,
        rCol * shade,
        gCol * shade,
        bCol * shade,
        0,
      );
    }
  }
  const stride = lonSegs + 1;
  for (let la = 0; la < latSegs; la++) {
    for (let lo = 0; lo < lonSegs; lo++) {
      const a = base + la * stride + lo;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      mb.tri(a, c, d);
      mb.tri(a, d, b);
    }
  }
}

function addFallenLog(
  mb: MeshBuilder,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const px = -dy / len;
  const py = dx / len;
  const slices = 12;
  const segs = 12;
  const base = mb.verts.length / 10;
  for (let i = 0; i <= slices; i++) {
    const t = i / slices;
    const cx = x0 + dx * t;
    const cy = y0 + dy * t;
    const cz = terrainHeight(cx, cy) + radius * 0.62;
    const rad = radius * (1 - 0.25 * t);
    for (let s = 0; s <= segs; s++) {
      const ang = (s / segs) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const nx = px * ca;
      const ny = py * ca;
      const nz = sa;
      const moss = Math.max(0, nz);
      mb.pushVertex(
        cx + nx * rad,
        cy + ny * rad,
        cz + nz * rad,
        nx,
        ny,
        nz,
        0.24 * (1 - moss * 0.55) + 0.14 * moss,
        0.17 * (1 - moss * 0.45) + 0.29 * moss,
        0.12 * (1 - moss * 0.4) + 0.1 * moss,
        0,
      );
    }
  }
  const stride = segs + 1;
  for (let i = 0; i < slices; i++) {
    for (let s = 0; s < segs; s++) {
      const a = base + i * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      mb.tri(a, b, d);
      mb.tri(a, d, c);
    }
  }
  // Solid heartwood end caps so cut fallen logs are closed volumes.
  const tx = dx / len;
  const ty = dy / len;
  const addCap = (endX: number, endY: number, rad: number, sign: number) => {
    const cz = terrainHeight(endX, endY) + rad * 0.62;
    const center = mb.pushVertex(endX, endY, cz, tx * sign, ty * sign, 0, 0.38, 0.28, 0.18, 0);
    const ringStart = mb.verts.length / 10;
    for (let s = 0; s <= segs; s++) {
      const ang = (s / segs) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      mb.pushVertex(
        endX + px * ca * rad,
        endY + py * ca * rad,
        cz + sa * rad,
        tx * sign,
        ty * sign,
        0,
        0.31,
        0.22,
        0.14,
        0,
      );
    }
    for (let s = 0; s < segs; s++) {
      if (sign < 0) mb.tri(center, ringStart + s + 1, ringStart + s);
      else mb.tri(center, ringStart + s, ringStart + s + 1);
    }
  };
  addCap(x0, y0, radius, -1);
  addCap(x1, y1, radius * 0.75, 1);
}

function buildForestScene(): {
  vertices: Float32Array;
  indices: Uint32Array;
  heights: Float32Array;
} {
  const mb = createMeshBuilder();
  const heights = new Float32Array(FIELD_N * FIELD_N);
  addTerrainMesh(mb, heights);

  // Solitary hero trunk at (0, 0) silhouetted against the wide open slope along +x for halo inspection.
  addFlaredTrunk(mb, 0.0, 0.0, 0.62, 11.5, 0.12, -0.06, 0.4, 1.05);
  addEllipsoid(
    mb,
    0.1,
    -0.05,
    terrainHeight(0, 0) + 10.6,
    3.6,
    3.3,
    2.2,
    0.42,
    0.19,
    0.15,
    8,
    12,
    0.16,
    0.5,
  );

  const heroTrunks: readonly [number, number, number, number][] = [
    [-4.8, -3.5, 0.54, 10.5],
    [-4.2, 3.9, 0.58, 11.2],
    [-1.4, -5.6, 0.64, 12.0],
    [2.8, 5.2, 0.56, 10.8],
    [4.4, -5.8, 0.68, 12.6],
    [-8.6, 4.9, 0.5, 9.8],
    [-8.9, -6.2, 0.6, 11.4],
    [8.6, -7.4, 0.66, 12.2],
    [9.4, 7.6, 0.62, 11.6],
    [14.2, -9.8, 0.72, 13.0],
    [15.6, 10.2, 0.7, 12.8],
  ];
  const rng = makeRng(1582026);
  const trunks: [number, number, number, number][] = heroTrunks.map((t) => [...t]);
  for (let i = 0; i < 24; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = 12 + rng() * 34;
    const x = Math.cos(ang) * dist;
    const y = Math.sin(ang) * dist;
    // Keep both camera sightlines and the open background behind (0, 0) clear.
    if (x > 0 && x < 34 && Math.abs(y) < 5.6) continue;
    if (x < 0 && x > -15 && Math.abs(y + 1.2) < 3.4) continue;
    trunks.push([x, y, 0.46 + rng() * 0.34, 9.5 + rng() * 5.0]);
  }
  for (let i = 0; i < trunks.length; i++) {
    const [tx, ty, rad, h] = trunks[i] as [number, number, number, number];
    const phase = i * 1.37;
    const leanX = (rng() - 0.5) * 0.55;
    const leanY = (rng() - 0.5) * 0.55;
    addFlaredTrunk(mb, tx, ty, rad, h, leanX, leanY, phase, 0.85 + rng() * 0.35);
    const cz = terrainHeight(tx, ty) + h - 0.9;
    const cr = 2.8 + rad * 4.1;
    const warm = i % 3 === 0;
    addEllipsoid(
      mb,
      tx + leanX,
      ty + leanY,
      cz,
      cr,
      cr * (0.85 + rng() * 0.25),
      cr * 0.58,
      warm ? 0.45 : 0.17,
      warm ? 0.18 : 0.34,
      warm ? 0.14 : 0.15,
      7,
      10,
      0.18,
      phase,
    );
  }

  // Fallen logs anchoring tight horizontal contact creases across the clearing floor.
  addFallenLog(mb, -7.8, -4.1, -3.1, -1.7, 0.4);
  addFallenLog(mb, -2.6, 2.7, 2.4, 4.3, 0.36);
  addFallenLog(mb, 2.5, -5.2, 6.8, -3.3, 0.44);

  // Nested foreground + valley boulders showing soft curved contact occlusion.
  const fixedRocks: readonly [number, number, number, number, number][] = [
    [-5.8, -0.9, 0.72, 0.58, 0.46],
    [-4.6, -1.45, 0.46, 0.4, 0.34],
    [-6.1, 2.1, 0.92, 0.72, 0.64],
    [-3.1, -3.1, 0.86, 0.68, 0.54],
    [-1.3, 1.95, 0.58, 0.48, 0.42],
    [1.8, -2.5, 1.05, 0.82, 0.68],
    [3.1, -1.9, 0.62, 0.52, 0.46],
    [4.8, 3.6, 1.15, 0.88, 0.72],
  ];
  for (let i = 0; i < fixedRocks.length; i++) {
    const [bx, by, rx, ry, rz] = fixedRocks[i] as [number, number, number, number, number];
    const bz = terrainHeight(bx, by) + rz * 0.42;
    const tone = 0.38 + (i % 3) * 0.05;
    addEllipsoid(mb, bx, by, bz, rx, ry, rz, tone, tone * 1.02, tone * 0.99, 8, 12, 0.14, i * 2.1);
  }
  for (let i = 0; i < 28; i++) {
    const ang = rng() * Math.PI * 2;
    const dist = 7 + rng() * 32;
    const bx = Math.cos(ang) * dist;
    const by = Math.sin(ang) * dist;
    if (bx > 1.5 && bx < 28 && Math.abs(by) < 3.6) continue;
    if (bx < 0 && bx > -14 && Math.abs(by) < 2.2) continue;
    const s = 0.45 + rng() * 0.95;
    addEllipsoid(
      mb,
      bx,
      by,
      terrainHeight(bx, by) + s * 0.34,
      s,
      s * (0.7 + rng() * 0.4),
      s * (0.55 + rng() * 0.3),
      0.35 + rng() * 0.12,
      0.36 + rng() * 0.12,
      0.35 + rng() * 0.11,
      6,
      10,
      0.16,
      i * 1.7,
    );
  }

  return {
    vertices: new Float32Array(mb.verts),
    indices: new Uint32Array(mb.indices),
    heights,
  };
}

const PREPASS_WGSL = composeWgsl(
  OCTAHEDRAL_WGSL,
  /* wgsl */ `
struct SceneUniforms {
  viewProj: mat4x4<f32>,
  prevViewProj: mat4x4<f32>,
  camPos: vec4<f32>,
  prevCamPos: vec4<f32>,
  sunDirAndMode: vec4<f32>,
  fieldParams: vec4<f32>,
  flagsAndHalf: vec4<f32>,
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) albedo: vec3<f32>,
  @location(3) isTerrain: f32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNorm: vec3<f32>,
  @location(2) albedo: vec3<f32>,
  @location(3) isTerrain: f32,
  @location(4) currClip: vec4<f32>,
  @location(5) prevClip: vec4<f32>,
};

struct FsOut {
  @location(0) normalRough: vec4<f32>,
  @location(1) albedoMat: vec4<f32>,
  @location(2) motion: vec2<f32>,
};

@vertex
fn vsPrepass(v: VsIn) -> VsOut {
  let rel = v.pos - scene.camPos.xyz;
  let prevRel = v.pos - scene.prevCamPos.xyz;
  let curr = scene.viewProj * vec4<f32>(rel, 1.0);
  let prev = scene.prevViewProj * vec4<f32>(prevRel, 1.0);
  var out: VsOut;
  out.clipPos = curr;
  out.worldPos = v.pos;
  out.worldNorm = v.norm;
  out.albedo = v.albedo;
  out.isTerrain = v.isTerrain;
  out.currClip = curr;
  out.prevClip = prev;
  return out;
}

@fragment
fn fsPrepass(in: VsOut) -> FsOut {
  let n = normalize(in.worldNorm);
  let encN = octEncode(n);
  let currNdc = in.currClip.xy / max(1e-5, in.currClip.w);
  let prevNdc = in.prevClip.xy / max(1e-5, in.prevClip.w);
  let currUv = vec2<f32>(currNdc.x * 0.5 + 0.5, 0.5 - currNdc.y * 0.5);
  let prevUv = vec2<f32>(prevNdc.x * 0.5 + 0.5, 0.5 - prevNdc.y * 0.5);
  var out: FsOut;
  out.normalRough = vec4<f32>(encN, 0.85, 1.0);
  out.albedoMat = vec4<f32>(clamp(in.albedo, vec3<f32>(0.0), vec3<f32>(1.0)), in.isTerrain);
  out.motion = currUv - prevUv;
  return out;
}
`,
);

const SHADE_WGSL = composeWgsl(
  DEPTH_RECONSTRUCT_WGSL,
  OCTAHEDRAL_WGSL,
  AMBIENT_AT_WGSL,
  /* wgsl */ `
struct SceneUniforms {
  viewProj: mat4x4<f32>,
  prevViewProj: mat4x4<f32>,
  camPos: vec4<f32>,
  prevCamPos: vec4<f32>,
  sunDirAndMode: vec4<f32>,
  fieldParams: vec4<f32>, // x: halfM, y: invSpanM, z: fieldN, w: gtaoStrength
  invViewBasisR: vec4<f32>,
  invViewBasisU: vec4<f32>,
  invViewBasisF: vec4<f32>,
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var normalRoughTex: texture_2d<f32>;
@group(0) @binding(3) var albedoMatTex: texture_2d<f32>;
@group(0) @binding(4) var horizonTex: texture_2d<f32>;
@group(0) @binding(5) var packedAoTex: texture_2d<u32>;
@group(0) @binding(6) var<uniform> screenDims: vec4<f32>; // xy: outSize, zw: internalSize

@vertex
fn vsShade(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  return vec4<f32>(f32((vid << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(vid & 2u) * 2.0, 0.0, 1.0);
}

fn sampleHorizonBilinear(worldXY: vec2<f32>) -> f32 {
  let uv = (worldXY + vec2<f32>(scene.fieldParams.x)) * scene.fieldParams.y;
  let n = i32(scene.fieldParams.z);
  let maxI = vec2<i32>(n - 1);
  let fc = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0)) * f32(n - 1);
  let base = vec2<i32>(floor(fc));
  let f = fc - vec2<f32>(base);
  let a = textureLoad(horizonTex, clamp(base, vec2<i32>(0), maxI), 0).r;
  let b = textureLoad(horizonTex, clamp(base + vec2<i32>(1, 0), vec2<i32>(0), maxI), 0).r;
  let c = textureLoad(horizonTex, clamp(base + vec2<i32>(0, 1), vec2<i32>(0), maxI), 0).r;
  let d = textureLoad(horizonTex, clamp(base + vec2<i32>(1, 1), vec2<i32>(0), maxI), 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

fn toneMap(c: vec3<f32>) -> vec3<f32> {
  let x = max(c, vec3<f32>(0.0));
  let mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return pow(clamp(mapped, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0 / 2.2));
}

@fragment
fn fsShade(@builtin(position) fragPos: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = fragPos.xy / screenDims.xy;
  let intDims = vec2<i32>(screenDims.zw);
  let intCoord = clamp(vec2<i32>(uv * screenDims.zw), vec2<i32>(0), intDims - vec2<i32>(1));
  let mode = i32(round(scene.sunDirAndMode.w));
  let d = textureLoad(depthTex, intCoord, 0);

  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let ray = normalize(
    scene.invViewBasisR.xyz * (ndc.x * scene.invViewBasisR.w) +
    scene.invViewBasisU.xyz * (ndc.y * scene.invViewBasisU.w) +
    scene.invViewBasisF.xyz,
  );
  let sunDir = normalize(scene.sunDirAndMode.xyz);

  if (d <= 0.0) {
    if (mode == 6) {
      return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }
    if (mode == 3 || mode == 4 || mode == 5) {
      return vec4<f32>(1.0, 1.0, 1.0, 1.0);
    }
    let h = clamp(ray.z, 0.0, 1.0);
    var sky = mix(vec3<f32>(0.68, 0.79, 0.90), vec3<f32>(0.18, 0.36, 0.64), pow(h, 0.55));
    // Subtle ring arch ribbon sweeping upward along +s.
    let archBand = exp(-pow(abs(ray.y - 0.12 * ray.z) / 0.055, 2.0)) * smoothstep(0.05, 0.3, ray.z);
    sky = sky + vec3<f32>(0.42, 0.37, 0.31) * archBand;
    let sunGlow = pow(max(0.0, dot(ray, sunDir)), 48.0);
    sky = sky + vec3<f32>(1.4, 1.15, 0.85) * sunGlow;
    return vec4<f32>(toneMap(sky), 1.0);
  }

  let linZ = linearDepthFromReversedZ(d);
  let camRel =
    scene.invViewBasisR.xyz * (ndc.x * scene.invViewBasisR.w * linZ) +
    scene.invViewBasisU.xyz * (ndc.y * scene.invViewBasisU.w * linZ) +
    scene.invViewBasisF.xyz * linZ;
  let worldPos = scene.camPos.xyz + camRel;

  let nr = textureLoad(normalRoughTex, intCoord, 0);
  let N = octDecode(nr.rg);
  let am = textureLoad(albedoMatTex, intCoord, 0);
  let albedo = am.rgb;
  let bakedHorizon = sampleHorizonBilinear(worldPos.xy);
  let gtaoStrength = scene.fieldParams.w;
  let screenAo = select(1.0, upsampleAmbientPacked(uv, linZ, packedAoTex), gtaoStrength > 0.0);
  let combinedAo = ambientAtExplicit(uv, bakedHorizon, linZ, gtaoStrength, packedAoTex);

  if (mode == 3) {
    let g = pow(combinedAo, 1.0 / 2.2);
    return vec4<f32>(g, g, g, 1.0);
  }
  if (mode == 4) {
    let g = pow(screenAo, 1.0 / 2.2);
    return vec4<f32>(g, g, g, 1.0);
  }
  if (mode == 5) {
    let g = pow(bakedHorizon, 1.0 / 2.2);
    return vec4<f32>(g, g, g, 1.0);
  }

  let ndl = max(0.0, dot(N, sunDir));
  // Soft procedural dappled canopy shade modulating direct sun only (never ambient/AO) so the
  // workbench displays both crisp sunlit patches (direct invariant) and rich AO-grounded shade.
  let dapple = smoothstep(0.1, 0.65, sin(worldPos.x * 0.42 + 0.5) * cos(worldPos.y * 0.38 - 0.3) + 0.35);
  let directLight = albedo * vec3<f32>(1.55, 1.32, 1.02) * ndl * mix(0.28, 1.0, dapple);
  let hemi = 0.5 + 0.5 * N.z;
  let skyFill = mix(vec3<f32>(0.22, 0.27, 0.20), vec3<f32>(0.54, 0.72, 0.96), hemi);
  let ambientLight = albedo * skyFill;

  if (mode == 6) {
    let diff = abs(applyAmbientOcclusion(directLight, vec3<f32>(0.0), combinedAo) - directLight) * 100.0;
    return vec4<f32>(diff, 1.0);
  }

  var useAo = combinedAo;
  if (mode == 1) {
    useAo = 1.0;
  } else if (mode == 2) {
    if (abs(fragPos.x - screenDims.x * 0.5) < 1.2) {
      return vec4<f32>(1.0, 1.0, 1.0, 1.0);
    }
    useAo = select(combinedAo, 1.0, uv.x < 0.5);
  }

  var color = applyAmbientOcclusion(directLight, ambientLight, useAo);
  let fog = 1.0 - exp(-linZ * 0.0022);
  let fogCol = vec3<f32>(0.56, 0.68, 0.80);
  color = mix(color, fogCol, fog);
  return vec4<f32>(toneMap(color), 1.0);
}
`,
);

interface TimingSummary {
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

function summarize(samples: readonly number[]): TimingSummary {
  if (samples.length === 0) return { n: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const sorted = samples.slice().sort((a, b) => a - b);
  const at = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))] ?? 0;
  return {
    n: sorted.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: sorted[sorted.length - 1] ?? 0,
  };
}

function readU64DeltaMs(words: Uint32Array, beginIdx: number, endIdx: number): number {
  const b = beginIdx * 2;
  const e = endIdx * 2;
  const dHi = (words[e + 1] ?? 0) - (words[b + 1] ?? 0);
  const dLo = (words[e] ?? 0) - (words[b] ?? 0);
  return Math.max(0, dHi * 4294967296 + dLo) / 1e6;
}

declare global {
  interface Window {
    __wb?: {
      ready: boolean;
      error: string | null;
      adapter: { vendor: string; architecture: string; device: string; description: string };
      timestamps: boolean;
      setMode(mode: ViewMode): void;
      setQuality(quality: Quality): void;
      setPreset(preset: CameraPreset): void;
      setOrbit(on: boolean): void;
      setSkipBlit(skip: boolean): void;
      setResolution(width: number, height: number): void;
      resetStats(): void;
      waitFrames(count: number): Promise<void>;
      stats(): {
        mode: ViewMode;
        quality: Quality;
        preset: CameraPreset;
        internalWidth: number;
        internalHeight: number;
        halfWidth: number;
        halfHeight: number;
        frames: number;
        fps: number;
        enabled: boolean;
        historyValid: boolean;
        skipR8Blit: boolean;
        budgetHeroMs: number;
        vramBytes: number;
        gpuAmbientMs: TimingSummary;
        gpuComputeMs: TimingSummary;
        gpuBlitMs: TimingSummary;
        encodeCpuMs: TimingSummary;
      };
    };
  }
}

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const canvas = document.getElementById('canvas') as HTMLCanvasElement;
  const hud = document.getElementById('hud') as HTMLDivElement;
  const statsEl = document.getElementById('stats') as HTMLPreElement;
  if (params.get('hud') === '0') hud.classList.add('hidden');

  let mode: ViewMode = MODES.includes(params.get('mode') as ViewMode)
    ? (params.get('mode') as ViewMode)
    : 'lit';
  let quality: Quality = params.get('quality') === 'low' ? 'low' : 'high';
  let preset: CameraPreset =
    params.get('preset') === 'trunk-halo' || params.get('preset') === 'valley'
      ? (params.get('preset') as CameraPreset)
      : 'floor';
  let orbit = params.get('orbit') === '1';
  let skipBlit = params.get('skipBlit') === '1';
  let overrideW = Number(params.get('w') ?? 0);
  let overrideH = Number(params.get('h') ?? 0);

  const gpu = await createGpu(navigator.gpu);
  const device = gpu.device;
  const format = navigator.gpu.getPreferredCanvasFormat();
  const rawContext = canvas.getContext('webgpu');
  if (!rawContext) throw new Error('Failed to acquire WebGPU canvas context');
  const context: GPUCanvasContext = rawContext;
  context.configure({ device, format, alphaMode: 'opaque' });

  const scene = buildForestScene();
  const vbuf = device.createBuffer({
    size: scene.vertices.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(vbuf, 0, scene.vertices);
  const ibuf = device.createBuffer({
    size: scene.indices.byteLength,
    usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(ibuf, 0, scene.indices);

  // Bake terrain horizon occlusion once on the GPU via HorizonOcclusionBaker.
  const heightTex = device.createTexture({
    label: 'wb terrain heights',
    size: { width: FIELD_N, height: FIELD_N },
    format: 'r32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: heightTex },
    scene.heights,
    { bytesPerRow: FIELD_N * 4 },
    { width: FIELD_N, height: FIELD_N },
  );
  const horizonTex = device.createTexture({
    label: 'wb baked horizon ao',
    size: { width: FIELD_N, height: FIELD_N },
    format: 'r32float',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
  });
  const baker = await HorizonOcclusionBaker.create(device);
  {
    const enc = device.createCommandEncoder();
    baker.encode(
      enc,
      heightTex.createView(),
      horizonTex.createView(),
      FIELD_N,
      FIELD_N,
      FIELD_TEXEL_M,
    );
    device.queue.submit([enc.finish()]);
  }
  heightTex.destroy();
  baker.destroy();

  const ring = ringSpecFromSeed(1n, 'orbital-wb', presets.orbital).spec;
  const ambientPass = new AmbientPass();
  await ambientPass.init(device, ring);
  ambientPass.setSkipR8Blit(skipBlit);

  const prepassMod = device.createShaderModule({ label: 'wb prepass', code: PREPASS_WGSL });
  const prepassPipe = await device.createRenderPipelineAsync({
    label: 'wb prepass',
    layout: 'auto',
    vertex: {
      module: prepassMod,
      entryPoint: 'vsPrepass',
      buffers: [
        {
          arrayStride: 40,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x3' },
            { shaderLocation: 3, offset: 36, format: 'float32' },
          ],
        },
      ],
    },
    fragment: {
      module: prepassMod,
      entryPoint: 'fsPrepass',
      targets: [{ format: 'rgba8unorm' }, { format: 'rgba8unorm' }, { format: 'rg16float' }],
    },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'cw' },
  });

  const shadeBgl = device.createBindGroupLayout({
    label: 'wb shade',
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      {
        binding: 4,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'unfilterable-float' },
      },
      { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'uint' } },
      { binding: 6, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
    ],
  });
  const shadeMod = device.createShaderModule({ label: 'wb shade', code: SHADE_WGSL });
  const shadePipe = await device.createRenderPipelineAsync({
    label: 'wb shade',
    layout: device.createPipelineLayout({ bindGroupLayouts: [shadeBgl] }),
    vertex: { module: shadeMod, entryPoint: 'vsShade' },
    fragment: { module: shadeMod, entryPoint: 'fsShade', targets: [{ format }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });

  // SceneUniforms: 2 mat4 (128B) + 7 vec4 (112B) = 240B.
  const sceneUniformBuf = device.createBuffer({
    size: 256,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const sceneF32 = new Float32Array(60);
  const screenDimsBuf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const screenDimsF32 = new Float32Array(4);
  const frameUniformBuf = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const prepassBg = device.createBindGroup({
    layout: prepassPipe.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: sceneUniformBuf } }],
  });

  // Dummy 1x1 packed texture when laptop tier disables AmbientPass.
  const dummyPackedTex = device.createTexture({
    size: { width: 1, height: 1 },
    format: 'r32uint',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const dummyPackedView = dummyPackedTex.createView();

  const dummyColorTex = device.createTexture({
    size: { width: 1, height: 1 },
    format: 'rgba16float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const dummyColorView = dummyColorTex.createView();

  let intW = 0;
  let intH = 0;
  let depthTex: GPUTexture | null = null;
  let normalTex: GPUTexture | null = null;
  let albedoTex: GPUTexture | null = null;
  let motionTex: GPUTexture | null = null;
  let ambientTex: GPUTexture | null = null;
  let depthView: GPUTextureView | null = null;
  let normalView: GPUTextureView | null = null;
  let albedoView: GPUTextureView | null = null;
  let motionView: GPUTextureView | null = null;
  let ambientView: GPUTextureView | null = null;
  const horizonView = horizonTex.createView();
  const shadeBgCache = new Map<GPUTextureView, GPUBindGroup>();

  function ensureSize(): { outW: number; outH: number } {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const outW = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const outH = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== outW || canvas.height !== outH) {
      canvas.width = outW;
      canvas.height = outH;
    }
    const wantW = overrideW > 0 ? Math.round(overrideW) : outW;
    const wantH = overrideH > 0 ? Math.round(overrideH) : outH;
    if (wantW !== intW || wantH !== intH) {
      depthTex?.destroy();
      normalTex?.destroy();
      albedoTex?.destroy();
      motionTex?.destroy();
      ambientTex?.destroy();
      shadeBgCache.clear();
      intW = wantW;
      intH = wantH;
      depthTex = device.createTexture({
        size: { width: intW, height: intH },
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      normalTex = device.createTexture({
        size: { width: intW, height: intH },
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      albedoTex = device.createTexture({
        size: { width: intW, height: intH },
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      motionTex = device.createTexture({
        size: { width: intW, height: intH },
        format: 'rg16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      ambientTex = device.createTexture({
        size: { width: renderTargetExtent(intW, 0.5), height: renderTargetExtent(intH, 0.5) },
        format: AMBIENT_TARGET_FORMAT,
        usage:
          GPUTextureUsage.RENDER_ATTACHMENT |
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST,
      });
      depthView = depthTex.createView();
      normalView = normalTex.createView();
      albedoView = albedoTex.createView();
      motionView = motionTex.createView();
      ambientView = ambientTex.createView();
      ambientPass.resetHistory();
    }
    return { outW, outH };
  }

  // Exact timestamp capture ring (slots 0..1 = ambient compute, 2..3 = ambient r8unorm blit).
  const querySet = gpu.timestamps
    ? device.createQuerySet({ type: 'timestamp', count: 4, label: 'wb ambient timing' })
    : null;
  const resolveBuf = gpu.timestamps
    ? device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      })
    : null;
  const readRing = gpu.timestamps
    ? Array.from({ length: 4 }, () => ({
        buf: device.createBuffer({
          size: 32,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        }),
        busy: false,
        hasCompute: false,
        hasBlit: false,
      }))
    : [];

  const totalSamples: number[] = [];
  const computeSamples: number[] = [];
  const blitSamples: number[] = [];
  const cpuSamples: number[] = [];
  const frameIntervals: number[] = [];
  let frameCount = 0;
  let lastFrameMs = performance.now();
  let lastHudMs = 0;
  let orbitAngle = 0;
  let hasPrevCam = false;
  let prevCamX = 0;
  let prevCamY = 0;
  let prevCamZ = 0;
  const currVp = mat4();
  const prevVp = mat4();
  const viewState = emptyViewState();
  const uniformWriter = new FrameUniformWriter();
  const zeroOrigin = new Float64Array(3);
  const frameWaiters: { remaining: number; resolve: () => void }[] = [];

  function resetStats(): void {
    totalSamples.length = 0;
    computeSamples.length = 0;
    blitSamples.length = 0;
    cpuSamples.length = 0;
    frameIntervals.length = 0;
  }

  function pushSample(arr: number[], v: number): void {
    if (arr.length >= 600) arr.shift();
    arr.push(v);
  }

  // Wire simple HUD buttons.
  const modesEl = document.getElementById('modes') as HTMLDivElement;
  const presetsEl = document.getElementById('presets') as HTMLDivElement;
  const btnQuality = document.getElementById('btn-quality') as HTMLButtonElement;
  const btnOrbit = document.getElementById('btn-orbit') as HTMLButtonElement;
  const modeButtons = new Map<ViewMode, HTMLButtonElement>();
  const presetButtons = new Map<CameraPreset, HTMLButtonElement>();

  function syncHudButtons(): void {
    for (const [m, b] of modeButtons) b.classList.toggle('active', m === mode);
    for (const [p, b] of presetButtons) b.classList.toggle('active', p === preset);
    btnQuality.textContent = `tier: ${quality === 'high' ? 'hero' : 'laptop'}`;
    btnOrbit.textContent = `orbit: ${orbit ? 'on' : 'off'}`;
  }
  for (const m of MODES) {
    const btn = document.createElement('button');
    btn.textContent = m;
    btn.onclick = () => {
      mode = m;
      syncHudButtons();
    };
    modesEl.appendChild(btn);
    modeButtons.set(m, btn);
  }
  for (const p of Object.keys(PRESETS) as CameraPreset[]) {
    const btn = document.createElement('button');
    btn.textContent = p;
    btn.onclick = () => {
      preset = p;
      hasPrevCam = false;
      ambientPass.resetHistory();
      syncHudButtons();
    };
    presetsEl.appendChild(btn);
    presetButtons.set(p, btn);
  }
  btnQuality.onclick = () => {
    quality = quality === 'high' ? 'low' : 'high';
    ambientPass.resetHistory();
    resetStats();
    syncHudButtons();
  };
  btnOrbit.onclick = () => {
    orbit = !orbit;
    syncHudButtons();
  };
  syncHudButtons();

  const adapterInfo = gpu.adapter.info ?? {
    vendor: '',
    architecture: '',
    device: '',
    description: '',
  };
  window.__wb = {
    ready: true,
    error: null,
    adapter: {
      vendor: adapterInfo.vendor ?? '',
      architecture: adapterInfo.architecture ?? '',
      device: adapterInfo.device ?? '',
      description: adapterInfo.description ?? '',
    },
    timestamps: gpu.timestamps,
    setMode(m) {
      mode = m;
      syncHudButtons();
    },
    setQuality(q) {
      quality = q;
      ambientPass.resetHistory();
      resetStats();
      syncHudButtons();
    },
    setPreset(p) {
      preset = p;
      orbit = false;
      orbitAngle = 0;
      hasPrevCam = false;
      ambientPass.resetHistory();
      syncHudButtons();
    },
    setOrbit(on) {
      orbit = on;
      syncHudButtons();
    },
    setSkipBlit(skip) {
      skipBlit = skip;
      ambientPass.setSkipR8Blit(skip);
      resetStats();
    },
    setResolution(w, h) {
      overrideW = w;
      overrideH = h;
      hasPrevCam = false;
      resetStats();
    },
    resetStats,
    waitFrames(count) {
      return new Promise((resolve) => {
        frameWaiters.push({ remaining: Math.max(1, count), resolve });
      });
    },
    stats() {
      const avgDt =
        frameIntervals.length > 0
          ? frameIntervals.reduce((a, b) => a + b, 0) / frameIntervals.length
          : 0;
      return {
        mode,
        quality,
        preset,
        internalWidth: intW,
        internalHeight: intH,
        halfWidth: ambientPass.stats.halfWidth,
        halfHeight: ambientPass.stats.halfHeight,
        frames: frameCount,
        fps: avgDt > 0 ? 1000 / avgDt : 0,
        enabled: ambientPass.stats.enabled,
        historyValid: ambientPass.stats.historyValid,
        skipR8Blit: skipBlit,
        budgetHeroMs: AMBIENT_HERO_GPU_BUDGET_MS,
        vramBytes: ambientPass.stats.vramBytes,
        gpuAmbientMs: summarize(totalSamples),
        gpuComputeMs: summarize(computeSamples),
        gpuBlitMs: summarize(blitSamples),
        encodeCpuMs: summarize(cpuSamples),
      };
    },
  };

  function render(nowMs: number): void {
    const dtMs = Math.max(0.01, nowMs - lastFrameMs);
    lastFrameMs = nowMs;
    if (frameCount > 0) pushSample(frameIntervals, dtMs);
    const { outW, outH } = ensureSize();
    if (!depthView || !normalView || !albedoView || !motionView || !ambientView) return;

    const basePose = PRESETS[preset];
    if (orbit) orbitAngle += Math.min(0.05, dtMs / 1000) * 0.28;
    const camX = basePose.x + (orbit ? Math.sin(orbitAngle) * 1.4 : 0);
    const camY = basePose.y + (orbit ? Math.sin(orbitAngle * 2) * 1.1 : 0);
    const camZ = terrainHeight(camX, camY) + basePose.zAboveGround;
    const yaw = basePose.yaw + (orbit ? Math.sin(orbitAngle) * 0.14 : 0);
    const pitch = basePose.pitch;
    const fovY = basePose.fovY;
    const aspect = intW / intH;
    viewProjection(yaw, pitch, fovY, aspect, currVp);
    if (!hasPrevCam) {
      prevVp.set(currVp);
      prevCamX = camX;
      prevCamY = camY;
      prevCamZ = camZ;
      hasPrevCam = true;
    }

    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const tanHalf = Math.tan(fovY * 0.5);
    const sunLen = Math.hypot(0.58, -0.52, 0.62);

    for (let i = 0; i < 16; i++) {
      sceneF32[i] = currVp[i] ?? 0;
      sceneF32[16 + i] = prevVp[i] ?? 0;
    }
    sceneF32.set([camX, camY, camZ, 0], 32);
    sceneF32.set([prevCamX, prevCamY, prevCamZ, 0], 36);
    sceneF32.set([0.58 / sunLen, -0.52 / sunLen, 0.62 / sunLen, MODE_INDEX[mode]], 40);
    sceneF32.set([FIELD_HALF_M, 1 / FIELD_SPAN_M, FIELD_N, quality === 'high' ? 1.0 : 0.0], 44);
    sceneF32.set([-sy, cy, 0, tanHalf * aspect], 48);
    sceneF32.set([-sp * cy, -sp * sy, cp, tanHalf], 52);
    sceneF32.set([cp * cy, cp * sy, sp, 1], 56);
    device.queue.writeBuffer(sceneUniformBuf, 0, sceneF32);

    screenDimsF32.set([outW, outH, intW, intH]);
    device.queue.writeBuffer(screenDimsBuf, 0, screenDimsF32);

    viewState.yaw = yaw;
    viewState.pitch = pitch;
    viewState.fovRad = fovY;
    viewState.timeS = nowMs / 1000;
    const fu = uniformWriter.write({
      view: viewState,
      ring,
      toCamera: zeroOrigin,
      width: intW,
      height: intH,
      frameIndex: frameCount,
      exposure: 1,
    });
    device.queue.writeBuffer(frameUniformBuf, 0, fu.buffer, fu.byteOffset, FRAME_UNIFORMS_BYTES);

    const enc = device.createCommandEncoder();
    const pp = enc.beginRenderPass({
      label: 'wb prepass',
      colorAttachments: [
        {
          view: normalView,
          clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
        {
          view: albedoView,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
        {
          view: motionView,
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    pp.setPipeline(prepassPipe);
    pp.setBindGroup(0, prepassBg);
    pp.setVertexBuffer(0, vbuf);
    pp.setIndexBuffer(ibuf, 'uint32');
    pp.drawIndexed(scene.indices.length);
    pp.end();

    const slot = querySet && resolveBuf ? readRing.find((r) => !r.busy) : undefined;
    let ambientEnc: GPUCommandEncoder = enc;
    if (slot && querySet) {
      slot.hasCompute = false;
      slot.hasBlit = false;
      ambientEnc = new Proxy(enc, {
        get(target, prop) {
          if (prop === 'beginComputePass') {
            return (desc?: GPUComputePassDescriptor) => {
              slot.hasCompute = true;
              return target.beginComputePass({
                ...desc,
                timestampWrites: {
                  querySet,
                  beginningOfPassWriteIndex: 0,
                  endOfPassWriteIndex: 1,
                },
              });
            };
          }
          if (prop === 'beginRenderPass') {
            return (desc: GPURenderPassDescriptor) => {
              slot.hasBlit = true;
              return target.beginRenderPass({
                ...desc,
                timestampWrites: {
                  querySet,
                  beginningOfPassWriteIndex: 2,
                  endOfPassWriteIndex: 3,
                },
              });
            };
          }
          const val: unknown = Reflect.get(target, prop, target);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
    }

    ambientPass.encode({
      device,
      encoder: ambientEnc,
      colorView: dummyColorView,
      depthView,
      frameUniforms: frameUniformBuf,
      view: viewState,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: nowMs / 1000,
      quality,
      width: intW,
      height: intH,
      targets: {
        views: { normalRoughness: normalView, motion: motionView, ambient: ambientView },
        textures: { ambient: ambientTex },
        internalWidth: intW,
        internalHeight: intH,
        outputWidth: outW,
        outputHeight: outH,
      } as NonNullable<Parameters<AmbientPass['encode']>[0]['targets']>,
    });
    if (frameCount > 0) pushSample(cpuSamples, ambientPass.stats.lastEncodeCpuMs);

    const packedView = ambientPass.packedView ?? dummyPackedView;
    let shadeBg = shadeBgCache.get(packedView);
    if (!shadeBg) {
      shadeBg = device.createBindGroup({
        layout: shadeBgl,
        entries: [
          { binding: 0, resource: { buffer: sceneUniformBuf } },
          { binding: 1, resource: depthView },
          { binding: 2, resource: normalView },
          { binding: 3, resource: albedoView },
          { binding: 4, resource: horizonView },
          { binding: 5, resource: packedView },
          { binding: 6, resource: { buffer: screenDimsBuf } },
        ],
      });
      shadeBgCache.set(packedView, shadeBg);
    }

    const spPass = enc.beginRenderPass({
      label: 'wb shade',
      colorAttachments: [
        {
          view: context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    spPass.setPipeline(shadePipe);
    spPass.setBindGroup(0, shadeBg);
    spPass.draw(3);
    spPass.end();

    if (slot && querySet && resolveBuf && (slot.hasCompute || slot.hasBlit)) {
      enc.resolveQuerySet(querySet, 0, 4, resolveBuf, 0);
      enc.copyBufferToBuffer(resolveBuf, 0, slot.buf, 0, 32);
      slot.busy = true;
    }

    device.queue.submit([enc.finish()]);
    if (slot?.busy) {
      slot.buf.mapAsync(GPUMapMode.READ).then(
        () => {
          const words = new Uint32Array(slot.buf.getMappedRange());
          const cMs = slot.hasCompute ? readU64DeltaMs(words, 0, 1) : 0;
          const bMs = slot.hasBlit ? readU64DeltaMs(words, 2, 3) : 0;
          slot.buf.unmap();
          slot.busy = false;
          pushSample(computeSamples, cMs);
          pushSample(blitSamples, bMs);
          pushSample(totalSamples, cMs + bMs);
        },
        () => {
          slot.busy = false;
        },
      );
    }

    prevVp.set(currVp);
    prevCamX = camX;
    prevCamY = camY;
    prevCamZ = camZ;
    frameCount++;

    for (let i = frameWaiters.length - 1; i >= 0; i--) {
      const w = frameWaiters[i];
      if (!w) continue;
      w.remaining--;
      if (w.remaining <= 0) {
        frameWaiters.splice(i, 1);
        w.resolve();
      }
    }

    if (nowMs - lastHudMs > 250 && !hud.classList.contains('hidden')) {
      lastHudMs = nowMs;
      const tot = summarize(totalSamples);
      const cmp = summarize(computeSamples);
      const blt = summarize(blitSamples);
      statsEl.textContent =
        `internal ${intW}x${intH} -> half ${ambientPass.stats.halfWidth}x${ambientPass.stats.halfHeight}\n` +
        `gpu.ambient p50=${tot.p50.toFixed(3)} ms  p95=${tot.p95.toFixed(3)} ms  (budget ${AMBIENT_HERO_GPU_BUDGET_MS} ms, n=${tot.n})\n` +
        `  compute=${cmp.p50.toFixed(3)}/${cmp.p95.toFixed(3)} ms  r8blit=${blt.p50.toFixed(3)}/${blt.p95.toFixed(3)} ms\n` +
        `enabled=${ambientPass.stats.enabled}  vram=${(ambientPass.stats.vramBytes / (1024 * 1024)).toFixed(2)} MiB`;
    }
    requestAnimationFrame(render);
  }

  requestAnimationFrame(render);
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  const statsEl = document.getElementById('stats');
  if (statsEl) statsEl.textContent = `ERROR: ${msg}`;
  window.__wb = {
    ...(window.__wb as NonNullable<Window['__wb']>),
    ready: false,
    error: msg,
  };
});
