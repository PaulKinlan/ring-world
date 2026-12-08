// Workbench render worker for render-ground-cover: runs SkyPass (100) + TerrainPass (200) +
// GroundCoverPass (240) + AtmospherePass (300) inside the real Renderer worker with
// synthetic worldgen workers over JobPool<GenJob, GenResult>.
import {
  floorMod,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  INPUT_SNAPSHOT_BYTES,
  isMessage,
  type MainToRender,
  type OverviewData,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderToMain,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { initObs, installWorkerErrorHooks, obs } from '@arcward/obs';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { JobPool, SnapshotReader } from '@arcward/transport';
import {
  type AtmospherePass,
  flag as atmosFlag,
  createAtmospherePass,
} from '../atmosphere/pass.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass, flag as skyFlag } from '../sky/pass.ts';
import { DEFAULT_TERRAIN_MATERIALS } from '../terrain/materials.ts';
import { TerrainPass, flag as terrainFlag } from '../terrain/pass.ts';
import {
  generateSyntheticTile,
  syntheticHeightAt,
  syntheticMaterial,
} from '../terrain/synthetic.ts';
import { GroundCoverPass, flag as groundCoverFlag } from './pass.ts';

const scope = self as unknown as WorkerScope;

let renderer: Renderer | null = null;
let terrainPass: TerrainPass | null = null;
let groundCoverPass: GroundCoverPass | null = null;
let atmospherePass: AtmospherePass | null = null;
let skyPass: ReturnType<typeof createSkyPass> | null = null;
let pool: JobPool<GenJob, GenResult> | null = null;
let input: SnapshotReader | null = null;
let currentRing: RingSpec | null = null;
let running = false;
let firstSent = false;
let requestedCameraRev = 0;
let requestedViewTick = 0;
let ackedCameraRev = 0;
let lastStatsPostMs = 0;
const early: (MainToRender | WorkbenchMsg)[] = [];

interface WorkbenchMsg {
  type:
    | 'wb:syncCamera'
    | 'wb:preload'
    | 'wb:setEnabled'
    | 'wb:setProvince'
    | 'wb:setAtmos'
    | 'wb:setWind';
  rev?: number;
  viewTick?: number;
  ts0?: number;
  tu?: number;
  enabled?: boolean;
  provinceStyleId?: string;
  windStrength?: number;
}

const post = (m: RenderToMain | Record<string, unknown>): void => scope.postMessage(m);
const raf =
  scope.requestAnimationFrame?.bind(scope) ??
  ((cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number);

function asShared(b: SharedArrayBuffer | null): SharedArrayBuffer | null {
  return b && typeof SharedArrayBuffer === 'function' && b instanceof SharedArrayBuffer ? b : null;
}

function buildMatchedOverview(ring: RingSpec, width = 512, height = 16): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  const halfW = 0.5 * ring.widthM;
  const rk = computeRingKey(ring);
  const stepM = Math.max(1000, ring.circumferenceM / width);
  for (let y = 0; y < height; y++) {
    const uM = (((y + 0.5) / height) * 2 - 1) * halfW;
    for (let x = 0; x < width; x++) {
      const absS = ((x + 0.5) / width) * ring.circumferenceM;
      const ts0 = Math.floor(absS / TILE_BASE_M);
      const localS = absS - ts0 * TILE_BASE_M;
      const h = syntheticHeightAt(ring, ts0, localS, uM, stepM);
      const hS = syntheticHeightAt(ring, ts0, localS + 200, uM, stepM);
      const hU = syntheticHeightAt(ring, ts0, localS, uM + 200, stepM);
      const slope = Math.hypot(hS - h, hU - h) / 200;
      const matId = syntheticMaterial(h, slope);
      const rgb = (DEFAULT_TERRAIN_MATERIALS[matId] ?? DEFAULT_TERRAIN_MATERIALS[2])
        ?.baseColorRGB ?? [0.1, 0.28, 0.06];
      const idx = y * width + x;
      heights[idx] = h;
      albedo[idx * 4] = Math.round(Math.min(1, Math.max(0, rgb[0])) * 255);
      albedo[idx * 4 + 1] = Math.round(Math.min(1, Math.max(0, rgb[1])) * 255);
      albedo[idx * 4 + 2] = Math.round(Math.min(1, Math.max(0, rgb[2])) * 255);
      albedo[idx * 4 + 3] = matId === 0 ? 255 : 0;
    }
  }
  return { ringKey: rk, width, height, rows: [0, height], albedo, heights };
}

function preloadNeighborhood(ts0: number, tu: number): void {
  const ring = currentRing;
  if (!ring || !terrainPass || !groundCoverPass) return;
  const rk = computeRingKey(ring);
  const total0 = ring.circumferenceM / TILE_BASE_M;

  // Coarse ancestor tiles (levels 3, 2, 1) prevent distant sky-horizon gaps on instant jumps.
  for (const level of [3, 2, 1] as const) {
    const scale = 1 << level;
    const totalL = total0 / scale;
    const cts = Math.floor(ts0 / scale);
    const ctu = Math.floor(tu / scale);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const key: TileKey = { level, ts: floorMod(cts + dx, totalL), tu: ctu + dy };
        terrainPass.preloadTile(generateSyntheticTile(ring, rk, key));
      }
    }
  }

  // Exact 3x3 level-0 neighborhood underfoot for immediate razor-sharp groundcover & terrain.
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const key: TileKey = { level: 0, ts: floorMod(ts0 + dx, total0), tu: tu + dy };
      const tile = generateSyntheticTile(ring, rk, key);
      terrainPass.preloadTile(tile);
      groundCoverPass.preloadTile(tile);
    }
  }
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
    groundCover: groundCoverPass?.stats ?? null,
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
  let ackedNow = false;
  if (requestedCameraRev > ackedCameraRev && renderer.view.tick >= requestedViewTick) {
    ackedCameraRev = requestedCameraRev;
    ackedNow = true;
  }
  if (ackedNow || performance.now() - lastStatsPostMs >= 100) {
    postStats(renderer);
  }
  raf(tick);
};

