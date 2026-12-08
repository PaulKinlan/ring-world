// Standalone workbench for render-terrain (packages/render/workbench/terrain.html):
// wires the real render worker (TerrainPass + JobPool) to N synthetic worldgen workers,
// supports interactive free-fly + automated 2 m -> 50 km -> 2 m altitude fly path,
// and exposes `__wb` hooks for tools/bench/gpu-checks/render-terrain.ts.
//
// URL parameters:
//   quality=low|high   initial quality level (default: low)
//   ring=orbital|small|great   ring scale preset (default: orbital)
//   fly=1              run the 2 m -> 50 km -> 2 m fly path automatically
//   h=25               initial height above ground (m)
//   pitch=-0.35        initial camera pitch (rad)
//   still=1            hold camera still
//   workers=2          number of synthetic worldgen workers (default: 2)
//   telemetry=0        do not post to collector
import {
  emptyInputState,
  INPUT_SNAPSHOT_BYTES,
  LOOK_PITCH_LIMIT_RAD,
  LOOK_RAD_PER_PX,
  OBS_ENDPOINT,
  type ObsRecord,
  PROTOCOL_VERSION,
  parseFlags,
  type Quality,
  type RingSpec,
  SIM_TICK_MS,
  TILE_BASE_M,
  VIEW_SNAPSHOT_BYTES,
  writeInput,
} from '@arcward/core';
import { initObs, startHub } from '@arcward/obs';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { debugRing } from '../debug/ring.ts';
import { FakeView } from '../frame/testing.ts';
import type { DepthHeightSample } from './depth-probe.ts';
import { type TerrainPassStats, flag as terrainFlag } from './pass.ts';
import { syntheticHeightAt } from './synthetic.ts';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => {
  const v = Number(q.get(k));
  return q.has(k) && Number.isFinite(v) ? v : d;
};

type RingPreset = 'orbital' | 'small' | 'great';
function makeRing(preset: RingPreset): RingSpec {
  if (preset === 'great')
    return { ...debugRing(9.6e11), ringClass: 'great', widthM: 1_600_000_000 };
  if (preset === 'small')
    return { ...debugRing(2 * Math.PI * 5e6), ringClass: 'small', widthM: 320_000 };
  return { ...debugRing(), ringClass: 'orbital', widthM: 600_000 };
}

let ringPreset: RingPreset =
  q.get('ring') === 'great' ? 'great' : q.get('ring') === 'small' ? 'small' : 'orbital';
let ring = makeRing(ringPreset);
let quality: Quality = q.get('quality') === 'high' ? 'high' : 'low';
let autoFly = q.get('fly') === '1';
const still = q.get('still') === '1';
const workerCount = Math.max(1, Math.min(6, Math.round(num('workers', 2))));

const flags = new Set(parseFlags(location.search));
flags.add(terrainFlag);

// --- obs hub ---
initObs({ thread: 'main', dev: true });
const latest = new Map<string, ObsRecord & { k: 'hist' }>();
const errors: string[] = [];
const hub = startHub({
  endpoint: OBS_ENDPOINT,
  ctx: {
    build: 'workbench',
    gen: ring.gen,
    address: 'seed:terrain-workbench',
    quality,
    gpu: '?',
    session: crypto.randomUUID(),
  },
  ports: [],
  flushMs: 5000,
  telemetry: q.get('telemetry') !== '0',
  observePage: true,
});
hub.addSink({
  name: 'terrain-workbench',
  write(records) {
    for (const r of records) {
      if (r.k === 'hist') latest.set(r.n, r);
      else if (r.k === 'error') errors.push(r.msg);
      else if (r.k === 'event' && r.n === 'gpu' && r.d) {
        hub.setContext({ gpu: String(r.d.description || r.d.vendor || '?') });
      }
    }
  },
});

// --- synthetic worldgen workers ---
const genPortsForRender: MessagePort[] = [];
for (let i = 0; i < workerCount; i++) {
  const genWorker = new Worker(new URL('./synthetic.worker.ts', import.meta.url), {
    type: 'module',
  });
  const jobCh = new MessageChannel();
  const genObs = new MessageChannel();
  hub.addPort(genObs.port1);
  genWorker.postMessage(
    {
      v: PROTOCOL_VERSION,
      type: 'init',
      index: i,
      flags: [...flags],
      jobs: jobCh.port2,
      obs: genObs.port2,
    },
    [jobCh.port2, genObs.port2],
  );
  genPortsForRender.push(jobCh.port1);
}

