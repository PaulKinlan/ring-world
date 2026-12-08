// Standalone workbench for render-trees (packages/render/workbench/trees.html):
// runs SkyPass + TerrainPass + TreePass + AtmospherePass in a worker wired to synthetic worldgen
// workers serving genTile, genPlants, and genTreeMesh, with camera stops at 10 m, 200 m, 1 km,
// and 2 km up, two presets (orbital redwold / great frost), plate-shadow toggle, and `__wb` hooks
// for tools/bench/gpu-checks/render-trees.ts.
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
import { type TerrainPassStats, flag as terrainFlag } from '../terrain/pass.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { type TreePassStats, flag as treesFlag } from './pass.ts';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => {
  const v = Number(q.get(k));
  return q.has(k) && Number.isFinite(v) ? v : d;
};

type PresetId = 'orbital' | 'great';
function makeRing(preset: PresetId): RingSpec {
  if (preset === 'great') {
    return {
      ...debugRing(9.6e11),
      seed: 0x0047_5245_4154_4631n,
      ringClass: 'great',
      widthM: 1_600_000_000,
    };
  }
  return {
    ...debugRing(),
    seed: 0x004f_5242_4954_4631n,
    ringClass: 'orbital',
    widthM: 600_000,
  };
}

let preset: PresetId = q.get('preset') === 'great' ? 'great' : 'orbital';
let ring = makeRing(preset);
let quality: Quality = q.get('quality') === 'high' ? 'high' : 'low';
let autoWalk = q.get('walk') === '1';
let sunVis = num('sun', 1);
const still = q.get('still') === '1';
const hudVisible = q.get('hud') !== '0';
const workerCount = Math.max(1, Math.min(6, Math.round(num('workers', 2))));

const flags = new Set(parseFlags(location.search));
flags.add(terrainFlag);
flags.add(treesFlag);

// Pick a dry wooded valley anchor near ts0 = 12, u = 0 so every stop overlooks broad forested ground.
function defaultAnchor(): { ts0: number; s: number; u: number } {
  return { ts0: 12, s: 24, u: 32 };
}

initObs({ thread: 'main', dev: true });
const latest = new Map<string, ObsRecord & { k: 'hist' }>();
const errors: string[] = [];
const hub = startHub({
  endpoint: OBS_ENDPOINT,
  ctx: {
    build: 'workbench',
    gen: ring.gen,
    address: `seed:trees-${preset}`,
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
  name: 'trees-workbench',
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

const genPorts: MessagePort[] = [];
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
  genPorts.push(jobCh.port1);
}

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const offscreen = canvas.transferControlToOffscreen();
const worker = new Worker(new URL('./workbench.worker.ts', import.meta.url), { type: 'module' });
const obsCh = new MessageChannel();
hub.addPort(obsCh.port1);
const snapCh = new MessageChannel();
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
    worldgen: genPorts,
    snapshotPort: snapCh.port2,
    obs: obsCh.port2,
  },
  [offscreen, snapCh.port2, obsCh.port2, ...genPorts],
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
if (sunVis !== 1) worker.postMessage({ type: 'wb:setSunVis', sunVis });

const view = new FakeView(viewBuf.buffer);
const viewWriter = new SnapshotWriter(viewBuf.buffer, { name: 'view', ports: [snapCh.port1] });
const input = emptyInputState();
const inputWriter = new SnapshotWriter(inputBuf.buffer, { name: 'input', ports: [worker] });

const anchor = defaultAnchor();
let ts0 = anchor.ts0;
let sOffset = anchor.s;
let camU = anchor.u;
let altAboveGround = num('h', 10);
let yaw = num('yaw', 0.28);
let pitch = num('pitch', -0.06);
let simTime = 0;
let walkClock = 0;
let flySpeed = 24;
let manualOverride = false;
let cameraRev = 0;
const keys = new Set<string>();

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
  view.set(
    {
      ts0,
      s: sOffset,
      u: camU,
      h: currentGroundH() + altAboveGround,
      yaw,
      pitch,
      fovRad: 1.15,
      timeS: simTime,
      lookConsumedX: input.lookAccumX,
      lookConsumedY: input.lookAccumY,
    },
    jump,
  );
  viewWriter.publish();
}

publishView(true);

