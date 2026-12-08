// Standalone interactive workbench for M2 smooth edited terrain-volume meshing (`workbench/digging.html`).
import { CIRC_QUANTUM_M, type Quality, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { DiggingPass } from './pass.ts';
import { DIG_FLAG } from './types.ts';

const params = new URLSearchParams(location.search);
const canvas = document.getElementById('c') as HTMLCanvasElement;
const statsEl = document.getElementById('stats') as HTMLPreElement;
const controlsEl = document.getElementById('controls') as HTMLDivElement;
const sceneSel = document.getElementById('scene') as HTMLSelectElement;
const lodToggle = document.getElementById('lod1') as HTMLInputElement;
const foundationToggle = document.getElementById('foundation') as HTMLInputElement;
const seamGridToggle = document.getElementById('seamGrid') as HTMLInputElement;
const carveBtn = document.getElementById('carve') as HTMLButtonElement;
const fillBtn = document.getElementById('fill') as HTMLButtonElement;
const flattenBtn = document.getElementById('flatten') as HTMLButtonElement;
const resetBtn = document.getElementById('reset') as HTMLButtonElement;

if (params.get('hud') === '0') {
  statsEl.style.display = 'none';
  controlsEl.style.display = 'none';
}

const SPAN = 16;
// 2-voxel apron supports seamless native (`subsample: 1`) and half-resolution (`subsample: 2`) meshing.
const PAD = 2;
const SIZE = SPAN + 2 * PAD;
const TOTAL = SIZE * SIZE * SIZE;
const FOUNDATION_ID = 5;

type SceneMode = 'flat' | 'slope' | 'cliff' | 'tunnel' | 'stress64';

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
let activeRing: RingSpec = debugRing();
let useSeamWrap = false;
let yaw = 0.72;
let pitch = -0.58;
let radius = 24;
let centerS = 8;
let centerU = 8;
let centerH = 6.5;
let uncapturedErrors = 0;

function makeGreatRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = CIRC_QUANTUM_M * 3_662_109;
  return {
    ...base,
    name: 'great-dig-wb',
    ringClass: 'great',
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
  };
}

function baseHeight(scene: SceneMode, ws: number, wu: number): number {
  if (scene === 'slope') return 7 + 0.28 * ws + 0.14 * Math.sin(wu * 0.25);
  if (scene === 'cliff') return 6 + 6 / (1 + Math.exp(-(ws - 9) * 0.85));
  if (scene === 'tunnel') return 12.2 + 0.35 * Math.sin(ws * 0.2) * Math.cos(wu * 0.2);
  return 10.2 + 0.55 * Math.sin(ws * 0.22) * Math.cos(wu * 0.22);
}

function chunkOrigin(cs: number, cu: number) {
  const tilesAround0 = activeRing.circumferenceM / TILE_BASE_M;
  if (useSeamWrap && cs === 0) {
    return { ts0: tilesAround0 - 1, s: TILE_BASE_M - SPAN, u: cu * SPAN, h: 0 };
  }
  const offsetCs = useSeamWrap ? cs - 1 : cs;
  return { ts0: 0, s: offsetCs * SPAN, u: cu * SPAN, h: 0 };
}

function enqueue(c: ChunkData): void {
  pass.enqueueDensityChunk(c.key, chunkOrigin(c.cs, c.cu), {
    size: SIZE,
    pad: PAD,
    voxelSizeM: 1,
    subsample: lodToggle.checked ? 2 : 1,
    sdf: c.sdf,
    material: c.material,
    foundationMaterialId: foundationToggle.checked ? FOUNDATION_ID : undefined,
  });
}

function carveSphereRaw(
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
    if (
      s0 + r < ox - PAD ||
      s0 - r > ox + SPAN + PAD ||
      u0 + r < oy - PAD ||
      u0 - r > oy + SPAN + PAD
    ) {
      continue;
    }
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
  }
}

function stampSphere(
  kind: 'dig' | 'fill' | 'flatten',
  s0: number,
  u0: number,
  h0: number,
  r: number,
): void {
  carveSphereRaw(kind, s0, u0, h0, r);
  for (const c of chunks.values()) enqueue(c);
}