// --- canvas and render worker ---
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const offscreen = canvas.transferControlToOffscreen();
const worker = new Worker(new URL('./workbench.worker.ts', import.meta.url), { type: 'module' });
const obsChannel = new MessageChannel();
hub.addPort(obsChannel.port1);
const snapChannel = new MessageChannel();
const viewBuf = createSnapshotBuffer(VIEW_SNAPSHOT_BYTES);
const inputBuf = createSnapshotBuffer(INPUT_SNAPSHOT_BYTES);

worker.postMessage(
  {
    v: PROTOCOL_VERSION,
    type: 'init',
    canvas: offscreen,
    quality,
    flags: [...flags],
    dpr: devicePixelRatio,
    snapshots: {
      view: viewBuf.shared ? (viewBuf.buffer as SharedArrayBuffer) : null,
      input: inputBuf.shared ? (inputBuf.buffer as SharedArrayBuffer) : null,
    },
    worldgen: genPortsForRender,
    snapshotPort: snapChannel.port2,
    obs: obsChannel.port2,
  },
  [offscreen, snapChannel.port2, obsChannel.port2, ...genPortsForRender],
);

const resize = () =>
  worker.postMessage({
    v: PROTOCOL_VERSION,
    type: 'resize',
    width: canvas.clientWidth,
    height: canvas.clientHeight,
    dpr: devicePixelRatio,
  });
new ResizeObserver(resize).observe(canvas);
resize();
worker.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: ring });

// --- camera / fly controller ---
const view = new FakeView(viewBuf.buffer);
const viewWriter = new SnapshotWriter(viewBuf.buffer, { name: 'view', ports: [snapChannel.port1] });
const input = emptyInputState();
const inputWriter = new SnapshotWriter(inputBuf.buffer, { name: 'input', ports: [worker] });

let ts0 = 12;
let sOffset = 16;
let camU = 0;
let altAboveGround = num('h', 25);
let yaw = 0.2;
let pitch = num('pitch', -0.45);
let simTime = 0;
let flyClock = 0;
const keys = new Set<string>();
let flySpeed = 40;
let manualCameraOverride = false;
let motionState: { vs: number; vu: number; vh: number; yawRate: number } | null = null;
let cameraRevision = 0;

function currentGroundH(): number {
  return syntheticHeightAt(ring, ts0, sOffset, camU);
}

function publishView(jump = false): void {
  const tiles0 = ring.circumferenceM / TILE_BASE_M;
  const carry = Math.floor(sOffset / TILE_BASE_M);
  if (carry !== 0) {
    ts0 = (((ts0 + carry) % tiles0) + tiles0) % tiles0;
    sOffset -= carry * TILE_BASE_M;
  }
  const h = currentGroundH() + altAboveGround;
  view.set(
    {
      ts0,
      s: sOffset,
      u: camU,
      h,
      yaw,
      pitch,
      fovRad: 1.2,
      timeS: simTime,
      lookConsumedX: input.lookAccumX,
      lookConsumedY: input.lookAccumY,
    },
    jump,
  );
  viewWriter.publish();
}

publishView(true);

// Log-scale fly path from 2 m to 50 km and back over 24 s.
const FLY_DURATION_S = 24;
function evalFlyAltitude(tSec: number): number {
  const phase = (tSec % FLY_DURATION_S) / FLY_DURATION_S; // 0..1
  const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2; // 0 -> 1 -> 0
  return 2 * (50_000 / 2) ** tri;
}