setInterval(() => {
  const dt = SIM_TICK_MS / 1000;
  simTime += dt;
  yaw += (input.lookAccumX - view.state.lookConsumedX) * LOOK_RAD_PER_PX;
  pitch -= (input.lookAccumY - view.state.lookConsumedY) * LOOK_RAD_PER_PX;
  pitch = Math.max(-LOOK_PITCH_LIMIT_RAD, Math.min(LOOK_PITCH_LIMIT_RAD, pitch));

  if (!still) {
    if (!manualOverride && autoWalk) {
      walkClock += dt;
      // Cruise steadily through the forest canopy transition bands with gentle height undulation.
      sOffset += 16 * dt;
      yaw = 0.28 + 0.16 * Math.sin(walkClock * 0.35);
      altAboveGround = 8 + 30 * (0.5 - 0.5 * Math.cos(walkClock * 0.4));
      pitch = -0.08 - (altAboveGround / 38) * 0.14;
    } else if (keys.size > 0) {
      const fwd = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const strafe = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      const vert = (keys.has('KeyE') || keys.has('Space') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
      const sp = flySpeed * (keys.has('ShiftLeft') ? 6 : 1) * dt;
      sOffset += (fwd * Math.cos(yaw) - strafe * Math.sin(yaw)) * sp;
      camU += (fwd * Math.sin(yaw) + strafe * Math.cos(yaw)) * sp;
      altAboveGround = Math.max(1.7, altAboveGround + vert * sp);
    }
  }
  publishView(false);
}, SIM_TICK_MS);

const panel = document.querySelector('#stats') as HTMLElement;
const controls = document.querySelector('#controls') as HTMLElement;
const setHud = (visible: boolean) => {
  panel.style.display = visible ? 'block' : 'none';
  controls.style.display = visible ? 'flex' : 'none';
};
setHud(hudVisible);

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
    flySpeed = Math.max(2, Math.min(2000, flySpeed * 1.15 ** -Math.sign(e.deltaY)));
  },
  { passive: true },
);

const btnWalk = document.querySelector('#btn-walk') as HTMLButtonElement;
const btnQuality = document.querySelector('#btn-quality') as HTMLButtonElement;
const btnPreset = document.querySelector('#btn-preset') as HTMLButtonElement;
const btnSun = document.querySelector('#btn-sun') as HTMLButtonElement;

const syncButtons = () => {
  btnWalk.textContent = autoWalk ? 'Stop Walk' : 'Walk Forest';
  btnQuality.textContent = `Quality: ${quality}`;
  btnPreset.textContent = `Preset: ${preset}`;
  btnSun.textContent = sunVis > 0.5 ? 'Light: noon' : 'Light: plate shadow';
};
syncButtons();

function setCamera(p: {
  ts0?: number;
  s?: number;
  u?: number;
  altAboveGround?: number;
  yaw?: number;
  pitch?: number;
}): number {
  manualOverride = true;
  autoWalk = false;
  if (p.ts0 !== undefined) ts0 = p.ts0;
  if (p.s !== undefined) sOffset = p.s;
  if (p.u !== undefined) camU = p.u;
  if (p.altAboveGround !== undefined) altAboveGround = p.altAboveGround;
  if (p.yaw !== undefined) yaw = p.yaw;
  if (p.pitch !== undefined) pitch = p.pitch;
  publishView(true);
  const rev = ++cameraRev;
  worker.postMessage({ type: 'wb:syncCamera', rev, viewTick: view.state.tick });
  syncButtons();
  return rev;
}

btnWalk.addEventListener('click', () => {
  autoWalk = !autoWalk;
  manualOverride = false;
  syncButtons();
});
btnQuality.addEventListener('click', () => {
  quality = quality === 'low' ? 'high' : 'low';
  worker.postMessage({ v: PROTOCOL_VERSION, type: 'setQuality', quality });
  hub.setContext({ quality });
  syncButtons();
});
btnPreset.addEventListener('click', () => {
  preset = preset === 'orbital' ? 'great' : 'orbital';
  ring = makeRing(preset);
  worker.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: ring });
  publishView(true);
  syncButtons();
});
btnSun.addEventListener('click', () => {
  sunVis = sunVis > 0.5 ? 0.18 : 1.0;
  worker.postMessage({ type: 'wb:setSunVis', sunVis });
  syncButtons();
});
document
  .querySelector('#btn-10m')
  ?.addEventListener('click', () =>
    setCamera({ ...anchor, altAboveGround: 6, yaw: 0.28, pitch: 0.04 }),
  );