function buildScene(overrideMode?: SceneMode): void {
  const mode = (overrideMode ?? (sceneSel.value as SceneMode)) || 'flat';
  sceneSel.value = mode === 'tunnel' ? 'cliff' : mode;
  chunks.clear();
  pass.clearChunks();
  const grid = mode === 'stress64' ? 8 : 2;
  centerS = grid * SPAN * 0.5;
  centerU = grid * SPAN * 0.5;
  centerH = mode === 'tunnel' ? 6.2 : 6.4;
  radius = mode === 'stress64' ? 88 : 26;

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
            material[idx] = h <= 3.6 ? FOUNDATION_ID : h >= gh - 1.6 ? 2 : 3;
          }
        }
      }
      chunks.set(`${cs},${cu},0`, { key: `${cs},${cu},0`, cs, cu, sdf, material });
    }
  }

  if (mode === 'stress64') {
    for (let cu = 0; cu < grid; cu++) {
      for (let cs = 0; cs < grid; cs++) {
        carveSphereRaw('dig', cs * SPAN + 8, cu * SPAN + 8, 9.6, 5.4);
        if ((cs + cu) % 2 === 0) {
          carveSphereRaw('dig', cs * SPAN + 8, cu * SPAN + 8, 4.6, 3.6);
        }
      }
    }
  } else if (mode === 'tunnel') {
    // Open courtyard leading into a wide arched horizontal tunnel exposing the dark foundation floor.
    carveSphereRaw('dig', 7, 16, 8.6, 6.8);
    for (let s = 10; s <= 28; s += 2.2) {
      carveSphereRaw('dig', s, 16, 6.2, 3.9);
    }
    carveSphereRaw('dig', 28, 16, 9.5, 5.2);
  } else {
    // Stepped quarry crater spanning the 2x2 chunk seam down to the unbreakable foundation floor, plus an overhang alcove.
    carveSphereRaw('dig', 16, 16, 10.6, 7.6);
    carveSphereRaw('dig', 16, 16, 5.4, 5.2);
    carveSphereRaw('dig', 21.5, 16, 5.8, 3.8);
  }

  for (const c of chunks.values()) enqueue(c);
}

function updateView(): void {
  const fx = Math.cos(pitch) * Math.cos(yaw);
  const fy = Math.cos(pitch) * Math.sin(yaw);
  const fz = Math.sin(pitch);
  const rawS = centerS - fx * radius;
  const tilesAround0 = activeRing.circumferenceM / TILE_BASE_M;
  const shiftedS = useSeamWrap ? rawS - SPAN : rawS;
  const pos =
    shiftedS < 0 ? { ts0: tilesAround0 - 1, s: TILE_BASE_M + shiftedS } : { ts0: 0, s: shiftedS };
  view.set(
    {
      ts0: pos.ts0,
      s: pos.s,
      u: centerU - fy * radius,
      h: centerH - fz * radius,
      yaw,
      pitch,
      fovRad: 0.92,
    },
    true,
  );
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
  radius = Math.max(4, Math.min(200, radius * (e.deltaY > 0 ? 1.1 : 0.91)));
});

let brushAngle = 0;
const applyDemoStamp = (kind: 'dig' | 'fill' | 'flatten') => {
  brushAngle += 1.1;
  stampSphere(
    kind,
    centerS + Math.cos(brushAngle) * 4.5,
    centerU + Math.sin(brushAngle) * 4.5,
    kind === 'fill' ? 7.5 : 6.0,
    3.6,
  );
};
carveBtn.addEventListener('click', () => applyDemoStamp('dig'));
fillBtn.addEventListener('click', () => applyDemoStamp('fill'));
flattenBtn.addEventListener('click', () => applyDemoStamp('flatten'));
resetBtn.addEventListener('click', () => buildScene());
sceneSel.addEventListener('change', () => buildScene());
lodToggle.addEventListener('change', () => {
  for (const c of chunks.values()) enqueue(c);
});
foundationToggle.addEventListener('change', () => {
  for (const c of chunks.values()) enqueue(c);
});
seamGridToggle.addEventListener('change', () => {
  pass.setDebugSeamOverlay(seamGridToggle.checked);
});

const renderer = new Renderer({
  canvas,
  flags: new Set([DIG_FLAG]),
  quality: 'high',
  readable: params.get('bench') === '1',
  passes: [{ id: 'digging', module: { default: () => pass } }],
  view,
  input: null,
  onDevice(gpu) {
    gpu.device.addEventListener('uncapturederror', () => {
      uncapturedErrors += 1;
    });
  },
});