const apply = (m: MainToRender | WorkbenchMsg): void => {
  const r = renderer;
  if (!r) return;
  switch (m.type) {
    case 'resize':
      r.resize(m.width, m.height, m.dpr);
      break;
    case 'setRing': {
      currentRing = m.spec;
      const broadcast: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec: m.spec };
      pool?.broadcast(broadcast);
      r.setRing(m.spec);
      skyPass?.uploadOverview(buildMatchedOverview(m.spec));
      break;
    }
    case 'setQuality':
      r.setQuality(m.quality);
      break;
    case 'snapshot':
      if (m.name === 'input') input?.receive(m);
      break;
    case 'wb:syncCamera':
      requestedCameraRev = Math.max(requestedCameraRev, m.rev ?? 0);
      requestedViewTick = m.viewTick ?? 0;
      break;
    case 'wb:preload':
      if (m.ts0 !== undefined && m.tu !== undefined) {
        preloadNeighborhood(m.ts0, m.tu);
      }
      break;
    case 'wb:setEnabled':
      groundCoverPass?.setEnabled(m.enabled !== false);
      break;
    case 'wb:setProvince':
      groundCoverPass?.setProvinceStyle(m.provinceStyleId || undefined);
      break;
    case 'wb:setAtmos':
      atmospherePass?.setEnabled(m.enabled !== false);
      break;
    case 'wb:setWind':
      groundCoverPass?.setWindStrength(m.windStrength ?? 1);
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

  skyPass = createSkyPass();
  terrainPass = new TerrainPass({ pool, initialQuality: m.quality });
  groundCoverPass = new GroundCoverPass({ pool, initialQuality: m.quality });
  atmospherePass = createAtmospherePass();

  const passes: PassEntry[] = [
    {
      id: 'sky',
      module: { default: () => skyPass as ReturnType<typeof createSkyPass>, flag: skyFlag },
    },
    { id: 'terrain', module: { default: () => terrainPass as TerrainPass, flag: terrainFlag } },
    {
      id: 'groundcover',
      module: { default: () => groundCoverPass as GroundCoverPass, flag: groundCoverFlag },
    },
    {
      id: 'atmosphere',
      module: {
        default: () => atmospherePass as AtmospherePass,
        flag: atmosFlag,
      },
    },
  ];

  const r = new Renderer({
    canvas: m.canvas,
    flags: new Set([...m.flags, skyFlag, terrainFlag, groundCoverFlag, atmosFlag]),
    quality: m.quality,
    passes,
    readable: true,
    view,
    input,
    onFatal: (reason) => post({ v: PROTOCOL_VERSION, type: 'fatal', reason }),
  });
  r.uniforms.lightFill = skyLightFill;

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
  const m = ev.data as unknown;
  if (typeof m === 'object' && m !== null && 'type' in m) {
    const t = String((m as { type: string }).type);
    if (t.startsWith('wb:')) {
      if (renderer) apply(m as WorkbenchMsg);
      else early.push(m as WorkbenchMsg);
      return;
    }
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
