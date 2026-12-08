// Standalone interactive workbench for M2 smooth edited terrain-volume meshing (`workbench/digging.html`).
import { obs } from '@arcward/obs';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { DiggingPass } from './pass.ts';
import { DIG_FLAG } from './types.ts';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const statsEl = document.getElementById('stats') as HTMLPreElement;
const sceneSel = document.getElementById('scene') as HTMLSelectElement;
const lodToggle = document.getElementById('lod1') as HTMLInputElement;
const foundationToggle = document.getElementById('foundation') as HTMLInputElement;
const seamGridToggle = document.getElementById('seamGrid') as HTMLInputElement;
const carveBtn = document.getElementById('carve') as HTMLButtonElement;
const fillBtn = document.getElementById('fill') as HTMLButtonElement;
const flattenBtn = document.getElementById('flatten') as HTMLButtonElement;
const resetBtn = document.getElementById('reset') as HTMLButtonElement;

const SPAN = 16;
const PAD = 1;
const SIZE = SPAN + 2 * PAD;
const TOTAL = SIZE * SIZE * SIZE;
const FOUNDATION_ID = 5;

interface ChunkData {
  readonly key: string;
  readonly cs: number;
  readonly cu: number;
  readonly sdf: Float32Array;
  readonly material: Uint8Array;
}

const chunks = new Map<string, ChunkData>();
const pass = new DiggingPass({ maxChunks: 96, maxUploadsPerFrame: 8, uploadSliceMs: 2 });
const view = new FakeView();
let yaw = 0.72;
let pitch = -0.58;
let radius = 26;
let centerS = 8;
let centerU = 8;
const centerH = 7;

function baseHeight(scene: string, ws: number, wu: number): number {
  if (scene === 'slope') return 7 + 0.28 * ws + 0.12 * Math.sin(wu * 0.25);
  if (scene === 'cliff') return 6 + 6 / (1 + Math.exp(-(ws - 9) * 0.85));
  return 9.5 + 0.6 * Math.sin(ws * 0.22) * Math.cos(wu * 0.22);
}

function enqueue(c: ChunkData): void {
  pass.enqueueDensityChunk(
    c.key,
    { ts0: 0, s: c.cs * SPAN, u: c.cu * SPAN, h: 0 },
    {
      size: SIZE,
      pad: PAD,
      voxelSizeM: 1,
      subsample: lodToggle.checked ? 2 : 1,
      sdf: c.sdf,
      material: c.material,
      foundationMaterialId: foundationToggle.checked ? FOUNDATION_ID : undefined,
    },
  );
}

function stampSphere(
  kind: 'dig' | 'fill' | 'flatten',
  s0: number,
  u0: number,
  h0: number,
  r: number,
): void {
  const fH = 2.8;
  for (const c of chunks.values()) {
    const ox = c.cs * SPAN;
    const oy = c.cu * SPAN;
    if (s0 + r < ox - 1 || s0 - r > ox + SPAN + 1 || u0 + r < oy - 1 || u0 - r > oy + SPAN + 1)
      continue;
    for (let lh = 0; lh < SIZE; lh++) {
      const h = lh - PAD;
      for (let lu = 0; lu < SIZE; lu++) {
        const wu = oy + (lu - PAD);
        for (let ls = 0; ls < SIZE; ls++) {
          const ws = ox + (ls - PAD);
          const d = r - Math.hypot(ws - s0, wu - u0, h - h0);
          if (d <= 0) continue;
          const idx = (lh * SIZE + lu) * SIZE + ls;
          const cur = c.sdf[idx] ?? 0;
          if (kind === 'dig') {
            c.sdf[idx] = Math.max(fH - h, Math.min(cur, -d));
          } else if (kind === 'fill') {
            c.sdf[idx] = Math.max(cur, d);
            c.material[idx] = 3;
          } else {
            const w = Math.min(1, d / r);
            c.sdf[idx] = Math.max(fH - h, cur + (h0 - h - cur) * w);
          }
        }
      }
    }
    enqueue(c);
  }
}