setInterval(() => {
  const dt = SIM_TICK_MS / 1000;
  simTime += dt;
  yaw += (input.lookAccumX - view.state.lookConsumedX) * LOOK_RAD_PER_PX;
  pitch -= (input.lookAccumY - view.state.lookConsumedY) * LOOK_RAD_PER_PX;
  pitch = Math.max(-LOOK_PITCH_LIMIT_RAD, Math.min(LOOK_PITCH_LIMIT_RAD, pitch));

  if (motionState) {
    sOffset += motionState.vs * dt;
    camU += motionState.vu * dt;
    altAboveGround = Math.max(1.5, altAboveGround + motionState.vh * dt);
    yaw += motionState.yawRate * dt;
  } else if (!manualCameraOverride && !still) {
    if (autoFly) {
      flyClock += dt;
      altAboveGround = evalFlyAltitude(flyClock);
      // Forward drift scales gently with altitude so LOD transitions exercise streaming.
      sOffset += Math.max(8, altAboveGround * 0.08) * dt;
      pitch = -0.55 - 0.25 * Math.min(1, Math.log10(Math.max(2, altAboveGround)) / 4.7);
    } else if (keys.size > 0) {
      const fwd = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const strafe = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      const vert = (keys.has('KeyE') || keys.has('Space') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
      const sp = flySpeed * (keys.has('ShiftLeft') ? 4 : 1) * dt;
      sOffset += (fwd * Math.cos(yaw) - strafe * Math.sin(yaw)) * sp;
      camU += (fwd * Math.sin(yaw) + strafe * Math.cos(yaw)) * sp;
      altAboveGround = Math.max(1.5, altAboveGround + vert * sp);
    }
  }
  publishView(false);
}, SIM_TICK_MS);

// --- input & buttons ---
canvas.addEventListener('click', () => canvas.requestPointerLock());
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  input.lookAccumX += e.movementX;
  input.lookAccumY += e.movementY;
  input.timeMs = performance.now();
  inputWriter.write(writeInput, input);
});
addEventListener('keydown', (e) => keys.add(e.code));
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener(
  'wheel',
  (e) => {
    flySpeed = Math.max(2, Math.min(50_000, flySpeed * 1.15 ** -Math.sign(e.deltaY)));
  },
  { passive: true },
);

const btnFly = document.querySelector('#btn-fly') as HTMLButtonElement;
const btnQuality = document.querySelector('#btn-quality') as HTMLButtonElement;
const btnRing = document.querySelector('#btn-ring') as HTMLButtonElement;

const syncButtons = () => {
  btnFly.textContent = autoFly ? 'Stop Fly' : 'Fly 2 m ↔ 50 km';
  btnQuality.textContent = `Quality: ${quality}`;
  btnRing.textContent = `Ring: ${ringPreset}`;
};
syncButtons();

btnFly.addEventListener('click', () => {
  autoFly = !autoFly;
  manualCameraOverride = false;
  syncButtons();
});
btnQuality.addEventListener('click', () => {
  quality = quality === 'low' ? 'high' : 'low';
  worker.postMessage({ v: PROTOCOL_VERSION, type: 'setQuality', quality });
  hub.setContext({ quality });
  syncButtons();
});
btnRing.addEventListener('click', () => {
  ringPreset = ringPreset === 'orbital' ? 'small' : ringPreset === 'small' ? 'great' : 'orbital';
  ring = makeRing(ringPreset);
  worker.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: ring });
  publishView(true);
  syncButtons();
});

// --- stats & bench hooks ---
const panel = document.querySelector('#stats') as HTMLElement;
interface WorkerStats {
  frames: number;
  recoveries: number;
  rebases: number;
  passes: string[];
  lastCpuMs: number;
  hasDevice: boolean;
  ackedCameraRev: number;
  terrain: TerrainPassStats | null;
}

let stats: WorkerStats | null = null;
let lastFrames = 0;
let lastFpsT = performance.now();
let fps = 0;
const status: string[] = [];

let nextProbeId = 1;
const probePending = new Map<
  number,
  { resolve(s: DepthHeightSample[]): void; reject(e: unknown): void }
>();

worker.addEventListener('message', (e) => {
  const m = e.data as {
    type: string;
    id?: number;
    samples?: DepthHeightSample[];
    error?: string;
    [k: string]: unknown;
  };
  if (m.type === 'wb:stats') {
    const s = m as unknown as WorkerStats;
    const now = performance.now();
    const dt = Math.max(0.1, (now - lastFpsT) / 1000);
    fps = Math.round((s.frames - lastFrames) / dt);
    lastFrames = s.frames;
    lastFpsT = now;
    stats = s;
  } else if (m.type === 'wb:probeDepthResult' && typeof m.id === 'number') {
    const p = probePending.get(m.id);
    probePending.delete(m.id);
    if (p) {
      if (m.error) p.reject(new Error(m.error));
      else p.resolve(m.samples ?? []);
    }
  } else if (m.type === 'ready' || m.type === 'firstFrame' || m.type === 'fatal') {
    status.push(
      `${m.type}${m.type === 'firstFrame' ? ` ${m.ms} ms` : m.type === 'fatal' ? `: ${m.reason}` : ''}`,
    );
  }
});

