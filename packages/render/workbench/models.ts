// Interactive workbench for 3D models (`pnpm wb models`, `docs/tasks/render-model-workbench.md`, #1113).
// Inspects any model through the shipping `ModelPass` under any star class, ring condition,
// province palette, and LOD — or benchmarks 2,000 instances of three models at 1920x1080 laptop
// tier against `BUDGETS.modelsGpuMs` (0.8 ms).
import { provinceStyles, starClasses } from '@arcward/content';
import {
  BUDGETS,
  type Condition,
  type DecodedModel,
  MODEL_INSTANCE_FIELD,
  MODEL_INSTANCE_STRIDE,
  type ModelBounds,
  type ModelKind,
  type ModelLodRange,
  type ModelManifest,
  type Quality,
  type RingSpec,
  type StarClass,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { debugRing } from '../src/debug/ring.ts';
import { Renderer } from '../src/frame/renderer.ts';
import { captureFrame, FakeView } from '../src/frame/testing.ts';
import { decodeRuntimeGlb } from '../src/models/glb-decoder.ts';
import { modelProvinceLook, weatherAmount } from '../src/models/material/index.ts';
import { ModelPass, flag as modelsFlag } from '../src/models/pass.ts';
import { octEncode } from '../src/wgsl/octahedral.ts';

type ForcedLod = 'auto' | 0 | 1 | 2;
type WorkbenchMode = 'inspect' | 'bench2000';

interface WorkbenchModel {
  readonly id: string;
  readonly label: string;
  readonly kind: ModelKind;
  readonly decoded: DecodedModel;
  /** Pre-built views sharing typed arrays with `lods` pinned to 0 / 1 / 2 for forced-LOD inspect. */
  readonly forcedViews: readonly [DecodedModel, DecodedModel, DecodedModel];
  readonly centerH: number;
}

const F = MODEL_INSTANCE_FIELD;

// ── Procedural colour-free 3-LOD `DecodedModel` builder (glTF +y up, CCW out) ─
class ModelBuilder {
  readonly #positions: number[] = [];
  readonly #normalsOct: number[] = [];
  readonly #uvs: number[] = [];
  readonly #masks: number[] = [];
  readonly #indices: number[] = [];
  #minX = Number.POSITIVE_INFINITY;
  #minY = Number.POSITIVE_INFINITY;
  #minZ = Number.POSITIVE_INFINITY;
  #maxX = Number.NEGATIVE_INFINITY;
  #maxY = Number.NEGATIVE_INFINITY;
  #maxZ = Number.NEGATIVE_INFINITY;
  #maxR2 = 0;

  get vertexCount(): number {
    return this.#positions.length / 3;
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
    wear: number,
  ): number {
    const idx = this.vertexCount;
    this.#positions.push(x, y, z);
    if (x < this.#minX) this.#minX = x;
    if (y < this.#minY) this.#minY = y;
    if (z < this.#minZ) this.#minZ = z;
    if (x > this.#maxX) this.#maxX = x;
    if (y > this.#maxY) this.#maxY = y;
    if (z > this.#maxZ) this.#maxZ = z;
    const r2 = x * x + y * y + z * z;
    if (r2 > this.#maxR2) this.#maxR2 = r2;

    const len = Math.hypot(nx, ny, nz) || 1;
    const [ex, ey] = octEncode(nx / len, ny / len, nz / len);
    this.#normalsOct.push(Math.round((ex * 2 - 1) * 32767), Math.round((ey * 2 - 1) * 32767));
    this.#uvs.push(
      Math.round(Math.max(0, Math.min(1, u)) * 65535),
      Math.round(Math.max(0, Math.min(1, v)) * 65535),
    );
    this.#masks.push(
      Math.max(0, Math.min(7, Math.round(matId))),
      Math.round(Math.max(0, Math.min(1, ao)) * 255),
      Math.round(Math.max(0, Math.min(1, wear)) * 255),
      0,
    );
    return idx;
  }

  /** Axis-aligned box centred at (cx, cy, cz) with +y up and outward CCW winding. */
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
    // Normal n with tangents (a, b) where a x b = n -> (-a-b, a-b, a+b, -a+b) is CCW seen from outside.
    const faces: ReadonlyArray<{
      n: readonly [number, number, number];
      a: readonly [number, number, number];
      b: readonly [number, number, number];
    }> = [
      { n: [1, 0, 0], a: [0, 1, 0], b: [0, 0, 1] },
      { n: [-1, 0, 0], a: [0, 0, 1], b: [0, 1, 0] },
      { n: [0, 1, 0], a: [0, 0, 1], b: [1, 0, 0] },
      { n: [0, -1, 0], a: [1, 0, 0], b: [0, 0, 1] },
      { n: [0, 0, 1], a: [1, 0, 0], b: [0, 1, 0] },
      { n: [0, 0, -1], a: [0, 1, 0], b: [1, 0, 0] },
    ];
    const corners: readonly (readonly [number, number])[] = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    for (const face of faces) {
      const base = this.vertexCount;
      for (const [ka, kb] of corners) {
        const dx = (face.n[0] + ka * face.a[0] + kb * face.b[0]) * hx;
        const dy = (face.n[1] + ka * face.a[1] + kb * face.b[1]) * hy;
        const dz = (face.n[2] + ka * face.a[2] + kb * face.b[2]) * hz;
        const yWorld = cy + dy;
        const ao = Math.max(0.35, Math.min(1, aoBase * (0.72 + 0.28 * Math.min(1, yWorld / 4))));
        const wear = Math.max(0, Math.min(1, wearBase + (dy > 0 ? 0.28 : 0)));
        this.addVertex(
          cx + dx,
          yWorld,
          cz + dz,
          face.n[0],
          face.n[1],
          face.n[2],
          ka > 0 ? 1 : 0,
          kb > 0 ? 1 : 0,
          matId,
          ao,
          wear,
        );
      }
      this.#indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  /** Tapered vertical prism along +y from y0 to y1 with outward CCW winding. */
  addPrism(
    sides: number,
    y0: number,
    y1: number,
    r0: number,
    r1: number,
    matId: number,
    wear = 0.35,
  ): void {
    const step = (Math.PI * 2) / sides;
    for (let i = 0; i < sides; i++) {
      // Decreasing angle around +y makes (a0 -> a1) move CCW when viewed from outside.
      const a0 = -i * step;
      const a1 = -(i + 1) * step;
      const c0 = Math.cos(a0);
      const s0 = Math.sin(a0);
      const c1 = Math.cos(a1);
      const s1 = Math.sin(a1);
      const mid = (a0 + a1) * 0.5;
      const nx = Math.cos(mid);
      const nz = Math.sin(mid);
      const base = this.vertexCount;
      const ao0 = Math.min(1, 0.65 + 0.35 * Math.min(1, y0 / 5));
      const ao1 = Math.min(1, 0.72 + 0.28 * Math.min(1, y1 / 5));
      this.addVertex(c0 * r0, y0, s0 * r0, nx, 0.14, nz, i / sides, 0, matId, ao0, wear * 0.6);
      this.addVertex(
        c1 * r0,
        y0,
        s1 * r0,
        nx,
        0.14,
        nz,
        (i + 1) / sides,
        0,
        matId,
        ao0,
        wear * 0.6,
      );
      this.addVertex(c1 * r1, y1, s1 * r1, nx, 0.14, nz, (i + 1) / sides, 1, matId, ao1, wear);
      this.addVertex(c0 * r1, y1, s0 * r1, nx, 0.14, nz, i / sides, 1, matId, ao1, wear);
      this.#indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    // Top cap (+y normal, CCW viewed from +y).
    const center = this.addVertex(0, y1, 0, 0, 1, 0, 0.5, 0.5, matId, 1, wear + 0.2);
    for (let i = 0; i < sides; i++) {
      const a0 = -i * step;
      const a1 = -(i + 1) * step;
      const v0 = this.addVertex(
        Math.cos(a0) * r1,
        y1,
        Math.sin(a0) * r1,
        0,
        1,
        0,
        0.5 + 0.5 * Math.cos(a0),
        0.5 + 0.5 * Math.sin(a0),
        matId,
        0.96,
        wear + 0.25,
      );
      const v1 = this.addVertex(
        Math.cos(a1) * r1,
        y1,
        Math.sin(a1) * r1,
        0,
        1,
        0,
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
  ): WorkbenchModel {
    const boundsM: ModelBounds = {
      min: [this.#minX, this.#minY, this.#minZ],
      max: [this.#maxX, this.#maxY, this.#maxZ],
      radius: Math.sqrt(Math.max(this.#maxR2, 0.01)),
    };
    const decoded: DecodedModel = {
      positions: new Float32Array(this.#positions),
      normalsOct: new Int16Array(this.#normalsOct),
      uvs: new Uint16Array(this.#uvs),
      masks: new Uint8Array(this.#masks),
      indices: new Uint16Array(this.#indices),
      lods,
      boundsM,
    };
    return wrapDecodedModel(id, label, kind, decoded);
  }
}

function wrapDecodedModel(
  id: string,
  label: string,
  kind: ModelKind,
  decoded: DecodedModel,
): WorkbenchModel {
  const l0 = decoded.lods[0] ?? { firstIndex: 0, indexCount: decoded.indices.length };
  const l1 = decoded.lods[1] ?? l0;
  const l2 = decoded.lods[2] ?? l1;
  const pin = (range: ModelLodRange): DecodedModel => ({
    ...decoded,
    lods: [range, range, range],
  });
  const centerH = Math.max(0.8, (decoded.boundsM.min[1] + decoded.boundsM.max[1]) * 0.5);
  return {
    id,
    label,
    kind,
    decoded,
    forcedViews: [pin(l0), pin(l1), pin(l2)],
    centerH,
  };
}

function buildProceduralModels(): WorkbenchModel[] {
  // 1. Ruin Obelisk (3 distinct LODs: 8-sided fluted tower -> 6-sided -> 4-sided pyramid)
  const ob = new ModelBuilder();
  const ob0Start = ob.indexCount;
  ob.addBox(0, 0.35, 0, 3.0, 0.7, 3.0, 0, 0.76, 0.25);
  ob.addBox(0, 0.9, 0, 2.2, 0.4, 2.2, 0, 0.84, 0.35);
  ob.addPrism(8, 1.1, 7.4, 0.92, 0.48, 0, 0.45);
  ob.addPrism(8, 7.4, 9.2, 0.48, 0.08, 1, 0.65);
  ob.addBox(0.82, 4.1, 0, 0.22, 5.4, 0.22, 2, 0.9, 0.55);
  ob.addBox(-0.82, 4.1, 0, 0.22, 5.4, 0.22, 2, 0.9, 0.55);
  ob.addBox(0, 4.1, 0.82, 0.22, 5.4, 0.22, 2, 0.9, 0.55);
  ob.addBox(0, 4.1, -0.82, 0.22, 5.4, 0.22, 2, 0.9, 0.55);
  const ob0Count = ob.indexCount - ob0Start;
  const ob1Start = ob.indexCount;
  ob.addBox(0, 0.45, 0, 2.8, 0.9, 2.8, 0, 0.8, 0.3);
  ob.addPrism(6, 0.9, 7.4, 0.9, 0.45, 0, 0.45);
  ob.addPrism(6, 7.4, 9.2, 0.45, 0.08, 1, 0.6);
  const ob1Count = ob.indexCount - ob1Start;
  const ob2Start = ob.indexCount;
  ob.addBox(0, 0.5, 0, 2.8, 1.0, 2.8, 0, 0.82, 0.3);
  ob.addPrism(4, 1.0, 9.2, 0.9, 0.1, 0, 0.5);
  const ob2Count = ob.indexCount - ob2Start;
  const obelisk = ob.finish('ruin-obelisk', 'Ruin Obelisk', 'ruin', [
    { firstIndex: ob0Start, indexCount: ob0Count },
    { firstIndex: ob1Start, indexCount: ob1Count },
    { firstIndex: ob2Start, indexCount: ob2Count },
  ]);

  // 2. Builder Archway (3 distinct LODs)
  const ar = new ModelBuilder();
  const ar0Start = ar.indexCount;
  ar.addBox(0, 0.35, -2.6, 2.1, 0.7, 2.1, 0, 0.72, 0.25);
  ar.addBox(0, 0.35, 2.6, 2.1, 0.7, 2.1, 0, 0.72, 0.25);
  ar.addBox(0, 3.6, -2.6, 1.4, 5.8, 1.4, 0, 0.85, 0.35);
  ar.addBox(0, 3.6, 2.6, 1.4, 5.8, 1.4, 0, 0.85, 0.35);
  ar.addBox(0, 6.7, -2.6, 1.85, 0.45, 1.85, 1, 0.92, 0.5);
  ar.addBox(0, 6.7, 2.6, 1.85, 0.45, 1.85, 1, 0.92, 0.5);
  ar.addBox(0, 7.4, 0, 1.6, 1.0, 7.6, 0, 0.9, 0.5);
  ar.addBox(0, 8.1, 0, 1.15, 0.5, 6.2, 1, 0.95, 0.65);
  ar.addBox(0, 7.4, 0, 1.9, 1.35, 1.2, 2, 0.95, 0.6);
  ar.addBox(0, 5.9, -1.65, 1.0, 1.2, 0.7, 0, 0.78, 0.4);
  ar.addBox(0, 5.9, 1.65, 1.0, 1.2, 0.7, 0, 0.78, 0.4);
  const ar0Count = ar.indexCount - ar0Start;
  const ar1Start = ar.indexCount;
  ar.addBox(0, 3.5, -2.6, 1.5, 7.0, 1.5, 0, 0.82, 0.35);
  ar.addBox(0, 3.5, 2.6, 1.5, 7.0, 1.5, 0, 0.82, 0.35);
  ar.addBox(0, 7.5, 0, 1.6, 1.1, 7.4, 1, 0.92, 0.55);
  const ar1Count = ar.indexCount - ar1Start;
  const ar2Start = ar.indexCount;
  ar.addBox(0, 3.5, -2.6, 1.5, 7.0, 1.5, 0, 0.82, 0.35);
  ar.addBox(0, 3.5, 2.6, 1.5, 7.0, 1.5, 0, 0.82, 0.35);
  ar.addBox(0, 7.4, 0, 1.5, 1.0, 7.2, 1, 0.9, 0.5);
  const ar2Count = ar.indexCount - ar2Start;
  const arch = ar.finish('ruin-arch', 'Builder Arch', 'ruin', [
    { firstIndex: ar0Start, indexCount: ar0Count },
    { firstIndex: ar1Start, indexCount: ar1Count },
    { firstIndex: ar2Start, indexCount: ar2Count },
  ]);

  // 3. Flycycle Hull (3 distinct LODs, nose along +z matching glTF forward)
  const fc = new ModelBuilder();
  const fc0Start = fc.indexCount;
  fc.addBox(0, 1.05, 0, 1.1, 0.62, 4.4, 1, 0.9, 0.2);
  fc.addBox(0, 0.95, 2.5, 0.65, 0.35, 1.2, 1, 0.95, 0.3);
  fc.addBox(0, 1.52, -0.25, 0.85, 0.45, 1.5, 2, 0.98, 0.15);
  fc.addBox(1.1, 0.95, -0.45, 0.45, 0.38, 3.2, 1, 0.86, 0.25);
  fc.addBox(-1.1, 0.95, -0.45, 0.45, 0.38, 3.2, 1, 0.86, 0.25);
  fc.addBox(1.1, 0.95, -2.15, 0.52, 0.46, 0.6, 2, 0.95, 0.4);
  fc.addBox(-1.1, 0.95, -2.15, 0.52, 0.46, 0.6, 2, 0.95, 0.4);
  fc.addBox(0, 1.15, -2.05, 0.95, 0.72, 1.0, 1, 0.82, 0.3);
  const fc0Count = fc.indexCount - fc0Start;
  const fc1Start = fc.indexCount;
  fc.addBox(0, 1.05, 0, 1.15, 0.65, 4.6, 1, 0.9, 0.2);
  fc.addBox(0, 1.5, -0.2, 0.82, 0.42, 1.4, 2, 0.95, 0.15);
  fc.addBox(1.1, 0.95, -0.5, 0.42, 0.36, 3.0, 1, 0.85, 0.25);
  fc.addBox(-1.1, 0.95, -0.5, 0.42, 0.36, 3.0, 1, 0.85, 0.25);
  const fc1Count = fc.indexCount - fc1Start;
  const fc2Start = fc.indexCount;
  fc.addBox(0, 1.05, 0, 2.3, 0.7, 4.6, 1, 0.88, 0.25);
  const fc2Count = fc.indexCount - fc2Start;
  const flycycle = fc.finish('craft-flycycle', 'Flycycle Hull', 'craft', [
    { firstIndex: fc0Start, indexCount: fc0Count },
    { firstIndex: fc1Start, indexCount: fc1Count },
    { firstIndex: fc2Start, indexCount: fc2Count },
  ]);

  return [obelisk, arch, flycycle];
}

// ── DOM & Controls ────────────────────────────────────────────────────────────
const params = new URLSearchParams(location.search);
const canvas = document.getElementById('c') as HTMLCanvasElement;
const statsEl = document.getElementById('stats') as HTMLElement;
const controlsEl = document.getElementById('controls') as HTMLElement;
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

const catalog: WorkbenchModel[] = buildProceduralModels();

function syncModelOptions(): void {
  const prev = modelSel.value;
  modelSel.replaceChildren();
  for (const m of catalog) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = `${m.label} (${m.kind})`;
    modelSel.append(opt);
  }
  if (catalog.some((m) => m.id === prev)) {
    modelSel.value = prev;
  } else if (catalog[0]) {
    modelSel.value = catalog[0].id;
  }
}
syncModelOptions();

let mode: WorkbenchMode = params.get('mode') === 'bench2000' ? 'bench2000' : 'inspect';
let selectedModelId = params.get('model') ?? catalog[0]?.id ?? 'ruin-obelisk';
let forcedLod: ForcedLod = 'auto';
let dayFrac = 0.42;
let yaw = 0.65;
let pitch = -0.32;
let radius = mode === 'bench2000' ? 145 : 15;
let uncapturedErrors = 0;
let started = false;
let fatalReason = '';

modeSel.value = mode;
modelSel.value = selectedModelId;

const resolveModel = (modelIndex: number, _lod: number): DecodedModel | null => {
  const item = catalog[modelIndex];
  if (!item) return null;
  if (forcedLod === 'auto') return item.decoded;
  return item.forcedViews[forcedLod];
};

const pass = new ModelPass({ getModel: resolveModel });
const view = new FakeView();
const activeRing: RingSpec = debugRing();

const packedScratch = new Float32Array(2048 * MODEL_INSTANCE_STRIDE);

function rebuildInstances(): void {
  const focusH =
    mode === 'bench2000' ? 4.0 : (catalog.find((m) => m.id === selectedModelId)?.centerH ?? 3.5);
  const camS = -Math.cos(pitch) * Math.cos(yaw) * radius;
  const camU = -Math.cos(pitch) * Math.sin(yaw) * radius;
  const camH = Math.max(1.2, focusH - Math.sin(pitch) * radius);

  if (mode === 'inspect') {
    const idx = Math.max(
      0,
      catalog.findIndex((m) => m.id === selectedModelId),
    );
    const o = 0;
    packedScratch[o + F.x] = -camS;
    packedScratch[o + F.y] = -camU;
    packedScratch[o + F.z] = -camH;
    packedScratch[o + F.yaw] = 0;
    packedScratch[o + F.scale] = 1;
    packedScratch[o + F.modelIndex] = idx;
    packedScratch[o + F.tintSeed] = 0.37;
    packedScratch[o + F.fade] = 1;
    pass.setInstances(packedScratch, 1);
    return;
  }

  // 2,000 instances of the first 3 models across a 50 x 40 grid (~900 m x 720 m).
  const cols = 50;
  const rows = 40;
  const total = cols * rows;
  const spacing = 18;
  const modelCount = Math.min(3, catalog.length);
  for (let i = 0; i < total; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const wx = (col - cols * 0.5) * spacing + (((i * 37) % 11) - 5) * 0.45;
    const wy = (row - rows * 0.5) * spacing + (((i * 53) % 11) - 5) * 0.45;
    const o = i * MODEL_INSTANCE_STRIDE;
    packedScratch[o + F.x] = wx - camS;
    packedScratch[o + F.y] = wy - camU;
    packedScratch[o + F.z] = -camH;
    packedScratch[o + F.yaw] = ((i * 2654435761) >>> 0) * ((Math.PI * 2) / 4294967296);
    packedScratch[o + F.scale] = 0.85 + ((i * 73) % 30) / 100;
    packedScratch[o + F.modelIndex] = i % modelCount;
    packedScratch[o + F.tintSeed] = ((i * 193) % 997) / 997;
    packedScratch[o + F.fade] = 1;
  }
  pass.setInstances(packedScratch, total);
}

function estimateDrawnTriangles(): number {
  if (mode === 'inspect') {
    const m = catalog.find((x) => x.id === selectedModelId) ?? catalog[0];
    if (!m) return 0;
    const lodIdx = forcedLod === 'auto' ? 0 : forcedLod;
    return Math.floor((m.decoded.lods[lodIdx]?.indexCount ?? 0) / 3);
  }
  // Approximate visible triangles across the 3-model bench scene from ModelPass visible entries.
  const modelCount = Math.min(3, catalog.length);
  if (modelCount === 0) return 0;
  let avgTris = 0;
  const lodIdx = forcedLod === 'auto' ? 1 : forcedLod;
  for (let i = 0; i < modelCount; i++) {
    avgTris += Math.floor((catalog[i]?.decoded.lods[lodIdx]?.indexCount ?? 0) / 3);
  }
  return Math.round((avgTris / modelCount) * pass.stats.visible);
}

function updateView(): void {
  const focusH =
    mode === 'bench2000' ? 4.0 : (catalog.find((m) => m.id === selectedModelId)?.centerH ?? 3.5);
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
  pass.setModelSource(resolveModel);
});
todInput.addEventListener('input', () => {
  dayFrac = Number(todInput.value);
});

const renderer = new Renderer({
  canvas,
  flags: new Set([modelsFlag]),
  quality: (params.get('tier') as Quality) || 'low',
  readable: params.get('bench') === '1',
  passes: [{ id: 'models', module: { flag: modelsFlag, default: () => pass } }],
  view,
  input: null,
  onFatal(reason) {
    fatalReason = reason;
    statsEl.textContent = `WebGPU unavailable: ${reason}`;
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

// Best-effort discovery of any published `.glb` models in `/assets/models/manifest.json`.
async function tryLoadPublishedModels(): Promise<void> {
  try {
    const res = await fetch('/assets/models/manifest.json');
    if (!res.ok) return;
    const manifest = (await res.json()) as ModelManifest;
    if (!manifest || !Array.isArray(manifest.models) || manifest.models.length === 0) return;
    let added = false;
    for (const entry of manifest.models) {
      try {
        const glbRes = await fetch(`/assets/models/${entry.file}`);
        if (!glbRes.ok) continue;
        const decoded = decodeRuntimeGlb(await glbRes.arrayBuffer()).model;
        catalog.push(wrapDecodedModel(entry.id, entry.id, entry.kind, decoded));
        added = true;
      } catch {
        // Ignore individual missing/corrupt optional asset while inspecting built-ins.
      }
    }
    if (added) syncModelOptions();
  } catch {
    // Manifest not published yet (Wave 16); built-in procedural 3-LOD models remain active.
  }
}

const gpuHandle = await renderer.start();
renderer.setRing(activeRing);
if (params.get('manifest') === '1') void tryLoadPublishedModels();
started = true;

const resize = (w?: number, h?: number) => {
  const dpr = w !== undefined ? 1 : Math.min(devicePixelRatio || 1, 2);
  const pw = w ?? Math.max(1, Math.floor(innerWidth * dpr));
  const ph = h ?? Math.max(1, Math.floor(innerHeight * dpr));
  renderer.resize(pw, ph, dpr);
  canvas.style.width = `${w ?? innerWidth}px`;
  canvas.style.height = `${h ?? innerHeight}px`;
};
resize();
addEventListener('resize', () => {
  if (params.get('bench') !== '1') resize();
});

gpuHandle?.device.addEventListener('uncapturederror', () => {
  uncapturedErrors += 1;
});

function readHist(name: string) {
  const snap = obs.hist(name).summary();
  return { count: snap.count, p50: snap.p50, p95: snap.p95, p99: snap.p99, max: snap.max };
}

function updateHud(): void {
  if (params.get('hud') === '0') return;
  const gModels = readHist('gpu.models');
  const rFrame = readHist('render.frame');
  const cond = (condSel.value as Condition) || 'pristine';
  const look = modelProvinceLook(provSel.value);
  const wear = weatherAmount(cond);
  const st = pass.stats;
  const lodText = forcedLod === 'auto' ? 'auto (screen px)' : `LOD ${forcedLod} (forced)`;
  statsEl.textContent = [
    `gpu.models: ${gModels.p50.toFixed(3)} / ${gModels.p95.toFixed(3)} ms (budget ${BUDGETS.modelsGpuMs.toFixed(2)} ms)`,
    `render.frame: ${rFrame.p50.toFixed(2)} ms | prep: ${st.prepareCpuMs.toFixed(2)} ms`,
    `instances: ${st.instances} (visible ${st.visible}) | draws: ${st.drawsLit} | tris: ~${estimateDrawnTriangles().toLocaleString()}`,
    `lod: ${lodText} | star: ${starSel.value} | wear: ${cond} (${wear.toFixed(2)}) | cover: ${look.cover}`,
  ].join('\n');
}

let lastT = performance.now();
let hudTick = 0;
let pendingCaptures = 0;

function tick(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - lastT) * 0.001));
  lastT = now;
  if (orbitToggle.checked && !dragging && params.get('bench') !== '1') {
    yaw += dt * 0.45;
  }
  // Don't queue more frames behind a slow software readback between inspection shots.
  if (pendingCaptures === 0) {
    updateView();
    renderer.frame(now);
  }
  hudTick += 1;
  if (hudTick % 12 === 0) updateHud();
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// Automation handle for `tools/bench/gpu-checks/render-models.ts`.
interface WorkbenchControl {
  setState(opts: {
    mode?: WorkbenchMode;
    model?: string;
    lod?: ForcedLod;
    star?: StarClass;
    condition?: Condition;
    province?: string;
    dayFrac?: number;
    yaw?: number;
    pitch?: number;
    radius?: number;
    autoOrbit?: boolean;
    width?: number;
    height?: number;
    quality?: Quality;
  }): void;
  clearHists(): void;
  stepFrames(n: number): void;
  /** PNG data URL of the tone-mapped frame, independent of compositor presentation. */
  capturePng(): Promise<string>;
  stats(): {
    ready: boolean;
    fatal: string;
    adapter: string;
    uncapturedErrors: number;
    drawnInstances: number;
    visibleInstances: number;
    drawsLit: number;
    drawnTriangles: number;
    lod: string;
    budgetMs: number;
    gpuModels: { count: number; p50: number; p95: number; p99: number; max: number };
    renderFrame: { count: number; p50: number; p95: number; p99: number; max: number };
    renderEncode: { count: number; p50: number; p95: number; p99: number; max: number };
  };
}

const control: WorkbenchControl = {
  setState(opts) {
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
      lodSel.value = String(forcedLod);
      pass.setModelSource(resolveModel);
    }
    if (opts.star !== undefined) starSel.value = opts.star;
    if (opts.condition !== undefined) condSel.value = opts.condition;
    if (opts.province !== undefined) provSel.value = opts.province;
    if (opts.dayFrac !== undefined) {
      dayFrac = opts.dayFrac;
      todInput.value = String(dayFrac);
    }
    if (opts.yaw !== undefined) yaw = opts.yaw;
    if (opts.pitch !== undefined) pitch = opts.pitch;
    if (opts.radius !== undefined) radius = opts.radius;
    if (opts.autoOrbit !== undefined) orbitToggle.checked = opts.autoOrbit;
    if (opts.quality !== undefined) renderer.setQuality(opts.quality);
    if (opts.width !== undefined && opts.height !== undefined) resize(opts.width, opts.height);
    updateView();
  },
  clearHists() {
    obs.hist('gpu.models').reset();
    obs.hist('render.frame').reset();
    obs.hist('render.encode').reset();
  },
  stepFrames(n: number) {
    const base = performance.now();
    for (let i = 0; i < n; i++) {
      updateView();
      renderer.frame(base + i * 16.67);
    }
  },
  async capturePng() {
    if (params.get('bench') !== '1') throw new Error('capturePng requires ?bench=1');
    updateView();
    pendingCaptures++;
    const { width, height, rgba } = await captureFrame(renderer).finally(() => {
      pendingCaptures--;
    });
    const image = document.createElement('canvas');
    image.width = width;
    image.height = height;
    const ctx = image.getContext('2d');
    if (!ctx) throw new Error('Cannot encode models capture');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    return image.toDataURL('image/png');
  },
  stats() {
    const info = gpuHandle?.info;
    const adapter = info
      ? `${info.vendor || 'unknown'} · ${info.architecture || info.description || 'webgpu'}`
      : 'unknown';
    const st = pass.stats;
    return {
      ready: started && renderer.stats.passes.includes('models'),
      fatal: fatalReason,
      adapter,
      uncapturedErrors,
      drawnInstances: st.instances,
      visibleInstances: st.visible,
      drawsLit: st.drawsLit,
      drawnTriangles: estimateDrawnTriangles(),
      lod: forcedLod === 'auto' ? 'auto (screen px)' : `LOD ${forcedLod} (forced)`,
      budgetMs: BUDGETS.modelsGpuMs,
      gpuModels: readHist('gpu.models'),
      renderFrame: readHist('render.frame'),
      renderEncode: readHist('render.encode'),
    };
  },
};

(globalThis as { __modelsWorkbench?: WorkbenchControl }).__modelsWorkbench = control;
