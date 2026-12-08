// Interactive workbench for render-ground-cover (packages/render/workbench/groundcover.html).
// Walks gently through rolling meadow terrain, sandy shores, and rocky foothills with
// live sky, terrain, ground cover, and aerial perspective, plus `__wb` hooks for GPU checks.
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
import { timeForDayFraction } from '@arcward/light';
import { initObs, startHub } from '@arcward/obs';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { debugRing } from '../debug/ring.ts';
import { FakeView } from '../frame/testing.ts';
import { SKY_PRESETS, type SkyPresetId, skyPresetById } from '../sky/presets.ts';
import type { TerrainPassStats } from '../terrain/pass.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { type GroundCoverPassStats, flag as groundCoverFlag } from './pass.ts';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => {
  const v = Number(q.get(k));
  return q.has(k) && Number.isFinite(v) ? v : d;
};

let presetId: SkyPresetId = SKY_PRESETS.some((p) => p.id === q.get('preset'))
  ? (q.get('preset') as SkyPresetId)
  : 'orbital';
let ring: RingSpec = skyPresetById(presetId).spec;
if (!ring) ring = debugRing();

let quality: Quality = q.get('quality') === 'high' ? 'high' : 'low';
let autoWalk = q.get('walk') === '1';
let walkSpeedMps = num('speed', 4.5);
let groundCoverEnabled = q.get('cover') !== '0';
let provinceStyleId = q.get('province') ?? '';
let hudVisible = q.get('hud') !== '0';
let timeFrac = num('t', 0.44);
let windStrength = num('wind', 1.0);

const workerCount = Math.max(1, Math.min(4, Math.round(num('workers', 2))));
const flags = new Set(parseFlags(location.search));
flags.add(groundCoverFlag);

// --- obs hub ---
initObs({ thread: 'main', dev: true });
const latest = new Map<string, ObsRecord & { k: 'hist' }>();
const errors: string[] = [];
let gpuHistFlushes = 0;
let adapterText = '';
let timestamps = false;
const hub = startHub({
  endpoint: OBS_ENDPOINT,
  ctx: {
    build: 'workbench',
    gen: ring.gen,
    address: 'seed:groundcover-workbench',
    quality,
    gpu: '?',
    session: crypto.randomUUID(),
  },
  ports: [],
  flushMs: 5000,
  telemetry: q.get('telemetry') === '1',
  observePage: true,
});
hub.addSink({
  name: 'groundcover-workbench',
  write(records) {
    let sawGpuHist = false;
    for (const r of records) {
      if (r.k === 'hist') {
        latest.set(r.n, r);
        if (r.n === 'gpu.groundcover') sawGpuHist = true;
        if (r.n.startsWith('gpu.')) timestamps = true;
      } else if (r.k === 'error') {
        errors.push(r.msg);
      } else if (r.k === 'event' && r.n === 'gpu' && r.d) {
        const d = r.d as Record<string, unknown>;
        adapterText = `${d.vendor ?? ''} ${d.architecture ?? ''} ${d.description ?? ''}`.trim();
        hub.setContext({ gpu: adapterText || '?' });
      }
    }
    if (sawGpuHist) gpuHistFlushes += 1;
  },
});

