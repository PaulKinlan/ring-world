// Workbench render worker: runs the real Renderer with TerrainPass wired to a real
// JobPool<GenJob, GenResult> over synthetic worldgen workers, plus DepthProbePass for
// drawn-ground vs heightAt verification in tools/bench/gpu-checks/render-terrain.ts.
import {
  type GenBroadcast,
  type GenJob,
  type GenResult,
  INPUT_SNAPSHOT_BYTES,
  isMessage,
  type MainToRender,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderToMain,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { initObs, installWorkerErrorHooks, obs } from '@arcward/obs';
import { JobPool, SnapshotReader } from '@arcward/transport';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { DepthProbePass } from './depth-probe.ts';
import { TerrainPass, flag as terrainFlag } from './pass.ts';

const scope = self as unknown as WorkerScope;

let renderer: Renderer | null = null;
let terrainPass: TerrainPass | null = null;
let depthProbe: DepthProbePass | null = null;
let pool: JobPool<GenJob, GenResult> | null = null;
let input: SnapshotReader | null = null;
let running = false;
let firstSent = false;
let requestedCameraRev = 0;
let requestedViewTick = 0;
let ackedCameraRev = 0;
let lastStatsPostMs = 0;
const early: MainToRender[] = [];

const post = (m: RenderToMain | Record<string, unknown>): void => scope.postMessage(m);
const raf =
  scope.requestAnimationFrame?.bind(scope) ??
  ((cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number);

function asShared(b: SharedArrayBuffer | null): SharedArrayBuffer | null {
  return b && typeof SharedArrayBuffer === 'function' && b instanceof SharedArrayBuffer ? b : null;
}

function postStats(r: Renderer): void {
  lastStatsPostMs = performance.now();
  post({
    type: 'wb:stats',
    frames: r.stats.frames,
    recoveries: r.stats.recoveries,
    rebases: r.stats.rebases,
    passes: r.stats.passes,
    lastCpuMs: r.stats.lastCpuMs,
    hasDevice: r.device !== null,
    ackedCameraRev,
    terrain: terrainPass?.stats ?? null,
  });
}

const tick = (t: number): void => {
  if (!renderer) return;
  try {
    renderer.frame(t);
  } catch (e) {
    obs.error(e, { kind: 'render.frame' });
  }
  if (!firstSent && renderer.firstFrameMs >= 0) {
    firstSent = true;
    post({ v: PROTOCOL_VERSION, type: 'firstFrame', ms: Math.round(renderer.firstFrameMs) });
  }
  // Acknowledge a camera revision only AFTER renderer.frame() has observed the matching view tick.
  let ackedNow = false;
  if (requestedCameraRev > ackedCameraRev && renderer.view.tick >= requestedViewTick) {
    ackedCameraRev = requestedCameraRev;
    ackedNow = true;
  }
  const ts = terrainPass?.stats;
  const streaming =
    !!ts &&
    (ts.stream.inFlight > 0 ||
      ts.stream.readyQueue > 0 ||
      ts.stream.fallbackDraws > 0 ||
      ts.stream.missingDraws > 0);
  const interval = streaming ? 50 : 500;
  if (ackedNow || performance.now() - lastStatsPostMs >= interval) {
    postStats(renderer);
  }
  raf(tick);
};

const apply = (m: MainToRender): void => {
  const r = renderer;
  if (!r) return;
  switch (m.type) {
    case 'resize':
      r.resize(m.width, m.height, m.dpr);
      break;
    case 'setRing': {
      const broadcast: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec: m.spec };
      pool?.broadcast(broadcast);
      r.setRing(m.spec);
      break;
    }
    case 'setQuality':
      r.setQuality(m.quality);
      break;
    case 'snapshot':
      if (m.name === 'input') input?.receive(m);
      break;
    case 'init':
      break;
  }
};

const init = async (m: RenderInit): Promise<void> => {
  initObs({ thread: 'render', port: m.obs, dev: import.meta.env.DEV });
  installWorkerErrorHooks(scope);
  const view = new SnapshotReader(asShared(m.snapshots.view), {
    name: 'view',
    bytes: VIEW_SNAPSHOT_BYTES,
  });
  view.listen(m.snapshotPort);
  input = new SnapshotReader(asShared(m.snapshots.input), {
    name: 'input',
    bytes: INPUT_SNAPSHOT_BYTES,
  });

  if (m.worldgen.length > 0) {
    pool = new JobPool<GenJob, GenResult>(m.worldgen, { maxInFlightPerWorker: 2 });
  }

  terrainPass = new TerrainPass({ pool, initialQuality: m.quality });
  depthProbe = new DepthProbePass();
  const passes: PassEntry[] = [
    { id: 'terrain', module: { default: () => terrainPass as TerrainPass, flag: terrainFlag } },
    { id: 'depth-probe', module: { default: () => depthProbe as DepthProbePass } },
  ];

  const r = new Renderer({
    canvas: m.canvas,
    flags: new Set([...m.flags, terrainFlag]),
    quality: m.quality,
    passes,
    readable: true,
    view,
    input,
    onFatal: (reason) => post({ v: PROTOCOL_VERSION, type: 'fatal', reason }),
  });

  // Raking directional sunlight so hills, ridges, and coasts show clear relief in the workbench.
  r.uniforms.lightFill = (ring, v, sunDir, sunColor, light, time) => {
    const inv = 1 / Math.hypot(0.76, 0.35, 0.54);
    sunDir[0] = 0.76 * inv;
    sunDir[1] = 0.35 * inv;
    sunDir[2] = 0.54 * inv;
    sunDir[3] = 1;
    const c = ring.star.colorRGB;
    sunColor[0] = c[0];
    sunColor[1] = c[1];
    sunColor[2] = c[2];
    sunColor[3] = ring.star.angularRadiusRad;
    light.fill(0);
    time[0] = v.timeS;
    time[1] = 0.35;
  };

  try {
    const gpu = await r.start();
    renderer = r;
    post({ v: PROTOCOL_VERSION, type: 'ready', adapter: gpu.info, features: gpu.features });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    obs.error(e, { kind: 'render.fatal' });
    post({ v: PROTOCOL_VERSION, type: 'fatal', reason });
    return;
  }

  for (const e of early.splice(0)) apply(e);
  if (!running) {
    running = true;
    raf(tick);
  }
};

scope.addEventListener('message', (ev: MessageEvent) => {
  const m = ev.data as {
    type?: string;
    id?: number;
    rev?: number;
    viewTick?: number;
    coords?: [number, number][];
  } | null;
  if (m?.type === 'wb:syncCamera' && typeof m.rev === 'number' && typeof m.viewTick === 'number') {
    if (m.rev > requestedCameraRev) {
      requestedCameraRev = m.rev;
      requestedViewTick = m.viewTick;
    }
    return;
  }
  if (m?.type === 'wb:probeDepth' && typeof m.id === 'number' && Array.isArray(m.coords)) {
    if (!depthProbe) {
      post({ type: 'wb:probeDepthResult', id: m.id, error: 'depth probe not ready' });
      return;
    }
    void depthProbe
      .samplePixels(m.coords)
      .then((samples) => post({ type: 'wb:probeDepthResult', id: m.id, samples }))
      .catch((err) =>
        post({
          type: 'wb:probeDepthResult',
          id: m.id,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    return;
  }
  if (!isMessage(m)) return;
  const msg = m as MainToRender;
  if (msg.type === 'init') {
    if (renderer || running) return;
    void init(msg);
  } else if (renderer) apply(msg);
  else if (msg.type === 'snapshot') input?.receive(msg);
  else early.push(msg);
});