// Warm angled star direction so concave walls, overhangs and dark smooth foundation highlights read clearly.
renderer.uniforms.lightFill = (_ring, v, sunDir, sunColor, light, time) => {
  const lx = -0.35;
  const ly = 0.62;
  const lz = 0.702;
  const inv = 1 / Math.hypot(lx, ly, lz);
  sunDir[0] = lx * inv;
  sunDir[1] = ly * inv;
  sunDir[2] = lz * inv;
  sunDir[3] = 1;
  sunColor[0] = 1.5;
  sunColor[1] = 1.4;
  sunColor[2] = 1.24;
  sunColor[3] = 0.005;
  light.fill(0);
  time[0] = v.timeS;
  time[1] = 0.42;
  time[3] = 1.0;
};

await renderer.start();
renderer.setRing(activeRing);
buildScene();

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

interface DigBenchOpts {
  scene?: SceneMode;
  quality?: Quality;
  width?: number;
  height?: number;
  yaw?: number;
  pitch?: number;
  radius?: number;
  center?: [number, number, number];
  foundation?: boolean;
  seamGrid?: boolean;
  lod1?: boolean;
  greatRingSeam?: boolean;
}

(globalThis as { __digBench?: unknown }).__digBench = {
  setState(opts: DigBenchOpts) {
    let rebuild = false;
    if (opts.greatRingSeam !== undefined && opts.greatRingSeam !== useSeamWrap) {
      useSeamWrap = opts.greatRingSeam;
      activeRing = useSeamWrap ? makeGreatRing() : debugRing();
      renderer.setRing(activeRing);
      rebuild = true;
    }
    if (opts.quality !== undefined) renderer.setQuality(opts.quality);
    if (opts.width !== undefined && opts.height !== undefined) resize(opts.width, opts.height);
    if (opts.foundation !== undefined) foundationToggle.checked = opts.foundation;
    if (opts.seamGrid !== undefined) {
      seamGridToggle.checked = opts.seamGrid;
      pass.setDebugSeamOverlay(opts.seamGrid);
    }
    if (opts.lod1 !== undefined) lodToggle.checked = opts.lod1;
    if (opts.scene !== undefined || rebuild) {
      buildScene(opts.scene);
    } else if (opts.foundation !== undefined || opts.lod1 !== undefined) {
      for (const c of chunks.values()) enqueue(c);
    }
    if (opts.yaw !== undefined) yaw = opts.yaw;
    if (opts.pitch !== undefined) pitch = opts.pitch;
    if (opts.radius !== undefined) radius = opts.radius;
    if (opts.center !== undefined) {
      centerS = opts.center[0];
      centerU = opts.center[1];
      centerH = opts.center[2];
    }
    updateView();
  },
  flushAll() {
    updateView();
    let guard = 0;
    while (pass.stats.pendingUploads > 0 && guard++ < 64) {
      renderer.frame();
    }
    renderer.frame();
  },
  clearHists() {
    obs.hist('gpu.digging').reset();
    obs.hist('render.frame').reset();
    obs.hist('render.encode').reset();
    obs.hist('digging.remesh.ms').reset();
  },
  stats() {
    return {
      pass: pass.stats,
      uncapturedErrors,
      gpuDigging: readHist('gpu.digging'),
      renderFrame: readHist('render.frame'),
      renderEncode: readHist('render.encode'),
      remeshMs: readHist('digging.remesh.ms'),
    };
  },
};

function tick(): void {
  updateView();
  renderer.frame();
  if (statsEl.style.display !== 'none') {
    const s = pass.stats;
    const remeshP50 = obs.hist('digging.remesh.ms').percentile(0.5);
    const gpuP95 = obs.hist('gpu.digging').percentile(0.95);
    const vKb = s.pool ? (s.pool.vertexBytesUsed / 1024).toFixed(1) : '0';
    const iKb = s.pool ? (s.pool.indexBytesUsed / 1024).toFixed(1) : '0';
    statsEl.textContent = [
      `chunks: ${s.drawnChunks}/${s.residentChunks} (pending ${s.pendingUploads})`,
      `uploads: ${s.totalUploads} (last ${s.lastFrameUploads})`,
      `pool: V ${vKb} KiB | I ${iKb} KiB`,
      `remesh p50: ${remeshP50.toFixed(3)} ms | gpu p95: ${gpuP95.toFixed(3)} ms`,
    ].join('\n');
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
