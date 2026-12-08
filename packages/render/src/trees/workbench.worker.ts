// Render worker for packages/render/workbench/trees.html.
// Composes SkyPass + TerrainPass + TreePass + AtmospherePass so tree silhouettes, lighting,
// plate-shadow dimming, depth writes (aerial haze), and LOD cross-fades render in context.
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
import atmosphereFactory from '../atmosphere/pass.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import skyFactory from '../sky/pass.ts';
import { TerrainPass, type TerrainPassStats, flag as terrainFlag } from '../terrain/pass.ts';
import { TreePass, type TreePassStats, flag as treesFlag } from './pass.ts';

const scope = self as unknown as WorkerScope;

let renderer: Renderer | null = null;
let terrainPass: TerrainPass | null = null;
let treePass: TreePass | null = null;
let pool: JobPool<GenJob, GenResult> | null = null;
let input: SnapshotReader | null = null;
let running = false;
let firstSent = false;
let sunVisibility = 1.0;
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
  const terrain: TerrainPassStats | null = terrainPass?.stats ?? null;
  const trees: TreePassStats | null = treePass?.stats ?? null;
  post({
    type: 'wb:stats',
    frames: r.stats.frames,
    recoveries: r.stats.recoveries,
    rebases: r.stats.rebases,
    passes: r.stats.passes,
    lastCpuMs: r.stats.lastCpuMs,
    hasDevice: r.device !== null,
    ackedCameraRev,
    terrain,
    trees,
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
  let ackedNow = false;
  if (requestedCameraRev > ackedCameraRev && renderer.view.tick >= requestedViewTick) {
    ackedCameraRev = requestedCameraRev;
    ackedNow = true;
  }
  const ts = terrainPass?.stats;
  const tr = treePass?.stats;
  const streaming =
    (!!ts && (ts.stream.inFlight > 0 || ts.stream.readyQueue > 0 || ts.stream.missingDraws > 0)) ||
    (!!tr &&
      (tr.stream.inFlight > 0 ||
        tr.stream.readyQueue > 0 ||
        tr.stream.missingTiles > 0 ||
        tr.inFlightMeshes > 0 ||
        tr.pendingBakeViews > 0));
  const interval = streaming ? 50 : 400;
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

  const lowTerrainCtx = {} as import('@arcward/core').FrameContext;
  const rawTerrain = new TerrainPass({ pool, initialQuality: 'low' });
  terrainPass = rawTerrain;
  // Keep background terrain at low quality so horizontal high-quality (3 km) tree captures stay
  // inside WebGPU's default 256 maxTextureArrayLayers limit.
  const terrainLowWrapper: import('@arcward/core').RenderPass = {
    name: rawTerrain.name,
    order: rawTerrain.order,
    init: (device, ring) => rawTerrain.init(device, ring),
    setRing: (ring) => rawTerrain.setRing(ring),
    encode: (ctx) => {
      Object.assign(lowTerrainCtx, ctx);
      lowTerrainCtx.quality = 'low';
      rawTerrain.encode(lowTerrainCtx);
    },
    destroy: () => rawTerrain.destroy(),
  };
  treePass = new TreePass({ pool, initialQuality: m.quality });
  const treesOnly = m.flags.includes('wb-trees-only');
  const passes: PassEntry[] = treesOnly
    ? [{ id: 'trees', module: { default: () => treePass as TreePass, flag: treesFlag } }]
    : [
        { id: 'sky', module: { default: skyFactory } },
        {
          id: 'terrain',
          module: { default: () => terrainLowWrapper, flag: terrainFlag },
        },
        { id: 'trees', module: { default: () => treePass as TreePass, flag: treesFlag } },
        { id: 'atmosphere', module: { default: atmosphereFactory } },
      ];

  const r = new Renderer({
    canvas: m.canvas,
    flags: new Set([...m.flags, terrainFlag, treesFlag]),
    quality: m.quality,
    passes,
    readable: true,
    view,
    input,
    onFatal: (reason) => post({ v: PROTOCOL_VERSION, type: 'fatal', reason }),
  });

  // Raking daylight with toggleable shadow-plate eclipse dimming (verifies lighting matches terrain).
  r.uniforms.lightFill = (ring, v, sunDir, sunColor, light, time) => {
    const inv = 1 / Math.hypot(0.72, 0.38, 0.58);
    sunDir[0] = 0.72 * inv;
    sunDir[1] = 0.38 * inv;
    sunDir[2] = 0.58 * inv;
    sunDir[3] = sunVisibility;
    const c = ring.star.colorRGB;
    sunColor[0] = c[0];
    sunColor[1] = c[1];
    sunColor[2] = c[2];
    sunColor[3] = ring.star.angularRadiusRad;
    light.fill(0);
    time[0] = v.timeS;
    time[1] = 0.32;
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
    rev?: number;
    viewTick?: number;
    sunVis?: number;
    wind?: number;
  } | null;
  if (m?.type === 'wb:syncCamera' && typeof m.rev === 'number' && typeof m.viewTick === 'number') {
    if (m.rev > requestedCameraRev) {
      requestedCameraRev = m.rev;
      requestedViewTick = m.viewTick;
    }
    return;
  }
  if (m?.type === 'wb:setSunVis' && typeof m.sunVis === 'number') {
    sunVisibility = Math.max(0, Math.min(1, m.sunVis));
    return;
  }
  if (m?.type === 'wb:setWind' && typeof m.wind === 'number') {
    treePass?.setWindStrength(m.wind);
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
