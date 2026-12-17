// Main-thread coordinator for `?flags=models` (task `models-integration`, #1116).
// Loads `/assets/models/manifest.json`, offloads worldgen `modelSitesFor` tile sweeps to a
// dedicated Web Worker (`site-worker.ts`, falling back cleanly when `Worker` is unavailable or
// a custom `queryModelSites` is injected), packs camera-relative instances into a reused
// `Float32Array`, appends mounted craft instances, and forwards batches to the render worker.
import {
  type CraftTier,
  MODEL_INSTANCE_STRIDE,
  MODEL_MANIFEST_VERSION,
  type ModelManifest,
  type ModelSite,
  type RingPos,
  type RingSpec,
  type TileKey,
  tileKeyString,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import { seedWorkerDetmath } from '../integration/detmath-seed.ts';
import { createTrustedModuleWorker } from '../skeleton/trusted-types.ts';
import { createAirTerminal } from './air-terminal.ts';
import { harborSites } from './harbor.ts';
import {
  appendCraftModelInstance,
  MODELS_DRAW_DISTANCE_M,
  MODELS_FADE_START_M,
  MODELS_MAX_INSTANCES,
  type MountedCraftModelPose,
  packModelInstancesInto,
} from './packer.ts';
import { createModelsSender, type ModelsSender } from './render-bridge.ts';
import type { ModelSiteWorkerRequest, ModelSiteWorkerResponse } from './site-worker.ts';
import siteWorkerUrl from './site-worker.ts?worker&url';
import {
  DEFAULT_MODEL_SITE_TILE_LEVEL,
  type ModelSiteQueryFn,
  ModelSiteTileCache,
  type ModelSiteTileCacheOptions,
} from './tile-cache.ts';

export const DEFAULT_MODELS_BASE_URL = `${import.meta.env.BASE_URL}assets/models/`;

export interface ModelsStats {
  readonly ringKey: string;
  readonly manifestModels: number;
  readonly cachedTiles: number;
  readonly instanceCount: number;
}

export interface ModelsController {
  readonly ready: Promise<void>;
  getStats(): ModelsStats;
  refresh(): number;
  stop(): void;
}

export interface AttachModelsOptions extends ModelSiteTileCacheOptions {
  /** Dedicated MessagePort connected to the render worker. */
  readonly renderPort?: MessagePort | null;
  /** Injectable render sender (tests). */
  readonly renderSender?: ModelsSender | null;
  /** Base URL where `manifest.json` and hashed `.glb` files live. */
  readonly baseUrl?: string;
  /** Injectable manifest loader (defaults to `fetch(<baseUrl>manifest.json)`). */
  readonly fetchManifest?: (baseUrl: string) => Promise<ModelManifest | null>;
  /**
   * Injectable synchronous worldgen tile-site query (`modelSitesFor(ctx, key)`).
   * When omitted in browser environments, site sweeps run off-main-thread in `site-worker.ts`.
   */
  readonly queryModelSites?: ModelSiteQueryFn;
  /** Optional factory for the off-main-thread model-site Web Worker (tests). */
  readonly createSiteWorker?: () => Worker;
  /** Set `false` to disable worker offloading and fall back to lazy main-thread queries. */
  readonly useWorker?: boolean;
  readonly fadeStartM?: number;
  readonly maxDistM?: number;
  readonly maxInstances?: number;
  readonly renderWater?: boolean;
}

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

function isValidManifest(value: unknown): value is ModelManifest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return (
    ownProp(value, 'version') === MODEL_MANIFEST_VERSION && Array.isArray(ownProp(value, 'models'))
  );
}

function sanitizeBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_MODELS_BASE_URL;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return DEFAULT_MODELS_BASE_URL;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) return DEFAULT_MODELS_BASE_URL;
  }
  return trimmed;
}

function sanitizePositiveFinite(value: number | undefined, fallback: number, min: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, value);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function safeYaw(look: readonly number[] | null | undefined, fallback = 0): number {
  const yaw = Array.isArray(look) ? look[0] : undefined;
  return typeof yaw === 'number' && Number.isFinite(yaw) ? yaw : fallback;
}