const row = (n: string) => {
  const h = latest.get(n);
  return h
    ? `${n.padEnd(18)} p50 ${h.p50.toFixed(2).padStart(6)}  p95 ${h.p95.toFixed(2).padStart(6)}  max ${h.max.toFixed(2).padStart(6)} ms`
    : `${n.padEnd(18)} (waiting: summaries every 5 s)`;
};

const renderPanel = () => {
  const names = [...latest.keys()]
    .filter((n) => n.startsWith('render.') || n.startsWith('gpu.'))
    .sort();
  const t = stats?.terrain;
  const terrainLine = t
    ? `tiles sel=${t.selectedTiles} draw=${t.drawnTiles} fb=${t.stream.fallbackDraws} miss=${t.stream.missingDraws} res=${t.residentTiles}/${t.cacheCapacity} rate=${t.tilesPerSecond.toFixed(1)}/s req->vis=${t.meanRequestToVisibleMs.toFixed(1)} ms`
    : 'terrain: initializing…';
  panel.textContent = [
    `${fps} fps   ${canvas.width}x${canvas.height}   quality=${quality}   ring=${ringPreset}   alt=${altAboveGround.toFixed(1)} m`,
    terrainLine,
    `rebases ${stats?.rebases ?? 0}   workers ${workerCount}   ${status.join('   ')}`,
    'click to look, WASD/Q/E to fly, wheel for speed',
    '',
    ...(names.length ? names.map(row) : [row('render.frame')]),
    ...(errors.length ? ['', `errors (${errors.length}):`, ...errors.slice(-5)] : []),
  ].join('\n');
};
setInterval(renderPanel, 400);

// Bench / GPU-check API for tools/bench/gpu-checks/render-terrain.ts.
Object.assign(globalThis, {
  __wb: {
    stats: () => ({
      fps,
      stats,
      status: [...status],
      errors: [...errors],
      hists: Object.fromEntries(latest),
      camera: { ts0, s: sOffset, u: camU, altAboveGround, yaw, pitch, groundH: currentGroundH() },
    }),
    setCamera: (p: {
      ts0?: number;
      s?: number;
      u?: number;
      altAboveGround?: number;
      yaw?: number;
      pitch?: number;
      jump?: boolean;
    }): number => {
      manualCameraOverride = true;
      autoFly = false;
      if (p.ts0 !== undefined) ts0 = p.ts0;
      if (p.s !== undefined) sOffset = p.s;
      if (p.u !== undefined) camU = p.u;
      if (p.altAboveGround !== undefined) altAboveGround = p.altAboveGround;
      if (p.yaw !== undefined) yaw = p.yaw;
      if (p.pitch !== undefined) pitch = p.pitch;
      publishView(p.jump ?? true);
      const rev = ++cameraRevision;
      worker.postMessage({ type: 'wb:syncCamera', rev, viewTick: view.state.tick });
      syncButtons();
      renderPanel();
      return rev;
    },
    setMotion: (m: { vs?: number; vu?: number; vh?: number; yawRate?: number } | null) => {
      motionState = m
        ? {
            vs: m.vs ?? 0,
            vu: m.vu ?? 0,
            vh: m.vh ?? 0,
            yawRate: m.yawRate ?? 0,
          }
        : null;
      if (motionState) {
        manualCameraOverride = true;
        autoFly = false;
        syncButtons();
      }
    },
    setAutoFly: (on: boolean) => {
      manualCameraOverride = false;
      motionState = null;
      autoFly = on;
      flyClock = 0;
      syncButtons();
    },
    setQuality: (next: Quality) => {
      quality = next;
      worker.postMessage({ v: PROTOCOL_VERSION, type: 'setQuality', quality });
      syncButtons();
    },
    probeDepth: (
      coords: [number, number][],
    ): Promise<(DepthHeightSample & { walkedH: number; errM: number })[]> => {
      const id = nextProbeId++;
      return new Promise((resolve, reject) => {
        probePending.set(id, {
          resolve: (samples) => {
            resolve(
              samples.map((s) => {
                const walkedH = syntheticHeightAt(ring, s.ts0, s.s, s.u);
                return { ...s, walkedH, errM: Math.abs(s.drawnH - walkedH) };
              }),
            );
          },
          reject,
        });
        worker.postMessage({ type: 'wb:probeDepth', id, coords });
      });
    },
  },
});