function buildScene(): void {
  chunks.clear();
  pass.clearChunks();
  const mode = sceneSel.value;
  const grid = mode === 'stress64' ? 8 : 1;
  centerS = grid * SPAN * 0.5;
  centerU = grid * SPAN * 0.5;
  radius = mode === 'stress64' ? 92 : 24;

  for (let cu = 0; cu < grid; cu++) {
    for (let cs = 0; cs < grid; cs++) {
      const sdf = new Float32Array(TOTAL);
      const material = new Uint8Array(TOTAL);
      for (let lh = 0; lh < SIZE; lh++) {
        const h = lh - PAD;
        for (let lu = 0; lu < SIZE; lu++) {
          const wu = cu * SPAN + (lu - PAD);
          for (let ls = 0; ls < SIZE; ls++) {
            const ws = cs * SPAN + (ls - PAD);
            const gh = baseHeight(mode, ws, wu);
            const idx = (lh * SIZE + lu) * SIZE + ls;
            sdf[idx] = gh - h;
            material[idx] = h <= 3.6 ? FOUNDATION_ID : h >= gh - 1.5 ? 2 : 3;
          }
        }
      }
      const key = `${cs},${cu},0`;
      const c: ChunkData = { key, cs, cu, sdf, material };
      chunks.set(key, c);
      if (mode === 'stress64') {
        stampSphere('dig', cs * SPAN + 8, cu * SPAN + 8, 9.2, 4.6);
      } else {
        enqueue(c);
      }
    }
  }
  if (mode !== 'stress64') {
    stampSphere('dig', 8.5, 8.5, 9.8, 5.1);
    stampSphere('dig', 10.5, 8.5, 5.4, 3.2);
  }
}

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
  yaw += (e.clientX - lastX) * 0.008;
  pitch = Math.max(-1.45, Math.min(1.45, pitch - (e.clientY - lastY) * 0.008));
  lastX = e.clientX;
  lastY = e.clientY;
});
canvas.addEventListener('pointerup', () => {
  dragging = false;
});
canvas.addEventListener('wheel', (e) => {
  radius = Math.max(8, Math.min(200, radius * (e.deltaY > 0 ? 1.1 : 0.91)));
});

let brushAngle = 0;
const applyDemoStamp = (kind: 'dig' | 'fill' | 'flatten') => {
  brushAngle += 1.1;
  stampSphere(
    kind,
    centerS + Math.cos(brushAngle) * 3.5,
    centerU + Math.sin(brushAngle) * 3.5,
    kind === 'fill' ? 7.5 : 6.4,
    3.2,
  );
};
carveBtn.addEventListener('click', () => applyDemoStamp('dig'));
fillBtn.addEventListener('click', () => applyDemoStamp('fill'));
flattenBtn.addEventListener('click', () => applyDemoStamp('flatten'));
resetBtn.addEventListener('click', buildScene);
sceneSel.addEventListener('change', buildScene);
lodToggle.addEventListener('change', () => {
  for (const c of chunks.values()) enqueue(c);
});
foundationToggle.addEventListener('change', () => {
  for (const c of chunks.values()) enqueue(c);
});
seamGridToggle.addEventListener('change', () => {
  pass.setDebugSeamOverlay(seamGridToggle.checked);
});

const ring = debugRing();
const renderer = new Renderer({
  canvas,
  flags: new Set([DIG_FLAG]),
  quality: 'high',
  passes: [{ id: 'digging', module: { default: () => pass } }],
  view,
  input: null,
});

await renderer.start();
renderer.setRing(ring);
buildScene();

const resize = () => {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  renderer.resize(
    Math.max(1, Math.floor(innerWidth * dpr)),
    Math.max(1, Math.floor(innerHeight * dpr)),
    dpr,
  );
};
addEventListener('resize', resize);
resize();

function tick(): void {
  const fx = Math.cos(pitch) * Math.cos(yaw);
  const fy = Math.cos(pitch) * Math.sin(yaw);
  const fz = Math.sin(pitch);
  view.set(
    {
      ts0: 0,
      s: centerS - fx * radius,
      u: centerU - fy * radius,
      h: centerH - fz * radius,
      yaw,
      pitch,
      fovRad: 0.95,
    },
    true,
  );
  renderer.frame();
  const s = pass.stats;
  const remeshP50 = obs.hist('digging.remesh.ms').percentile(0.5);
  const vKb = s.pool ? (s.pool.vertexBytesUsed / 1024).toFixed(1) : '0';
  const iKb = s.pool ? (s.pool.indexBytesUsed / 1024).toFixed(1) : '0';
  statsEl.textContent = [
    `chunks: ${s.drawnChunks}/${s.residentChunks} (pending ${s.pendingUploads})`,
    `uploads: ${s.totalUploads} (last ${s.lastFrameUploads})`,
    `pool: V ${vKb} KiB | I ${iKb} KiB`,
    `remesh p50: ${remeshP50.toFixed(3)} ms`,
  ].join('\n');
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