function safeRingKey(spec: RingSpec | null | undefined): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    const rk = ringKey(spec);
    return typeof rk === 'string' ? rk : '';
  } catch {
    return '';
  }
}

function safeObsError(err: unknown, fields: Record<string, unknown>): void {
  try {
    obs.error(err, fields);
  } catch {
    // Isolate telemetry failures.
  }
}

function safeObsCount(name: string, n = 1): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry failures.
  }
}

function isNavigatorOffline(): boolean {
  try {
    return typeof globalThis.navigator !== 'undefined' && globalThis.navigator.onLine === false;
  } catch {
    return false;
  }
}

function isOfflineManifestError(err: unknown): boolean {
  return isNavigatorOffline() || err instanceof TypeError;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Ignore teardown errors so every cleanup step runs.
  }
}

async function defaultFetchManifest(baseUrl: string): Promise<ModelManifest | null> {
  if (typeof fetch !== 'function') {
    if (isNavigatorOffline()) safeObsCount('asset.manifest.offline', 1);
    return null;
  }
  const url = `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}manifest.json`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      void res.body?.cancel?.().catch(() => {});
      if (isNavigatorOffline()) safeObsCount('asset.manifest.offline', 1);
      return null;
    }
    const ct = res.headers?.get?.('content-type') ?? '';
    if (ct && !ct.includes('json')) {
      void res.body?.cancel?.().catch(() => {});
      return null;
    }
    const json: unknown = await res.json();
    return isValidManifest(json) ? json : null;
  } catch (err) {
    if (isOfflineManifestError(err)) {
      safeObsCount('asset.manifest.offline', 1);
    } else {
      safeObsError(err, { kind: 'models.manifest.fetch', url });
    }
    return null;
  }
}

/**
 * Attaches the `?flags=models` world-site & craft-model instance feeder to a running `App`.
 */