// --- synthetic worldgen workers ---
const genPortsForRender: MessagePort[] = [];
for (let i = 0; i < workerCount; i++) {
  const genWorker = new Worker(new URL('../terrain/synthetic.worker.ts', import.meta.url), {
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
if (provinceStyleId) {
  worker.postMessage({ type: 'wb:setProvince', provinceStyleId });
}
worker.postMessage({ type: 'wb:setEnabled', enabled: groundCoverEnabled });
worker.postMessage({ type: 'wb:setWind', windStrength });

// --- camera & meadow walk controller ---
const view = new FakeView(viewBuf.buffer);
const viewWriter = new SnapshotWriter(viewBuf.buffer, { name: 'view', ports: [snapChannel.port1] });
const input = emptyInputState();
const inputWriter = new SnapshotWriter(inputBuf.buffer, { name: 'input', ports: [worker] });

// Start at rolling lush grassy hills & gentle shoreline visible in the distance.
let ts0 = 14;
let sOffset = 22;
let camU = 42;
let eyeHeightM = num('h', 1.75);
let yaw = num('yaw', 0.35);
let pitch = num('pitch', -0.22);
let windClockS = 0;
let manualCameraOverride = false;
let cameraRevision = 0;
const keys = new Set<string>();

function currentGroundH(): number {
  return syntheticHeightAt(ring, ts0, sOffset, camU);
}

function computeTimeS(): number {
  const absS = ts0 * TILE_BASE_M + sOffset;
  return timeForDayFraction(ring, absS, timeFrac) + windClockS;
}

function publishView(jump = false): void {
  const tiles0 = ring.circumferenceM / TILE_BASE_M;
  const carry = Math.floor(sOffset / TILE_BASE_M);
  if (carry !== 0) {
    ts0 = (((ts0 + carry) % tiles0) + tiles0) % tiles0;
    sOffset -= carry * TILE_BASE_M;
  }
  const h = currentGroundH() + eyeHeightM;
  view.set(
    {
      ts0,
      s: sOffset,
      u: camU,
      h,
      yaw,
      pitch,
      fovRad: 1.15,
      timeS: computeTimeS(),
      lookConsumedX: input.lookAccumX,
      lookConsumedY: input.lookAccumY,
    },
    jump,
  );
  viewWriter.publish();
}

function preloadHere(): void {
  worker.postMessage({ type: 'wb:preload', ts0, tu: Math.floor(camU / TILE_BASE_M) });
}

publishView(true);
preloadHere();

setInterval(() => {
  const dt = SIM_TICK_MS / 1000;
  windClockS += dt;
  yaw += (input.lookAccumX - view.state.lookConsumedX) * LOOK_RAD_PER_PX;
  pitch -= (input.lookAccumY - view.state.lookConsumedY) * LOOK_RAD_PER_PX;
  pitch = Math.max(-LOOK_PITCH_LIMIT_RAD, Math.min(LOOK_PITCH_LIMIT_RAD, pitch));

  if (!manualCameraOverride) {
    if (autoWalk && walkSpeedMps !== 0) {
      // Gentle meandering meadow stroll so grass turns across dunes, ridges, and wildflowers.
      sOffset += Math.cos(yaw) * walkSpeedMps * dt;
      camU += Math.sin(yaw) * walkSpeedMps * dt;
      yaw += 0.035 * Math.sin(windClockS * 0.25) * dt;
    } else if (keys.size > 0) {
      const fwd = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      const strafe = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
      const vert = (keys.has('KeyE') || keys.has('Space') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
      const sp = walkSpeedMps * (keys.has('ShiftLeft') ? 14 : 1) * dt;
      sOffset += (fwd * Math.cos(yaw) - strafe * Math.sin(yaw)) * sp;
      camU += (fwd * Math.sin(yaw) + strafe * Math.cos(yaw)) * sp;
      eyeHeightM = Math.max(0.6, eyeHeightM + vert * sp);
    }
  }
  publishView(false);
}, SIM_TICK_MS);

// --- input & UI ---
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

const hudEl = document.getElementById('hud') as HTMLElement;
const btnWalk = document.getElementById('btn-walk') as HTMLButtonElement;
const btnQuality = document.getElementById('btn-quality') as HTMLButtonElement;
const btnCover = document.getElementById('btn-cover') as HTMLButtonElement;
const btnSpeed = document.getElementById('btn-speed') as HTMLButtonElement;
const selProvince = document.getElementById('sel-province') as HTMLSelectElement;
const selTime = document.getElementById('sel-time') as HTMLSelectElement;

function syncUi(): void {
  hudEl.hidden = !hudVisible;
  btnWalk.textContent = autoWalk ? `Walking (${walkSpeedMps.toFixed(0)} m/s)` : 'Paused (WASD)';
  btnQuality.textContent = `Quality: ${quality}`;
  btnCover.textContent = `Cover: ${groundCoverEnabled ? 'on' : 'off'}`;
  btnSpeed.textContent =
    walkSpeedMps > 50
      ? `Fly (${walkSpeedMps.toFixed(0)} m/s)`
      : `Walk (${walkSpeedMps.toFixed(0)} m/s)`;
  selProvince.value = provinceStyleId;
}
syncUi();

btnWalk.addEventListener('click', () => {
  autoWalk = !autoWalk;
  manualCameraOverride = false;
  syncUi();
});
btnQuality.addEventListener('click', () => {
  quality = quality === 'low' ? 'high' : 'low';
  worker.postMessage({ v: PROTOCOL_VERSION, type: 'setQuality', quality });
  hub.setContext({ quality });
  syncUi();
});
btnCover.addEventListener('click', () => {
  groundCoverEnabled = !groundCoverEnabled;
  worker.postMessage({ type: 'wb:setEnabled', enabled: groundCoverEnabled });
  syncUi();
});
btnSpeed.addEventListener('click', () => {
  walkSpeedMps = walkSpeedMps <= 5 ? 25 : walkSpeedMps <= 30 ? 75 : 4.5;
  autoWalk = true;
  manualCameraOverride = false;
  syncUi();
});
selProvince.addEventListener('change', () => {
  provinceStyleId = selProvince.value;
  worker.postMessage({ type: 'wb:setProvince', provinceStyleId });
  syncUi();
});
selTime.addEventListener('change', () => {
  timeFrac = Number(selTime.value);
  publishView(true);
});

// --- stats & bench hooks ---
const panel = document.getElementById('stats') as HTMLElement;
interface WorkerStats {
  frames: number;
  recoveries: number;
  rebases: number;
  passes: string[];
  lastCpuMs: number;
  hasDevice: boolean;
  ackedCameraRev: number;
  groundCover: GroundCoverPassStats | null;
  terrain: TerrainPassStats | null;
}

let stats: WorkerStats | null = null;
let lastFrames = 0;
let lastFpsT = performance.now();
let fps = 0;
const status: string[] = [];
let ready = false;

worker.addEventListener('message', (e) => {
  const m = e.data as { type: string; [k: string]: unknown };
  if (m.type === 'wb:stats') {
    const s = m as unknown as WorkerStats;
    const now = performance.now();
    const dt = Math.max(0.1, (now - lastFpsT) / 1000);
    fps = Math.round((s.frames - lastFrames) / dt);
    lastFrames = s.frames;
    lastFpsT = now;
    stats = s;
  } else if (m.type === 'ready' || m.type === 'firstFrame' || m.type === 'fatal') {
    if (m.type === 'ready') ready = true;
    status.push(
      `${m.type}${m.type === 'firstFrame' ? ` ${m.ms} ms` : m.type === 'fatal' ? `: ${m.reason}` : ''}`,
    );
  }
});

const row = (n: string) => {
  const h = latest.get(n);
  return h
    ? `${n.padEnd(18)} p50 ${h.p50.toFixed(2).padStart(6)}  p95 ${h.p95.toFixed(2).padStart(6)}  max ${h.max.toFixed(2).padStart(6)} ms`
    : `${n.padEnd(18)} (waiting 5s window)`;
};

setInterval(() => {
  panel.hidden = !hudVisible;
  if (!hudVisible) return;
  const gc = stats?.groundCover;
  const gcLine = gc
    ? `cover=${gc.enabled ? 'on' : 'off'} range=${gc.maxRangeM}m cells=${gc.drawnCells} win=${gc.residentWindowTiles}/9 speed=${gc.speedMps.toFixed(1)}m/s`
    : 'cover: initializing…';
  const names = [...latest.keys()]
    .filter((n) => n.startsWith('gpu.') || n === 'render.frame')
    .sort();
  panel.textContent = [
    `${fps} fps   ${canvas.width}x${canvas.height}   quality=${quality}   eye=${eyeHeightM.toFixed(2)} m`,
    gcLine,
    adapterText ? `gpu=${adapterText}` : 'gpu=detecting…',
    '',
    ...(names.length ? names.map(row) : [row('gpu.groundcover')]),
    ...(errors.length ? ['', `errors (${errors.length}):`, ...errors.slice(-4)] : []),
  ].join('\n');
}, 350);

Object.assign(globalThis, {
  __wb: {
    stats: () => ({
      ready,
      fps,
      gpuHistFlushes,
      adapter: adapterText,
      timestamps,
      stats,
      status: [...status],
      errors: [...errors],
      hists: Object.fromEntries(latest),
      camera: {
        ts0,
        s: sOffset,
        u: camU,
        eyeHeightM,
        yaw,
        pitch,
        timeFrac,
        groundH: currentGroundH(),
      },
    }),
    setScene: (p: {
      preset?: SkyPresetId;
      ts0?: number;
      s?: number;
      u?: number;
      eyeHeightM?: number;
      yaw?: number;
      pitch?: number;
      timeFrac?: number;
      quality?: Quality;
      speedMps?: number;
      autoWalk?: boolean;
      enabled?: boolean;
      provinceStyleId?: string;
      windStrength?: number;
      hud?: boolean;
    }): number => {
      if (p.preset && p.preset !== presetId) {
        presetId = p.preset;
        ring = skyPresetById(presetId).spec;
        worker.postMessage({ v: PROTOCOL_VERSION, type: 'setRing', spec: ring });
      }
      if (p.ts0 !== undefined) ts0 = p.ts0;
      if (p.s !== undefined) sOffset = p.s;
      if (p.u !== undefined) camU = p.u;
      if (p.eyeHeightM !== undefined) eyeHeightM = p.eyeHeightM;
      if (p.yaw !== undefined) yaw = p.yaw;
      if (p.pitch !== undefined) pitch = p.pitch;
      if (p.timeFrac !== undefined) timeFrac = p.timeFrac;
      if (p.quality !== undefined) {
        quality = p.quality;
        worker.postMessage({ v: PROTOCOL_VERSION, type: 'setQuality', quality });
      }
      if (p.enabled !== undefined) {
        groundCoverEnabled = p.enabled;
        worker.postMessage({ type: 'wb:setEnabled', enabled: groundCoverEnabled });
      }
      if (p.provinceStyleId !== undefined) {
        provinceStyleId = p.provinceStyleId;
        worker.postMessage({ type: 'wb:setProvince', provinceStyleId });
      }
      if (p.windStrength !== undefined) {
        windStrength = p.windStrength;
        worker.postMessage({ type: 'wb:setWind', windStrength });
      }
      if (p.speedMps !== undefined) walkSpeedMps = p.speedMps;
      if (p.autoWalk !== undefined) {
        autoWalk = p.autoWalk;
        manualCameraOverride = !p.autoWalk;
      } else {
        manualCameraOverride = true;
        autoWalk = false;
      }
      if (p.hud !== undefined) hudVisible = p.hud;

      publishView(true);
      preloadHere();
      const rev = ++cameraRevision;
      worker.postMessage({ type: 'wb:syncCamera', rev, viewTick: view.state.tick });
      syncUi();
      return rev;
    },
  },
});