document
  .querySelector('#btn-200m')
  ?.addEventListener('click', () =>
    setCamera({ ...anchor, altAboveGround: 65, yaw: 0.28, pitch: -0.26 }),
  );
document
  .querySelector('#btn-1km')
  ?.addEventListener('click', () =>
    setCamera({ ...anchor, altAboveGround: 320, yaw: 0.28, pitch: -0.34 }),
  );
document
  .querySelector('#btn-2km')
  ?.addEventListener('click', () =>
    setCamera({ ...anchor, altAboveGround: 2000, yaw: 0.28, pitch: -1.05 }),
  );

interface WorkerStats {
  frames: number;
  recoveries: number;
  rebases: number;
  passes: string[];
  lastCpuMs: number;
  hasDevice: boolean;
  ackedCameraRev: number;
  terrain: TerrainPassStats | null;
  trees: TreePassStats | null;
}

let stats: WorkerStats | null = null;
let lastFrames = 0;
let lastFpsT = performance.now();
let fps = 0;
const status: string[] = [];

worker.addEventListener('message', (e) => {
  const m = e.data as { type: string; ms?: number; reason?: string };
  if (m.type === 'wb:stats') {
    const s = m as unknown as WorkerStats;
    const now = performance.now();
    const dt = Math.max(0.1, (now - lastFpsT) / 1000);
    fps = Math.round((s.frames - lastFrames) / dt);
    lastFrames = s.frames;
    lastFpsT = now;
    stats = s;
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
    : `${n.padEnd(18)} (waiting: 5 s window)`;
};

setInterval(() => {
  if (!hudVisible) return;
  const names = [...latest.keys()]
    .filter((n) => n.startsWith('render.') || n.startsWith('gpu.'))
    .sort();
  const tr = stats?.trees;
  const treeLine = tr
    ? `trees sel=${tr.selectedTiles} vis=${tr.visibleTiles} res=${tr.residentTiles}/${tr.cacheCapacity} chunks=${tr.activeChunks} meshes=${tr.loadedVariants} imp=${tr.bakedVariants} (bakeQ=${tr.pendingBakeViews}) max=${tr.maxDistM} m`
    : 'trees: initializing…';
  panel.textContent = [
    `${fps} fps   ${canvas.width}x${canvas.height}   quality=${quality}   preset=${preset}   alt=${altAboveGround.toFixed(1)} m   sun=${sunVis.toFixed(2)}`,
    treeLine,
    `workers=${workerCount}   ${status.join('   ')}`,
    'click to look, WASD/Q/E to move, wheel for speed',
    '',
    ...(names.length ? names.map(row) : [row('render.frame')]),
    ...(errors.length ? ['', `errors (${errors.length}):`, ...errors.slice(-5)] : []),
  ].join('\n');
}, 400);

Object.assign(globalThis, {
  __wb: {
    stats: () => ({
      fps,
      stats,
      status: [...status],
      errors: [...errors],
      hists: Object.fromEntries(latest),
      preset,
      quality,
      sunVis,
    }),
    setCamera,
    setAutoWalk: (on: boolean) => {
      manualOverride = !on;
      autoWalk = on;
      walkClock = 0;
      syncButtons();
    },
    setQuality: (next: Quality) => {
      quality = next;
      latest.clear();
      worker.postMessage({ v: PROTOCOL_VERSION, type: 'setQuality', quality });
      syncButtons();
    },
    setPreset: (next: PresetId) => {
      preset = next;
      ring = makeRing(preset);
      worker.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: ring });
      publishView(true);
      const rev = ++cameraRev;
      worker.postMessage({ type: 'wb:syncCamera', rev, viewTick: view.state.tick });
      syncButtons();
      return rev;
    },
    setSunVis: (v: number) => {
      sunVis = v;
      worker.postMessage({ type: 'wb:setSunVis', sunVis });
      syncButtons();
    },
    setWind: (v: number) => {
      worker.postMessage({ type: 'wb:setWind', wind: v });
    },
    setHud,
  },
});
