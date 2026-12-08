// Workbench for render-core: the real render worker with the debug grid, a fake sim moving
// the camera, look from the mouse (pointer lock) applied in the render worker (T3), and
// frame stats from the obs histograms.
//
// URL parameters:
//   speed=30        camera speed along the ring, m/s (try 1e6 to watch rebases)
//   h=12            camera height above the datum, m
//   still=1         camera does not move (for GPU timing)
//   ring=great      a great ring (9.6e11 m round) instead of a 1,000 km radius one
//   start=0.999999  where round the ring to start, 0..1 (watch the seam at s = 0)
//   telemetry=0     do not send to the collector
import {
  emptyInputState,
  INPUT_SNAPSHOT_BYTES,
  LOOK_PITCH_LIMIT_RAD,
  LOOK_RAD_PER_PX,
  OBS_ENDPOINT,
  type ObsRecord,
  PROTOCOL_VERSION,
  parseFlags,
  SIM_TICK_MS,
  TILE_BASE_M,
  VIEW_SNAPSHOT_BYTES,
  writeInput,
} from '@arcward/core';
import { initObs, startHub } from '@arcward/obs';
import { createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { debugRing } from '../src/debug/ring.ts';
import { FakeView } from '../src/frame/testing.ts';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => {
  const v = Number(q.get(k));
  return q.has(k) && Number.isFinite(v) ? v : d;
};
const flags = new Set(parseFlags(location.search));
flags.add('debug-grid');
const ring = q.get('ring') === 'great' ? debugRing(9.6e11) : debugRing();
const speed = q.get('still') === '1' ? 0 : num('speed', 30);
const camH = num('h', 12);

// --- obs: this page is the hub; a sink keeps the latest summaries for the stats panel ---
initObs({ thread: 'main', dev: true });
const latest = new Map<string, ObsRecord & { k: 'hist' }>();
const errors: string[] = [];
const hub = startHub({
  endpoint: OBS_ENDPOINT,
  ctx: {
    build: 'workbench',
    gen: ring.gen,
    address: 'seed:workbench',
    quality: 'high',
    gpu: '?',
    session: crypto.randomUUID(),
  },
  ports: [],
  flushMs: 10000,
  telemetry: q.get('telemetry') !== '0',
  observePage: true,
});
hub.addSink({
  name: 'workbench',
  write(records) {
    for (const r of records) {
      if (r.k === 'hist') latest.set(r.n, r);
      else if (r.k === 'error') errors.push(r.msg);
      else if (r.k === 'event' && r.n === 'gpu' && r.d)
        hub.setContext({ gpu: String(r.d.description || r.d.vendor || '?') });
    }
  },
});

// --- canvas and worker ---
const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const offscreen = canvas.transferControlToOffscreen();
const worker = new Worker(new URL('./core.worker.ts', import.meta.url), { type: 'module' });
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
    quality: 'high',
    flags: [...flags],
    dpr: devicePixelRatio,
    snapshots: {
      view: viewBuf.shared ? (viewBuf.buffer as SharedArrayBuffer) : null,
      input: inputBuf.shared ? (inputBuf.buffer as SharedArrayBuffer) : null,
    },
    worldgen: [],
    snapshotPort: snapChannel.port2,
    obs: obsChannel.port2,
  },
  [offscreen, snapChannel.port2, obsChannel.port2],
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

// --- fake sim: writes the view snapshot at 60 Hz, as sim-core will ---
const view = new FakeView(viewBuf.buffer);
const viewWriter = new SnapshotWriter(viewBuf.buffer, { name: 'view', ports: [snapChannel.port1] });
const input = emptyInputState();
const inputWriter = new SnapshotWriter(inputBuf.buffer, { name: 'input', ports: [worker] });
const tiles = ring.circumferenceM / TILE_BASE_M;
let absS = num('start', 0) * ring.circumferenceM;
let yaw = 0;
let pitch = -0.25;
let t = 0;
view.set(
  {
    ts0: Math.floor(absS / TILE_BASE_M) % tiles,
    s: absS % TILE_BASE_M,
    h: camH,
    pitch,
    fovRad: 1.2,
  },
  true,
);
setInterval(() => {
  t += SIM_TICK_MS / 1000;
  // Fold the look input in, as sim does, and record how much was consumed.
  yaw += (input.lookAccumX - view.state.lookConsumedX) * LOOK_RAD_PER_PX;
  pitch -= (input.lookAccumY - view.state.lookConsumedY) * LOOK_RAD_PER_PX;
  pitch = Math.max(-LOOK_PITCH_LIMIT_RAD, Math.min(LOOK_PITCH_LIMIT_RAD, pitch));
  absS = (absS + speed * Math.cos(yaw) * (SIM_TICK_MS / 1000)) % ring.circumferenceM;
  if (absS < 0) absS += ring.circumferenceM;
  const ts0 = Math.floor(absS / TILE_BASE_M);
  view.set({
    ts0,
    s: absS - ts0 * TILE_BASE_M,
    // Still: no drift at all, so GPU timing samples one view.
    u: speed === 0 ? 0 : 20 * Math.sin(t * 0.2),
    h: speed === 0 ? camH : camH + 2 * Math.sin(t * 0.5),
    yaw,
    pitch,
    timeS: t,
    lookConsumedX: input.lookAccumX,
    lookConsumedY: input.lookAccumY,
  });
  viewWriter.publish();
}, SIM_TICK_MS);

// --- input: pointer lock, look totals written straight away (render applies them, T3) ---
canvas.addEventListener('click', () => canvas.requestPointerLock());
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  input.lookAccumX += e.movementX;
  input.lookAccumY += e.movementY;
  input.timeMs = performance.now();
  inputWriter.write(writeInput, input);
});

// --- stats panel and bench hooks ---
const panel = document.querySelector('#stats') as HTMLElement;
let stats: {
  frames: number;
  recoveries: number;
  rebases: number;
  passes: string[];
  lastCpuMs: number;
  hasDevice: boolean;
} | null = null;
let lastFrames = 0;
let fps = 0;
const status: string[] = [];
worker.addEventListener('message', (e) => {
  const m = e.data as { type: string; [k: string]: unknown };
  if (m.type === 'wb:stats') {
    const s = m as unknown as NonNullable<typeof stats>;
    fps = s.frames - lastFrames;
    lastFrames = s.frames;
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
    : `${n.padEnd(18)} (waiting: summaries every 5 s)`;
};
setInterval(() => {
  const names = [...latest.keys()]
    .filter((n) => n.startsWith('render.') || n.startsWith('gpu.'))
    .sort();
  panel.textContent = [
    `${fps} fps   ${canvas.width}x${canvas.height}   passes: ${stats?.passes.join(', ') ?? '-'}`,
    `rebases ${stats?.rebases ?? 0}   device recoveries ${stats?.recoveries ?? 0}   ${status.join('   ')}`,
    `click to look (pointer lock)   ?speed=${speed} ?ring=${q.get('ring') ?? 'orbital'}`,
    '',
    ...(names.length ? names.map(row) : [row('render.frame')]),
    ...(errors.length ? ['', `errors (${errors.length}):`, ...errors.slice(-5)] : []),
  ].join('\n');
}, 500);

// For tools/bench/gpu-checks/render-core.ts.
Object.assign(globalThis, {
  __wb: {
    stats: () => ({
      fps,
      stats,
      status: [...status],
      errors: [...errors],
      hists: Object.fromEntries(latest),
    }),
    loseDevice: () => worker.postMessage({ type: 'wb:loseDevice' }),
  },
});