export function attachModels(
  app: Pick<App, 'spec' | 'sim' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachModelsOptions = {},
): ModelsController {
  const safeOpts: AttachModelsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const baseUrl = sanitizeBaseUrl(safeOpts.baseUrl);
  const maxInstances = Math.max(
    1,
    Math.min(
      MODELS_MAX_INSTANCES,
      Math.floor(sanitizePositiveFinite(safeOpts.maxInstances, MODELS_MAX_INSTANCES, 1)),
    ),
  );
  const fadeStartM = sanitizePositiveFinite(safeOpts.fadeStartM, MODELS_FADE_START_M, 0);
  const maxDistM = sanitizePositiveFinite(safeOpts.maxDistM, MODELS_DRAW_DISTANCE_M, 1);
  const ownsSender = safeOpts.renderSender === undefined && safeOpts.renderPort != null;
  const sender: ModelsSender | null =
    safeOpts.renderSender ?? (safeOpts.renderPort ? createModelsSender(safeOpts.renderPort) : null);

  const hasSyncQuery = typeof safeOpts.queryModelSites === 'function';
  const cache = new ModelSiteTileCache(hasSyncQuery ? safeOpts.queryModelSites : null, {
    tileLevel: safeOpts.tileLevel ?? DEFAULT_MODEL_SITE_TILE_LEVEL,
    maxTiles: safeOpts.maxTiles,
    radiusM: maxDistM,
    nowMs: safeOpts.nowMs,
  });

  // Single preallocated instance buffer reused every frame (zero steady-state GC).
  const packedScratch = new Float32Array(maxInstances * MODEL_INSTANCE_STRIDE);

  let stopped = false;
  let activeSpec: RingSpec | undefined = app?.spec;
  let activeRingKey = safeRingKey(activeSpec);
  let airTerminal = createAirTerminal(activeRingKey);
  let timeS = 0;
  let manifest: ModelManifest | null = null;
  let lastViewPos: RingPos | null = null;
  let lastYawRad = 0;
  let lastInstanceCount = 0;
  let lastSentCount = -1;
  let lastSentRingKey = '';
  let activeCraft: { tier: CraftTier; mounted: boolean } | null = null;

  let siteWorker: Worker | null = null;
  let siteWorkerRingKey = '';
  let siteWorkerFailed = false;
  let workerReqSeq = 0;
  const inFlightTiles = new Set<string>();
  let fallbackLoading = false;
  let fallbackReady = hasSyncQuery;

  const stopSiteWorker = (): void => {
    inFlightTiles.clear();
    siteWorkerRingKey = '';
    const w = siteWorker;
    siteWorker = null;
    if (w) {
      try {
        w.terminate();
      } catch {
        // Ignore terminate errors on already-closed workers.
      }
    }
  };

  const ensureFallbackSyncQuery = (): void => {
    if (fallbackReady || fallbackLoading || stopped) return;
    fallbackLoading = true;
    void import('./worldgen-sites-shim.ts').then(
      ({ modelSitesFor }) => {
        fallbackLoading = false;
        if (stopped) return;
        cache.setQuery(modelSitesFor);
        fallbackReady = true;
        refresh();
      },
      (err) => {
        fallbackLoading = false;
        safeObsError(err, { kind: 'models.worldgen.fallback' });
      },
    );
  };

  const ensureSiteWorker = (): Worker | null => {
    if (stopped || hasSyncQuery || siteWorkerFailed || safeOpts.useWorker === false) return null;
    if (siteWorker) return siteWorker;
    const canSpawn =
      typeof safeOpts.createSiteWorker === 'function' || typeof Worker === 'function';
    if (!canSpawn) {
      siteWorkerFailed = true;
      return null;
    }
    try {
      const w =
        typeof safeOpts.createSiteWorker === 'function'
          ? safeOpts.createSiteWorker()
          : seedWorkerDetmath(createTrustedModuleWorker(siteWorkerUrl, 'model-sites'));
      const onMessage = (ev: MessageEvent) => {
        if (stopped) return;
        const msg = ev?.data as Partial<ModelSiteWorkerResponse> | null | undefined;
        if (!msg || typeof msg !== 'object' || msg.type !== 'tiles') return;
        const tiles = Array.isArray(msg.tiles) ? msg.tiles : [];
        for (let i = 0; i < tiles.length; i++) {
          const id = tiles[i]?.id;
          if (typeof id === 'string') inFlightTiles.delete(id);
        }
        if (typeof msg.ringKey !== 'string' || msg.ringKey !== activeRingKey) return;
        const added = cache.ingestTiles(msg.ringKey, tiles);
        if (added > 0) refresh();
      };
      const onError = (ev: Event) => {
        if (stopped) return;
        safeObsError((ev as ErrorEvent)?.error ?? 'model-sites worker error', {
          kind: 'models.site-worker',
        });
        siteWorkerFailed = true;
        stopSiteWorker();
        ensureFallbackSyncQuery();
      };
      w.addEventListener('message', onMessage);
      w.addEventListener('error', onError);
      siteWorker = w;
      return w;
    } catch (err) {
      safeObsError(err, { kind: 'models.site-worker.spawn' });
      siteWorkerFailed = true;
      return null;
    }
  };

  const dispatchMissingToWorker = (
    spec: RingSpec,
    rk: string,
    missing: readonly TileKey[],
  ): void => {
    if (missing.length === 0) return;
    const w = ensureSiteWorker();
    if (!w) {
      ensureFallbackSyncQuery();
      return;
    }
    if (siteWorkerRingKey !== rk) {
      siteWorkerRingKey = rk;
      inFlightTiles.clear();
      const setMsg: ModelSiteWorkerRequest = { type: 'setRing', spec };
      try {
        w.postMessage(setMsg);
      } catch (err) {
        safeObsError(err, { kind: 'models.site-worker.setRing' });
        siteWorkerFailed = true;
        stopSiteWorker();
        ensureFallbackSyncQuery();
        return;
      }
    }
    const batch: TileKey[] = [];
    for (let i = 0; i < missing.length; i++) {
      const key = missing[i] as TileKey;
      const id = tileKeyString(key);
      if (inFlightTiles.has(id)) continue;
      inFlightTiles.add(id);
      batch.push(key);
    }
    if (batch.length === 0) return;
    const req: ModelSiteWorkerRequest = {
      type: 'queryTiles',
      reqId: ++workerReqSeq,
      ringKey: rk,
      keys: batch,
    };
    try {
      w.postMessage(req);
    } catch (err) {
      for (const k of batch) inFlightTiles.delete(tileKeyString(k));
      safeObsError(err, { kind: 'models.site-worker.query' });
      siteWorkerFailed = true;
      stopSiteWorker();
      ensureFallbackSyncQuery();
    }
  };

  const currentCamera = (): { readonly pos: RingPos; readonly yawRad: number } | null => {
    try {
      const live = app?.readLiveView?.();
      if (live && isFinitePos(live.pos)) {
        return { pos: live.pos, yawRad: safeYaw(live.look, lastYawRad) };
      }
    } catch {
      // Fall back to snapshot/cached camera if readLiveView throws.
    }
    try {
      const snap = app?.readCurrentView?.();
      if (snap && isFinitePos(snap.pos)) {
        return { pos: snap.pos, yawRad: safeYaw(snap.look, lastYawRad) };
      }
    } catch {
      // Fall back to cached camera if readCurrentView throws.
    }
    if (lastViewPos && isFinitePos(lastViewPos)) {
      return { pos: lastViewPos, yawRad: lastYawRad };
    }
    return null;
  };

  let airFrame: number | undefined;
  const cancelAirFrame = () => {
    if (airFrame !== undefined) cancelAnimationFrame(airFrame);
    airFrame = undefined;
  };
  const refresh = (reuseSites?: readonly ModelSite[]): number => {
    cancelAirFrame();
    if (stopped || !activeSpec || !manifest || manifest.models.length === 0) {
      lastInstanceCount = 0;
      return 0;
    }
    const cam = currentCamera();
    if (!cam) {
      lastInstanceCount = 0;
      return 0;
    }
    let sites: readonly ModelSite[];
    if (reuseSites) {
      sites = reuseSites;
    } else if (fallbackReady) {
      sites = cache.collectNear(activeSpec, cam.pos);
    } else {
      const probe = cache.collectCachedAndMissing(activeSpec, cam.pos);
      sites = probe.sites;
      if (probe.missing.length > 0) {
        dispatchMissingToWorker(activeSpec, activeRingKey, probe.missing);
      }
    }
    if (!reuseSites) airTerminal?.updateProximity(cam.pos, activeSpec.circumferenceM);
    let count = packModelInstancesInto(
      packedScratch,
      sites,
      cam.pos,
      activeSpec.circumferenceM,
      manifest,
      {
        fadeStartM,
        maxDistM,
        maxInstances,
        fixtures:
          airTerminal?.sample(activeSpec, timeS) ??
          harborSites(activeRingKey, safeOpts.renderWater === true),
      },
    );

    if (activeCraft?.mounted) {
      const craftPose: MountedCraftModelPose = {
        tier: activeCraft.tier,
        mounted: true,
        yawRad: cam.yawRad,
      };
      count = appendCraftModelInstance(packedScratch, count, craftPose, manifest);
    }

    // Sim view messages arrive at 2 Hz. Only while moving near a terminal,
    // sample the shared clock between messages, without another tile sweep.
    if (airTerminal?.movingNearby && typeof requestAnimationFrame === 'function') {
      const animate = () => {
        airFrame = undefined;
        const snap = app.readCurrentView?.();
        if (!snap || !airTerminal?.movingNearby) return;
        if (snap.timeS === timeS) {
          // Displays can refresh faster than the simulation ticks.
          airFrame = requestAnimationFrame(animate);
          return;
        }
        timeS = snap.timeS;
        refresh(sites);
      };
      airFrame = requestAnimationFrame(animate);
    }
    lastInstanceCount = count;
    if (count === 0 && lastSentCount === 0 && lastSentRingKey === activeRingKey) {
      return 0;
    }
    lastSentCount = count;
    lastSentRingKey = activeRingKey;
    sender?.sendInstances(activeRingKey, packedScratch, count);
    return count;
  };

  const updateCraft = (tier: CraftTier, mounted: boolean): void => {
    if (stopped) return;
    const prevTier = activeCraft?.tier;
    const prevMounted = activeCraft?.mounted ?? false;
    activeCraft = { tier, mounted };
    if (prevTier !== tier || prevMounted !== mounted) {
      refresh();
    }
  };

  const offView = app?.sim?.on('view', (m) => {
    if (stopped || !m || !isFinitePos(m.pos)) return;
    lastViewPos = m.pos;
    timeS = m.timeS;
    if (Array.isArray(m.look) && Number.isFinite(m.look[0])) lastYawRad = m.look[0];
    refresh();
  });

  const offCraft = app?.sim?.on('craft', (m) => {
    if (!m) return;
    updateCraft(m.tier, m.mounted);
  });

  const offCraftBridge = subscribeCraftTelemetry(app as App, (m) => {
    if (!m) return;
    updateCraft(m.tier, m.mounted);
  });

  let offRingChange: (() => void) | undefined;
  try {
    offRingChange = app?.onRingChange?.((next) => {
      if (stopped || !next?.spec) return;
      const prevRingKey = activeRingKey;
      activeSpec = next.spec;
      activeRingKey = safeRingKey(next.spec);
      airTerminal?.clear();
      airTerminal = createAirTerminal(activeRingKey);
      timeS = next.timeS;
      if (isFinitePos(next.spawn)) {
        lastViewPos = next.spawn;
      }
      lastYawRad = safeYaw(next.look, 0);
      lastSentCount = -1;
      lastSentRingKey = '';
      inFlightTiles.clear();
      cache.clear();
      // Clear only the departing ring's instances so the loaded manifest and CraftPass external
      // 3D model state stay active across ring switches (unscoped clear is reserved for stop()).
      if (prevRingKey) {
        sender?.clear(prevRingKey);
      }
      refresh();
    });
  } catch {
    offRingChange = undefined;
  }

  try {
    const initialSnap = app?.readCurrentView?.();
    if (initialSnap && isFinitePos(initialSnap.pos)) {
      lastViewPos = initialSnap.pos;
      timeS = initialSnap.timeS;
      lastYawRad = safeYaw(initialSnap.look, 0);
    } else {
      const initialLive = app?.readLiveView?.();
      if (initialLive && isFinitePos(initialLive.pos)) {
        lastViewPos = initialLive.pos;
        lastYawRad = safeYaw(initialLive.look, 0);
      }
    }
  } catch {
    // Isolate initial camera read failures.
  }

  // Start site-worker initialization + initial tile queries concurrently with manifest.json fetch
  // so cold worker startup does not serialize behind network I/O.
  if (!fallbackReady && activeSpec) {
    const initialCam = currentCamera();
    if (initialCam) {
      const probe = cache.collectCachedAndMissing(activeSpec, initialCam.pos);
      if (probe.missing.length > 0) {
        dispatchMissingToWorker(activeSpec, activeRingKey, probe.missing);
      }
    }
  }

  const loadManifestFn =
    typeof safeOpts.fetchManifest === 'function' ? safeOpts.fetchManifest : defaultFetchManifest;
  const ready = Promise.resolve()
    .then(() => loadManifestFn(baseUrl))
    .then((loaded) => {
      if (stopped || !loaded || !isValidManifest(loaded)) return;
      manifest = loaded;
      sender?.setManifest(loaded, baseUrl);
      refresh();
    })
    .catch((err) => {
      if (isOfflineManifestError(err)) {
        safeObsCount('asset.manifest.offline', 1);
      } else {
        safeObsError(err, { kind: 'models.manifest.load', baseUrl });
      }
    });

  return {
    ready,
    getStats(): ModelsStats {
      return {
        ringKey: activeRingKey,
        manifestModels: manifest?.models.length ?? 0,
        cachedTiles: cache.cachedTileCount,
        instanceCount: lastInstanceCount,
      };
    },
    refresh: () => refresh(),
    stop() {
      if (stopped) return;
      stopped = true;
      cancelAirFrame();
      airTerminal?.clear();
      safeCall(offView);
      safeCall(offCraft);
      safeCall(offCraftBridge);
      safeCall(offRingChange);
      safeCall(stopSiteWorker);
      safeCall(() => cache.clear());
      lastInstanceCount = 0;
      lastSentCount = -1;
      lastSentRingKey = '';
      safeCall(() => sender?.clear());
      if (ownsSender) {
        safeCall(() => sender?.close());
      }
    },
  };
}
