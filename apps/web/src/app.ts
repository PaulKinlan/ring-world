// Boot sequence (task app-shell): obs, checks, address/ring, snapshots, workers, input, first frame.
import { formatAddress, parseAddress, randomRingName } from '@arcward/address';
import {
  deltaPosS,
  emptyViewState,
  floorMod,
  GEN_VERSION,
  INPUT_SNAPSHOT_BYTES,
  type MainToRender,
  type MainToSim,
  OBS_ENDPOINT,
  parseFlags,
  type Quality,
  type RenderInit,
  type RenderToMain,
  type RingClass,
  type RingPos,
  type RingSpec,
  readView,
  type SimToMain,
  type SnapshotBuffers,
  type SnapshotViews,
  snapshotViews,
  TILE_BASE_M,
  VIEW_MODE,
  VIEW_SNAPSHOT_BYTES,
  type WorldAddress,
} from '@arcward/core';
import type { InputHandle, InputOptions } from '@arcward/input';
import { applyTelemetryQuery, gpuClass, initObs, obs, startHub } from '@arcward/obs';
import { Channel, createSnapshotBuffer, SnapshotWriter } from '@arcward/transport';
import { addressPath, stripBase } from './base-path.ts';
import {
  gpuHelpNote,
  gpuHelpPlatform,
  needsGpuHelp,
  renderFatalReport,
} from './gpu-help/classify.ts';
import { attachLazyInput, trackPlay } from './lazy-input.ts';
import {
  type BackingResolution,
  backingCanvasSizeForPreset,
  effectiveDprForPreset,
  isQualityPreset,
  nextQualityPresetUrlParam,
  QUALITY_PRESET_BASE,
  type QualityPreset,
  qualityPresetFromLegacy,
  readBrowserSmartQualityEnv,
  resolveQualityPresetStart,
  saveQualityPreset,
  scaledCanvasSizeForPreset,
} from './quality.ts';
import { sendSimRing } from './ring-real-time/sim-ring.ts';
import { realGen0Host, seedWorkerIfReady } from './skeleton/lazy-detmath-seed.ts';
import { appendKeptQueryExtras } from './skeleton/query-extras.ts';
import { createTrustedModuleWorker } from './skeleton/trusted-types.ts';
import { spawnWorldgenPool, startBareRingView } from './skeleton/worldgen-pool-spawn.ts';
import { type Throttle, throttle } from './url-sync.ts';
import renderWorkerUrl from './workers/render.ts?worker&url';
import simWorkerUrl from './workers/sim.ts?worker&url';
import worldgenWorkerUrl from './workers/worldgen.ts?worker&url';
import {
  addressFromView,
  buildRing,
  type Place,
  placeFromAddress,
  sectorOf,
  timeForT,
  usesClassAtmosphere,
} from './world.ts';

export type WorkerKind = 'render' | 'sim' | 'worldgen';

/**
 * Default local day fraction (~09:07 morning sunlight, 0 = midnight, 0.5 = noon) when a link
 * omits `?t=`, so first-time bare `/` visitors land in sunlit daylight instead of midnight (#1158).
 */
export const DEFAULT_START_DAY_FRACTION = 0.38;

/** Makes one worker. The default starts the entry files in src/workers/. */
export type WorkerFactory = (kind: WorkerKind, index: number) => Worker;

const WORKER_URLS: Record<WorkerKind, string> = {
  render: renderWorkerUrl,
  sim: simWorkerUrl,
  worldgen: worldgenWorkerUrl,
};

export const defaultWorkers: WorkerFactory = (k, i) =>
  seedWorkerIfReady(
    createTrustedModuleWorker(WORKER_URLS[k], k === 'worldgen' ? `gen${i}` : k),
    k === 'worldgen' && i === 0,
  );

/** Worldgen workers for this many logical cores: one per core left after main, render, sim and the browser; 1 to 4 (T2, to be measured). */
export function genWorkerCount(cores: number | undefined): number {
  const safe = cores !== undefined && Number.isFinite(cores) ? Math.floor(cores) : 4;
  return Math.min(4, Math.max(1, safe - 3));
}

export interface AppOptions {
  /** The game canvas. Its control goes to the render worker. */
  canvas: HTMLCanvasElement;
  /** Where boot problems are shown to the player. */
  message: HTMLElement;
  location?: Pick<Location, 'pathname' | 'search' | 'hash'>;
  history?: Pick<History, 'replaceState' | 'state'>;
  workers?: WorkerFactory;
  /** Overrides the `navigator.gpu` check, for tests. */
  hasWebGPU?: boolean;
  /** false forces the copy fallback even on an isolated page (the walking skeleton's flag). */
  sharedMemory?: boolean;
  genWorkers?: number;
  /** For the random ring when the address is missing or bad. */
  random?: () => number;
  /** Development build: console and User Timing sinks. Default import.meta.env.DEV. */
  dev?: boolean;
  /** Override the telemetry switch (default: the player's setting). */
  telemetry?: boolean;
  /** Reloads the page after `?telemetry=` changed the stored setting. null: never (tests). */
  reload?: (() => void) | null;
  /** Minimum time between address bar updates, ms. Default 5000. */
  urlSyncMs?: number;
  /**
   * Flags every worker gets on top of the link's `?flags=`, without changing the link
   * (the defaults in `skeleton/wire.ts`: the M1 render passes).
   */
  workerFlags?: readonly string[];
  /** Minimum time between telemetry address (obs context) updates, ms. Default 10000. */
  obsAddressMs?: number;
  /** Override the render quality tier (default: `?q=low|high` or `'high'`). */
  quality?: Quality;
  /** Override the 4-tier quality preset (`?q=low|medium|high|ultra`, #4603). */
  preset?: QualityPreset;
  /** Gates smart first-load GPU default behind `?flags=four-tier-quality` (#4603). */
  enableSmartQualityDefault?: boolean;
  /** Override `devicePixelRatio` before DPR capping, for tests. */
  dpr?: number;
  /**
   * Extra input options (task input-touch-and-drag-look). Default: the M1 input, with
   * drag-to-look and touch off; the `input-touch-and-drag-look` flag turns them on.
   */
  inputOptions?: Partial<Omit<InputOptions, 'onPublish'>>;
  /**
   * Ring time (design 61, flag `ring-real-time`): the ring opens at its real time, and a `t`
   * in the address is a preview of that time of day. Default false: the clock starts at the
   * address's time of day, as before.
   */
  ringRealTime?: boolean;
}

/** Most recent per-tick view pose read lock-free from the shared `ViewSnapshot`. */
export interface LiveViewPose {
  readonly tick: number;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
}

/** Most recent view state across shared snapshot and sim `view` messages (#179). */
export interface AppViewSnapshot {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly timeS: number;
  readonly mode: 'walk' | 'fly';
}

/** Live ring-class hot-swap payload applied through `App.updateRing` (#179). */
export interface AppRingUpdate {
  readonly spec: RingSpec;
  readonly address: WorldAddress;
  readonly spawn: RingPos;
  readonly look: readonly [number, number];
  readonly timeS: number;
  readonly altM?: number;
  readonly mode: 'walk' | 'fly';
  readonly fromClass: RingClass;
  readonly toClass: RingClass;
  readonly keepView: boolean;
}

export interface App {
  readonly hub: ReturnType<typeof startHub>;
  /** Whether development telemetry/HUD defaults were requested for this app. */
  readonly dev: boolean;
  /** True when the ring keeps real time (`AppOptions.ringRealTime`, design 61). */
  readonly ringRealTime?: boolean;
  /** Unix milliseconds for ring time, calibrated to the server in shared worlds. */
  readonly ringNowMs?: () => number;
  setServerOffsetMs?(offsetMs: number): void;
  /** The address the page was opened at, corrected; then the latest written one. */
  readonly address: WorldAddress;
  /** The address the page was opened at, corrected, and never rewritten. */
  readonly openedAddress?: WorldAddress | undefined;
  readonly spec: RingSpec | undefined;
  readonly flags: readonly string[];
  /** Active render quality tier (`'low'` or `'high'`). */
  readonly quality: Quality;
  /** Active 4-tier quality preset (`'low' | 'medium' | 'high' | 'ultra'`, #4603). */
  readonly qualityPreset?: QualityPreset;
  /** Device hint used at startup, distinct from an explicit quality pin. */
  readonly learnedQuality?: boolean;
  readonly learnedDpr?: number;
  /** Active resting horizontal camera field of view in degrees (`50..110`, default `80`, #4857). */
  readonly fovDeg?: number;
  /** Active offscreen WebGPU backing dimensions and quality tier (#300). */
  readonly backingSize: BackingResolution;
  /** True when snapshots are shared memory, false when they are copied over ports. */
  readonly shared: boolean;
  readonly render: Channel<RenderToMain, MainToRender> | undefined;
  readonly sim: Channel<SimToMain, MainToSim> | undefined;
  /** Resolves when every worker has been started, or false if the game cannot run here. */
  readonly started: Promise<boolean>;
  /** Resolves once sim has received its initial `setRing` (may settle after `started` on bare links). */
  readonly ringReady?: Promise<void>;
  /** Resolves with ms since navigation start when render reports its first frame. */
  readonly firstFrame: Promise<number>;
  /** Switches the active quality tier, updating render, telemetry context and capped DPR. */
  setQuality(quality: Quality): void;
  /** Switches the active 4-tier quality preset (`low | medium | high | ultra`, #4603). */
  setQualityPreset?(preset: QualityPreset, opts?: { readonly persist?: boolean }): void;
  /** Updates the live resting horizontal camera FOV in degrees (`50..110`, #4857). */
  setFov?(fovDeg: number): void;
  /** Subscribes to quality tier and backing-resolution updates (#300). Returns its remover. */
  onQualityChange(listener: (info: BackingResolution) => void): () => void;
  /** Shifts fly speed by `notches` wheel steps (no-op before input starts or after stop). */
  adjustSpeed(notches: number): void;
  /** Returns the latest shared per-tick `ViewSnapshot` pose, or `null` when unavailable. */
  readLiveView(): LiveViewPose | null;
  /** Returns the latest known view position, orientation, clock time, and mode (#179). */
  readCurrentView?(): AppViewSnapshot | null;
  /** Hot-swaps the active ring spec, address, and worker state without reloading the page (#179). */
  updateRing?(next: AppRingUpdate): void;
  /** Subscribes to live ring swaps performed through `updateRing` (#179). Returns its remover. */
  onRingChange?(listener: (next: AppRingUpdate) => void): () => void;
  /** The running input capture, once input has started; undefined before and after stop. */
  readonly input?: InputHandle;
  /** Input history for arrival effects that mount after controls become available. */
  readonly play?: ReturnType<typeof trackPlay>;
  /** Programmatically releases pointer lock so the next `Tab` can re-lock without Escape cooldown. */
  exitPointerLock(): void;
  stop(): void;
  /** Stops the app and resolves once the render worker has destroyed its WebGPU resources. */
  stopAsync?(): Promise<void>;
}

/** Shown when the game cannot start at all. */
export const NO_WEBGPU_MESSAGE =
  'Arcward needs WebGPU, which this browser does not offer. Try a recent Chrome or Edge on a computer with a supported graphics card.';

const MAX_GEN_WORKERS = 16;
const MAX_URL_SYNC_MS = 3_600_000;
const RENDER_STOP_TIMEOUT_MS = 1500;
const APP_DEFAULT_FOV_DEG = 80;
const APP_MIN_FOV_DEG = 50;
const APP_MAX_FOV_DEG = 110;
const APP_OPTIONS_STORAGE_KEY = 'arcward.options.v1';
const APP_MAX_OPTIONS_BYTES = 16_384;

function clampAppFovDeg(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return APP_DEFAULT_FOV_DEG;
  return Math.round(Math.min(APP_MAX_FOV_DEG, Math.max(APP_MIN_FOV_DEG, raw)));
}

function readSavedCameraFovDeg(): number {
  try {
    const raw = globalThis.localStorage?.getItem?.(APP_OPTIONS_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > APP_MAX_OPTIONS_BYTES) {
      return APP_DEFAULT_FOV_DEG;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return APP_DEFAULT_FOV_DEG;
    }
    const rec = parsed as Record<string, unknown>;
    if (!Object.hasOwn(rec, 'fovDeg')) return APP_DEFAULT_FOV_DEG;
    return clampAppFovDeg(rec.fovDeg);
  } catch {
    return APP_DEFAULT_FOV_DEG;
  }
}

function stopRenderWorkerGracefully(w: Worker): Promise<void> {
  if (
    typeof Worker === 'undefined' ||
    !(w instanceof Worker) ||
    typeof MessageChannel === 'undefined'
  ) {
    try {
      w.terminate();
    } catch {
      // Ignore terminate failures so all remaining workers still shut down.
    }
    return Promise.resolve();
  }
  const ch = new MessageChannel();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ch.port1.onmessage = null;
      try {
        ch.port1.close();
      } catch {
        // Ignore close errors on ack port.
      }
      try {
        w.terminate();
      } catch {
        // Ignore terminate failures after worker self-close.
      }
      resolve();
    };
    const timer = setTimeout(finish, RENDER_STOP_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
    ch.port1.onmessage = finish;
    try {
      w.postMessage({ __arcwardRenderStop: true, port: ch.port2 }, [ch.port2]);
    } catch {
      try {
        ch.port2.close();
      } catch {
        // Ignore close errors on unsent port.
      }
      finish();
    }
  });
}

function show(el: HTMLElement | null | undefined, text: string, kind: 'error' | 'warning'): void {
  if (!el) return;
  try {
    el.textContent = text;
    if (el.dataset) el.dataset.kind = kind;
    el.hidden = false;
  } catch {
    // Ignore DOM errors on minimal or detached message elements.
  }
}

/** Displays a lost-GPU notice with a one-click reload control while keeping `el.textContent` compatible (#5315). */
function showDeviceLost(
  el: HTMLElement | null | undefined,
  doc: Document | undefined,
  reason: string,
  reload?: (() => void) | null,
): void {
  show(el, `The renderer stopped: ${reason}`, 'error');
  if (!el || !doc || typeof el.append !== 'function' || typeof doc.createElement !== 'function') {
    return;
  }
  try {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.dataset.action = 'reload-recover';
    btn.textContent = 'Reload to recover';
    btn.style.marginLeft = '0.75rem';
    btn.style.padding = '0.25rem 0.65rem';
    btn.style.borderRadius = '4px';
    btn.style.border = '1px solid currentColor';
    btn.style.background = 'transparent';
    btn.style.color = 'inherit';
    btn.style.font = 'inherit';
    btn.style.cursor = 'pointer';
    btn.addEventListener('click', () => {
      if (typeof reload === 'function') reload();
      else if (reload !== null) globalThis.location?.reload();
    });
    el.append(' ', btn);
  } catch {
    // Ignore DOM errors on minimal or detached message elements.
  }
}

function safeReplaceState(
  hist: Pick<History, 'replaceState' | 'state'> | null | undefined,
  url: string,
): void {
  if (!hist || typeof hist.replaceState !== 'function') return;
  try {
    hist.replaceState(hist.state, '', url);
  } catch {
    // Ignore SecurityError / rate-limit DOMExceptions in sandboxed frames or Safari.
  }
}

function safeAppDeltaS(from: RingPos, to: RingPos, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const direct = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(direct)) return direct === 0 ? 0 : direct;
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrapAbs = (p: RingPos): number => {
    const safeTs0 = Number.isFinite(p.ts0) ? p.ts0 : 0;
    const safeS = Number.isFinite(p.s) ? p.s : 0;
    const wrappedTs0 =
      Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(safeTs0, tilesPerRing) : 0;
    const total = wrappedTs0 * TILE_BASE_M + floorMod(safeS, circumferenceM);
    return Number.isFinite(total) ? floorMod(total, circumferenceM) : 0;
  };
  let diff = wrapAbs(to) - wrapAbs(from);
  const half = circumferenceM * 0.5;
  if (diff > half) diff -= circumferenceM;
  if (diff < -half) diff += circumferenceM;
  return Number.isFinite(diff) ? (diff === 0 ? 0 : diff) : 0;
}

/** Times one boot step as an obs span. */
function step<T>(name: string, fn: () => T): T {
  const tok = obs.begin(`boot.${name}`);
  try {
    return fn();
  } finally {
    obs.end(tok);
  }
}

export function startApp(opts: AppOptions): App {
  const loc = opts.location ?? globalThis.location;
  const hist = opts.history ?? globalThis.history;
  const dev = opts.dev ?? import.meta.env.DEV;
  const workers = opts.workers ?? defaultWorkers;
  const random = opts.random ?? Math.random;
  const started = deferred<boolean>();
  const ringReady = deferred<void>();
  const firstFrame = deferred<number>();
  const stops: Array<() => void> = [];
  const live: Worker[] = [];
  let renderWorkerRef: Worker | undefined;
  let renderStoppedPromise: Promise<void> | undefined;

  // (1) obs: this thread's recorder, then the hub that collects every thread's records.
  const t0 = performance.now();
  initObs({ thread: 'main', dev });
  // ?telemetry=off|on: store it, and reload once if the stored setting changed, because
  // the browser fixes Reporting-Endpoints per document and the collector set them by the
  // old cookie (setTelemetry's contract).
  const cookieBefore = readCookie();
  const search = applyTelemetryQuery(loc.search);
  if (search !== loc.search && readCookie() !== cookieBefore && opts.reload !== null) {
    (opts.reload ?? (() => globalThis.location.reload()))();
  }
  // If the setting could not be stored (cookies blocked), the parameter stays in the
  // link, or the next reload would turn telemetry back on.
  const sp = new URLSearchParams(search);
  const keptCylinder = sp.get('cylinder')?.trim().toLowerCase();
  const keptTelemetry = sp.get('telemetry');
  const keptTour = sp.get('tour') === '1';
  const tvRaw = sp.get('terrainVersion')?.trim();
  const explicitTerrainVersion: 1 | 2 | undefined =
    tvRaw === '1' ? 1 : tvRaw === '2' ? 2 : undefined;
  let keptTerrainVersion: 1 | 2 | undefined = explicitTerrainVersion;
  const initialQuality = resolveQualityPresetStart(search, readBrowserSmartQualityEnv(), {
    ...(opts.preset !== undefined ? { override: opts.preset } : {}),
    ...(opts.quality !== undefined ? { legacyOverride: opts.quality } : {}),
    smartDefaultEnabled: opts.enableSmartQualityDefault === true,
  });
  let keptQuality: QualityPreset | undefined = initialQuality.urlParam;
  let learnedDpr = opts.dpr === undefined ? initialQuality.learnedDpr : undefined;
  const readDpr = (): number =>
    opts.dpr ?? Math.min(learnedDpr ?? Infinity, globalThis.devicePixelRatio);
  const link = (a: WorldAddress): string => {
    const base = appendKeptQueryExtras(addressPath(a), {
      cylinder: keptCylinder,
      telemetry: keptTelemetry,
      quality: keptQuality === 'low' || keptQuality === 'high' ? keptQuality : undefined,
      tour: keptTour,
      hash: loc.hash,
    });
    const q = keptQuality === 'medium' || keptQuality === 'ultra' ? `q=${keptQuality}` : '';
    const tv = keptTerrainVersion ? `terrainVersion=${keptTerrainVersion}` : '';
    const extra = q && tv ? `${q}&${tv}` : q || tv;
    if (!extra) return base;
    const h = base.indexOf('#');
    const p = h >= 0 ? base.slice(0, h) : base;
    return `${p}${p.includes('?') ? '&' : '?'}${extra}${h >= 0 ? base.slice(h) : ''}`;
  };
  const hubOpts: Parameters<typeof startHub>[0] = {
    endpoint: OBS_ENDPOINT,
    ctx: {
      build: import.meta.env.ARCWARD_BUILD ?? 'test',
      gen: GEN_VERSION,
      address: 'boot',
      quality: initialQuality.quality,
      gpu: 'unknown',
      session: crypto.randomUUID(),
    },
    ports: [],
    flushMs: 10_000,
    dev,
  };
  const tel = import.meta.env.ARCWARD_TELEMETRY === 'off' ? false : opts.telemetry;
  if (tel !== undefined) hubOpts.telemetry = tel;
  const hub = startHub(hubOpts);
  stops.push(() => hub.stop());
  obs.event('boot.obs', { ms: performance.now() - t0 });

  let stopped = false;
  let emitSize: (() => void) | undefined;
  let clearPendingUrlSync: (() => void) | undefined;
  let sendRingUpdate: ((next: AppRingUpdate) => void) | undefined;
  let abortStartView: (() => void) | undefined;
  let ringGen = 0;
  let viewReader: SnapshotViews | undefined;
  let lastView: AppViewSnapshot | null = null;
  let lastLiveSwapTick = -1;
  const SWAP_SETTLE_DIST_M = 50_000;
  const SWAP_SETTLE_ALT_M = 500;
  const SWAP_SETTLE_TIMEOUT_MS = 5_000;
  let pendingSwapTarget: {
    readonly spawn: RingPos;
    readonly circumferenceM: number;
    readonly expectedAltM: number | undefined;
    readonly deadlineMs: number;
  } | null = null;
  const isSwapSnapshotPending = (pos: RingPos): boolean => {
    const target = pendingSwapTarget;
    if (!target) return false;
    if (performance.now() >= target.deadlineMs) {
      pendingSwapTarget = null;
      return false;
    }
    const ds = Math.abs(safeAppDeltaS(pos, target.spawn, target.circumferenceM));
    const du = Math.abs(pos.u - target.spawn.u);
    const dh = target.expectedAltM !== undefined ? Math.abs(pos.h - target.expectedAltM) : 0;
    if (ds <= SWAP_SETTLE_DIST_M && du <= SWAP_SETTLE_DIST_M && dh <= SWAP_SETTLE_ALT_M) {
      pendingSwapTarget = null;
      return false;
    }
    return true;
  };
  const viewScratch = emptyViewState();
  const qualityListeners = new Set<(info: BackingResolution) => void>();
  const ringListeners = new Set<(next: AppRingUpdate) => void>();
  stops.push(() => qualityListeners.clear());
  stops.push(() => ringListeners.clear());

  // index.html fixes #game at 100vw × 100vh. Seed the swapchain without
  // flushing pending DOM changes; watchSize refines it from the device box.
  // Embedded canvases have no such layout contract.
  const viewport = opts.canvas?.id === 'game' && opts.canvas.ownerDocument?.defaultView;
  const { width, height } = viewport
    ? { width: viewport.innerWidth, height: viewport.innerHeight }
    : (opts.canvas?.getBoundingClientRect?.() ?? { width: 0, height: 0 });
  const initialScaled = scaledCanvasSizeForPreset(width, height, readDpr(), initialQuality.preset);
  let backingSize: BackingResolution = backingCanvasSizeForPreset(
    initialScaled.width,
    initialScaled.height,
    initialScaled.dpr,
    initialQuality.preset,
  );
  const updateBackingSize = (next: BackingResolution): void => {
    if (
      backingSize.quality === next.quality &&
      backingSize.preset === next.preset &&
      backingSize.width === next.width &&
      backingSize.height === next.height &&
      backingSize.dpr === next.dpr
    ) {
      return;
    }
    backingSize = next;
    for (const listener of [...qualityListeners]) {
      try {
        listener(next);
      } catch (e) {
        obs.error(e, { kind: 'app.quality-listener' });
      }
    }
  };

  let sendCameraFov: ((fovDeg: number) => void) | undefined;
  const initialFovDeg = readSavedCameraFovDeg();
  let serverOffsetMs = 0;
  const app = {
    hub,
    dev,
    ringRealTime: opts.ringRealTime === true,
    ringNowMs: () => Date.now() + serverOffsetMs,
    setServerOffsetMs: undefined as App['setServerOffsetMs'],
    address: { ring: '', overrides: {}, flags: [] } as WorldAddress,
    openedAddress: undefined as WorldAddress | undefined,
    spec: undefined as RingSpec | undefined,
    flags: [] as string[],
    quality: initialQuality.quality as Quality,
    qualityPreset: initialQuality.preset as QualityPreset,
    learnedQuality: initialQuality.reason === 'learned',
    get learnedDpr() {
      return learnedDpr;
    },
    fovDeg: initialFovDeg,
    get backingSize(): BackingResolution {
      return backingSize;
    },
    shared: false,
    render: undefined as Channel<RenderToMain, MainToRender> | undefined,
    sim: undefined as Channel<SimToMain, MainToSim> | undefined,
    input: undefined as InputHandle | undefined,
    play: undefined as ReturnType<typeof trackPlay> | undefined,
    started: started.promise,
    ringReady: ringReady.promise,
    firstFrame: firstFrame.promise,
    setQuality(quality: Quality) {
      if (stopped || (quality !== 'low' && quality !== 'high')) return;
      const nextPreset = qualityPresetFromLegacy(quality);
      if (quality === app.quality && nextPreset === app.qualityPreset) return;
      app.setQualityPreset(nextPreset);
    },
    setQualityPreset(preset: QualityPreset, setOpts?: { readonly persist?: boolean }) {
      if (stopped || !isQualityPreset(preset) || preset === app.qualityPreset) return;
      const quality = QUALITY_PRESET_BASE[preset];
      app.qualityPreset = preset;
      app.quality = quality;
      learnedDpr = undefined;
      // An automatic change must not turn a reload into an explicit URL pin.
      if (setOpts?.persist !== false) {
        keptQuality = nextQualityPresetUrlParam(
          preset,
          initialQuality.urlParam,
          initialQuality.preset,
        );
      }
      if (
        setOpts?.persist === true ||
        (opts.enableSmartQualityDefault === true && setOpts?.persist !== false)
      ) {
        saveQualityPreset(preset);
      }
      hub.setContext({ quality });
      const msg: MainToRender = { v: 1, type: 'setQuality', quality, preset };
      app.render?.send(msg);
      if (app.address.ring !== '') {
        safeReplaceState(hist, link(app.address));
      }
      emitSize?.();
      if (backingSize.quality !== quality || backingSize.preset !== preset) {
        updateBackingSize({
          quality,
          preset,
          width: backingSize.width,
          height: backingSize.height,
          dpr: effectiveDprForPreset(readDpr(), preset),
        });
      }
    },
    setFov(fovDeg: number) {
      if (stopped || typeof fovDeg !== 'number' || !Number.isFinite(fovDeg)) return;
      const clamped = clampAppFovDeg(fovDeg);
      app.fovDeg = clamped;
      sendCameraFov?.(clamped);
    },
    onQualityChange(listener: (info: BackingResolution) => void): () => void {
      if (stopped || typeof listener !== 'function') return () => {};
      qualityListeners.add(listener);
      return () => {
        qualityListeners.delete(listener);
      };
    },
    adjustSpeed(notches: number) {
      if (!stopped) app.input?.adjustSpeed?.(notches);
    },
    readLiveView(): LiveViewPose | null {
      if (stopped || !viewReader) return null;
      if (!readView(viewReader, viewScratch) || viewScratch.tick === 0) return null;
      const { ts0, s, u, h, yaw, pitch } = viewScratch;
      return { tick: viewScratch.tick, pos: { ts0, s, u, h }, look: [yaw, pitch] };
    },
    readCurrentView(): AppViewSnapshot | null {
      if (stopped || !app.spec) return null;
      if (
        viewReader &&
        readView(viewReader, viewScratch) &&
        viewScratch.tick !== 0 &&
        viewScratch.tick !== lastLiveSwapTick
      ) {
        const { ts0, s, u, h, yaw, pitch, timeS, mode } = viewScratch;
        const livePos: RingPos = { ts0, s, u, h };
        if (!isSwapSnapshotPending(livePos)) {
          return {
            pos: livePos,
            look: [yaw, pitch],
            timeS,
            mode: mode === VIEW_MODE.fly ? 'fly' : 'walk',
          };
        }
      }
      if (!lastView) return null;
      return {
        pos: { ...lastView.pos },
        look: [lastView.look[0], lastView.look[1]],
        timeS: lastView.timeS,
        mode: lastView.mode,
      };
    },
    updateRing(next: AppRingUpdate): void {
      if (
        stopped ||
        !app.spec ||
        !next ||
        typeof next !== 'object' ||
        Array.isArray(next) ||
        !next.spec ||
        !next.address ||
        !next.spawn
      ) {
        return;
      }
      ringGen += 1;
      abortStartView?.();
      abortStartView = undefined;
      app.spec = next.spec;
      app.address = next.address;
      const liveTv =
        typeof globalThis.location?.search === 'string'
          ? new URLSearchParams(globalThis.location.search).get('terrainVersion')?.trim()
          : undefined;
      keptTerrainVersion =
        next.spec.terrainVersion ??
        (liveTv === '1' ? 1 : liveTv === '2' ? 2 : keptTerrainVersion === 1 ? 1 : undefined);
      clearPendingUrlSync?.();
      safeReplaceState(hist, link(next.address));
      hub.setContext({ address: formatAddress(next.address) });
      if (viewReader && readView(viewReader, viewScratch)) {
        lastLiveSwapTick = viewScratch.tick;
      }
      pendingSwapTarget = {
        spawn: { ...next.spawn },
        circumferenceM: next.spec.circumferenceM,
        expectedAltM: next.altM,
        deadlineMs: performance.now() + SWAP_SETTLE_TIMEOUT_MS,
      };
      lastView = {
        pos: {
          ts0: next.spawn.ts0,
          s: next.spawn.s,
          u: next.spawn.u,
          h: next.altM ?? next.spawn.h,
        },
        look: [next.look[0], next.look[1]],
        timeS: next.timeS,
        mode: next.mode,
      };
      sendRingUpdate?.(next);
      ringReady.resolve();
      obs.event('ring.hot_swap', {
        from: next.fromClass,
        to: next.toClass,
        keepView: next.keepView,
        mode: next.mode,
      });
      for (const listener of [...ringListeners]) {
        try {
          listener(next);
        } catch (e) {
          obs.error(e, { kind: 'app.ring-listener' });
        }
      }
    },
    onRingChange(listener: (next: AppRingUpdate) => void): () => void {
      if (stopped || typeof listener !== 'function') return () => {};
      ringListeners.add(listener);
      return () => {
        ringListeners.delete(listener);
      };
    },
    exitPointerLock() {
      if (!stopped) app.input?.exitPointerLock?.();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      abortStartView = undefined;
      pendingSwapTarget = null;
      emitSize = undefined;
      viewReader = undefined;
      for (const s of stops.splice(0).reverse()) {
        try {
          s();
        } catch (e) {
          obs.error(e, { kind: 'app.stop' });
        }
      }
      for (const w of live.splice(0)) {
        if (w === renderWorkerRef) {
          renderStoppedPromise = stopRenderWorkerGracefully(w);
          continue;
        }
        try {
          w.terminate();
        } catch {
          // Ignore terminate failures so all remaining workers still shut down.
        }
      }
      started.resolve(false);
      ringReady.resolve();
    },
    stopAsync(): Promise<void> {
      app.stop();
      return renderStoppedPromise ?? Promise.resolve();
    },
  };

  // (2) checks.
  const ok = step('checks', () => {
    const gpu = opts.hasWebGPU ?? 'gpu' in navigator;
    if (!gpu) {
      show(opts.message, NO_WEBGPU_MESSAGE, 'error');
      obs.event('boot.no-webgpu');
      return false;
    }
    const isolated = globalThis.crossOriginIsolated === true;
    app.shared = isolated && opts.sharedMemory !== false;
    if (!isolated) obs.event('boot.not-isolated', { fallback: 'copy' });
    else if (!app.shared) obs.event('boot.shared-memory-off', { fallback: 'copy' });
    return true;
  });
  if (!ok) {
    started.resolve(false);
    ringReady.resolve();
    return app;
  }

  // (3) address and ring.
  const initialPath = stripBase(loc.pathname);
  const renderRing = (spec: RingSpec, pathname: string): MainToRender => ({
    v: 1,
    type: 'setRing',
    spec,
    buildCaptureContext: { solo: !app.address.shared, pathname },
  });
  const place = step('address', (): Place => {
    const { address, error } = readAddress(initialPath, search, random);
    if (error) {
      show(
        opts.message,
        `That link could not be opened (${error}). Here is a random ring instead.`,
        'warning',
      );
      obs.event('boot.bad-address', { error });
    }
    const linkFlags = address.flags.length > 0 ? address.flags : [...parseFlags(search)];
    const resolvedFlags = [...new Set([...linkFlags, ...(opts.workerFlags ?? [])])];
    const classAtmosphere = usesClassAtmosphere(address, resolvedFlags);
    // Forward pluggable `?gen=` world generator IDs (`archipelago-v1`, etc.) vs numeric schema versions (`2`).
    const urlGen =
      address.overrides.generator === undefined &&
      typeof address.gen === 'string' &&
      /^[a-z][a-z0-9-]*$/i.test(address.gen)
        ? address.gen.toLowerCase()
        : undefined;
    const isFresh = error !== undefined || !loc.pathname || loc.pathname === '/';
    keptTerrainVersion =
      explicitTerrainVersion ?? (address.shared ? undefined : isFresh ? 2 : undefined);
    const { spec, corrected } = buildRing(
      address.ring,
      urlGen ? { ...address.overrides, generator: urlGen } : address.overrides,
      {
        ...(classAtmosphere && { classAtmosphere: true }),
        ...(keptTerrainVersion === 2 && { terrainVersion: 2 }),
      },
    );
    let a: WorldAddress = { ...address, overrides: corrected };
    if (a.gen === spec.gen || a.gen === 'ring-v1') delete a.gen;
    let p = placeFromAddress(spec, a);
    if (!p) {
      show(
        opts.message,
        `There is no sector ${a.sector} on this ring. Starting at its first sector.`,
        'warning',
      );
      obs.event('boot.bad-sector', { sector: a.sector });
      a = withoutPlace(a);
      p = placeFromAddress(spec, a) as Place;
    }
    app.spec = spec;
    app.address = opts.ringRealTime && a.shared ? { ...a, t: undefined } : a; // One sky (79).
    app.openedAddress = a;
    app.flags = resolvedFlags;
    lastView = {
      pos: { ...p.pos, ...(p.altM !== undefined ? { h: p.altM } : {}) },
      look: [p.look[0], p.look[1]],
      timeS: timeForT(spec, p.pos, a.t ?? DEFAULT_START_DAY_FRACTION, resolvedFlags),
      mode: resolvedFlags.includes('fly') ? 'fly' : 'walk',
    };
    safeReplaceState(hist, link(a));
    const s = sectorOf(spec, p.pos);
    hub.setContext({
      address: formatAddress({ ...a, sector: s.sector, x: s.x, y: s.y }),
    });
    return p;
  });
  const spec = app.spec as RingSpec;

  let extraGenWorkersReady: Promise<void> = Promise.resolve();
  let inputReady: Promise<void> = Promise.resolve();

  // (4) snapshots and channels.
  const genCount =
    typeof opts.genWorkers === 'number' && Number.isFinite(opts.genWorkers)
      ? Math.min(MAX_GEN_WORKERS, Math.max(1, Math.floor(opts.genWorkers)))
      : genWorkerCount(navigator.hardwareConcurrency);
  let wiring:
    | {
        input: ArrayBuffer | SharedArrayBuffer;
        snapshots: SnapshotBuffers;
        simRender: MessageChannel;
        gens: MessageChannel[];
        obsPorts: MessageChannel[];
      }
    | undefined;
  try {
    wiring = step('channels', () => {
      const buf = (bytes: number) =>
        app.shared ? createSnapshotBuffer(bytes).buffer : new ArrayBuffer(bytes);
      const input = buf(INPUT_SNAPSHOT_BYTES);
      const view = buf(VIEW_SNAPSHOT_BYTES);
      const snapshots: SnapshotBuffers = {
        input: app.shared ? (input as SharedArrayBuffer) : null,
        view: app.shared ? (view as SharedArrayBuffer) : null,
      };
      if (snapshots.view) viewReader = snapshotViews(snapshots.view);
      const simRender = new MessageChannel();
      const gens = Array.from({ length: genCount }, () => new MessageChannel());
      const obsPorts = Array.from({ length: genCount + 2 }, () => new MessageChannel());
      for (const c of obsPorts) hub.addPort(c.port1);
      return { input, snapshots, simRender, gens, obsPorts };
    });

    // (5) workers.
    step('workers', () => {
      const { snapshots, simRender, gens, obsPorts } = wiring as NonNullable<typeof wiring>;
      const flags = app.flags as string[];
      const onWorkerError = (kind: string) => (ev: ErrorEvent) =>
        obs.error(ev.error ?? ev.message, { worker: kind, kind: 'worker-load' });
      const onChErr = (channel: string) => (err: Error) =>
        obs.errorFrom(err, { kind: 'transport', channel });
      const renderWorker = workers('render', 0);
      renderWorkerRef = renderWorker;
      live.push(renderWorker);
      const onRenderError = onWorkerError('render');
      renderWorker.addEventListener('error', onRenderError);
      stops.push(() => renderWorker.removeEventListener('error', onRenderError));
      const render = new Channel<RenderToMain, MainToRender>(renderWorker, {
        onError: onChErr('render'),
      });
      stops.push(() => render.close());
      app.render = render;
      // Size the backing canvas before transferring control so the OffscreenCanvas swapchain
      // initializes at full layout dimensions instead of triggering a 300x150 resize churn (#6193).
      if (backingSize.width > 0 && backingSize.height > 0) {
        if (opts.canvas.width !== backingSize.width) opts.canvas.width = backingSize.width;
        if (opts.canvas.height !== backingSize.height) opts.canvas.height = backingSize.height;
      }
      const offscreen = opts.canvas.transferControlToOffscreen();
      const renderObs = (obsPorts[0] as MessageChannel).port2;
      const genPorts = gens.map((g) => g.port1);
      const initMsg: RenderInit = {
        v: 1,
        type: 'init',
        canvas: offscreen,
        quality: app.quality,
        preset: app.qualityPreset,
        flags,
        dpr: effectiveDprForPreset(readDpr(), app.qualityPreset),
        snapshots,
        worldgen: genPorts,
        snapshotPort: simRender.port2,
        obs: renderObs,
      };
      render.send(initMsg, [offscreen, ...genPorts, simRender.port2, renderObs]);
      render.send(renderRing(spec, initialPath));
      let perfChain: Promise<void> = Promise.resolve();
      const qPerf = (fn: (m: typeof import('./skeleton/boot-deferred.ts')) => void): void => {
        perfChain = perfChain
          .then(() => import('./skeleton/boot-deferred.ts'))
          .then(
            (m) => (!stopped ? fn(m) : undefined),
            () => {},
          );
      };
      const perfSizeSink: import('@arcward/obs').Sink = {
        name: 'app-perf-device',
        write(records) {
          if (stopped || !Array.isArray(records)) return;
          for (const rec of records) {
            if (rec?.k === 'event' && rec.n === 'render.size') {
              qPerf((m) => m.recordAppRenderSize(app, rec.d));
            } else if (rec?.k === 'event' && rec.n === 'render.adapter') {
              qPerf((m) => m.recordAppRenderAdapterFlags(app, rec.d));
            }
          }
        },
      };
      hub.addSink(perfSizeSink);
      stops.push(() => hub.removeSink(perfSizeSink));
      render.on('firstFrame', () => {
        if (stopped) return;
        const ms = performance.now();
        obs.event('first-frame', { ms });
        qPerf((m) =>
          obs.event(m.PERF_DEVICE_EVENT, m.formatPerfDeviceEventFields(m.buildPerfDeviceInfo(app))),
        );
        firstFrame.resolve(ms);
      });
      render.on('ready', (m) => {
        if (stopped) return;
        qPerf((mod) => mod.recordAppRenderReady(app, m.adapter, m.features));
        hub.setContext({ gpu: gpuClass(m.adapter) });
      });
      render.on('fatal', (m) => {
        if (stopped) return;
        const { category, reason } = renderFatalReport(m.reason);
        obs.event('render.fatal', { category, reason });
        const doc = opts.message?.ownerDocument ?? globalThis.document;
        if (category === 'device-lost') {
          showDeviceLost(opts.message, doc, m.reason, opts.reload);
          return;
        }
        if (!needsGpuHelp(category)) {
          show(opts.message, `The renderer stopped: ${m.reason}`, 'error');
          return;
        }
        // No adapter or no device (#4834): a calm note at once, then the troubleshooting
        // panel in its place. If the panel cannot load, the note stays.
        show(opts.message, gpuHelpNote(reason), 'warning');
        const userAgent = globalThis.navigator?.userAgent ?? '';
        void import('./gpu-help/panel.ts').then(
          ({ showGpuHelpPanel }) => {
            if (stopped || !doc) return;
            const panel = showGpuHelpPanel(doc, {
              reason: m.reason,
              category,
              platform: gpuHelpPlatform(userAgent),
              userAgent,
            });
            if (!panel) return;
            if (opts.message) opts.message.hidden = true;
            stops.push(() => panel.remove());
          },
          () => {},
        );
      });
      const simWorker = workers('sim', 0);
      live.push(simWorker);
      if (app.ringRealTime) {
        app.setServerOffsetMs = (offsetMs) => {
          if (stopped) return;
          serverOffsetMs = offsetMs;
          simWorker.postMessage({ __arcwardServerOffsetMs: offsetMs });
        };
      }
      const onSimError = onWorkerError('sim');
      simWorker.addEventListener('error', onSimError);
      stops.push(() => simWorker.removeEventListener('error', onSimError));
      const sim = new Channel<SimToMain, MainToSim>(simWorker, { onError: onChErr('sim') });
      stops.push(() => sim.close());
      app.sim = sim;
      sim.on('ready', () => {
        if (!stopped) obs.event('sim.ready');
      });
      // For the UI and the bench, which add their own listeners through app.sim.
      for (const t of ['survey', 'pathDone', 'atlas', 'discovery'] as const) sim.on(t, () => {});
      const simObs = (obsPorts[1] as MessageChannel).port2;
      sim.send(
        { v: 1, type: 'init', flags, snapshots, snapshotPort: simRender.port1, obs: simObs },
        [simRender.port1, simObs],
      );
      sendCameraFov = (deg: number) => {
        if (stopped) return;
        try {
          simWorker.postMessage({ __arcwardCameraFov: true, fovDeg: deg });
        } catch {
          // Ignore postMessage failures on torn-down workers.
        }
      };
      stops.push(() => {
        sendCameraFov = undefined;
      });
      if (app.fovDeg !== APP_DEFAULT_FOV_DEG) {
        sendCameraFov(app.fovDeg);
      }
      const sendRing = (p: Place, expectedRingGen = ringGen) => {
        if (stopped || ringGen !== expectedRingGen) return;
        const activeSpec = app.spec ?? spec;
        const t = app.address.t ?? DEFAULT_START_DAY_FRACTION;
        const timeS = timeForT(activeSpec, p.pos, t, app.flags);
        lastView = {
          pos: { ...p.pos, ...(p.altM !== undefined ? { h: p.altM } : {}) },
          look: [p.look[0], p.look[1]],
          timeS,
          mode: app.flags.includes('fly') ? 'fly' : 'walk',
        };
        sendSimRing(sim, activeSpec, p.pos, p.look, p.altM, {
          ...(app.ringRealTime ? { nowMs: app.ringNowMs() } : {}),
          ...(!app.ringRealTime || app.address.t !== undefined ? { timeS } : {}),
        });
      };
      sendRingUpdate = (next: AppRingUpdate) => {
        if (stopped) return;
        render.send(renderRing(next.spec, stripBase(loc.pathname)));
        const clock = app.ringRealTime ? {} : { timeS: next.timeS };
        sendSimRing(sim, next.spec, next.spawn, next.look, next.altM, clock);
      };
      stops.push(() => {
        sendRingUpdate = undefined;
      });
      const gen0Idx = live.length;
      extraGenWorkersReady = spawnWorldgenPool({
        genCount,
        spawnWorker: (i) => workers('worldgen', i),
        live,
        stops,
        gens,
        obsPorts,
        flags,
        isStopped: () => stopped,
        onWorkerError,
        onAsyncError: (err) => obs.error(err, { kind: 'boot.worldgen' }),
      });

      // A link without a sector opens along the ring on `gen0` (or fallback) (#284, #6371, #6618).
      if (app.address.sector === undefined && place.altM === undefined) {
        const startGen = ringGen;
        const launch = startBareRingView({
          spec,
          place,
          hasExplicitLook: app.address.look !== undefined,
          gen0Host: realGen0Host(live[gen0Idx]),
          isCancelled: () => stopped || ringGen !== startGen,
          onPlace: (found) => sendRing(found, startGen),
          onError: (e) => obs.error(e, { kind: 'boot.start-view' }),
          onSettled: () => {
            if (abortStartView === launch.cancel) abortStartView = undefined;
            ringReady.resolve();
          },
        });
        abortStartView = launch.cancel;
        stops.push(launch.cancel);
      } else {
        sendRing(place, ringGen);
        ringReady.resolve();
      }
    });

    // (6) input, resize and the address bar.
    step('input', () => {
      const render = app.render as Channel<RenderToMain, MainToRender>;
      const sim = app.sim as Channel<SimToMain, MainToSim>;
      const activeWiring = wiring as NonNullable<typeof wiring>;
      const writer = new SnapshotWriter(activeWiring.input, {
        name: 'input',
        ports: [live[0] as Worker, live[1] as Worker],
      });
      app.play = trackPlay();
      stops.push(app.play.stop);
      const lazyInput = attachLazyInput({
        canvas: opts.canvas,
        buffer: activeWiring.input,
        onPublish: app.shared ? undefined : () => writer.publish(),
        inputOptions: opts.inputOptions,
        isStopped: () => stopped,
        onInput(input) {
          app.input = input;
        },
        onError: (err) => obs.error(err, { kind: 'boot.input' }),
      });
      inputReady = lazyInput.ready;
      stops.push(() => lazyInput.stop());

      const sizeWatcher = watchSize(
        opts.canvas,
        readDpr,
        opts.dpr === undefined,
        () => app.qualityPreset,
        (width, height, dpr) => {
          if (stopped) return;
          updateBackingSize(backingCanvasSizeForPreset(width, height, dpr, app.qualityPreset));
          render.send({ v: 1, type: 'resize', width, height, dpr });
        },
      );
      emitSize = sizeWatcher.emit;
      stops.push(sizeWatcher.stop);

      const urlSyncMs =
        typeof opts.urlSyncMs === 'number' && Number.isFinite(opts.urlSyncMs)
          ? Math.max(0, Math.min(MAX_URL_SYNC_MS, Math.floor(opts.urlSyncMs)))
          : 5000;
      const sync: Throttle<WorldAddress> = throttle((a) => {
        safeReplaceState(hist, link(a));
        app.address = a;
      }, urlSyncMs);
      clearPendingUrlSync = () => sync.stop();
      stops.push(() => {
        clearPendingUrlSync = undefined;
        sync.stop();
      });
      const onHide = () => sync.flush();
      addEventListener('pagehide', onHide);
      stops.push(() => removeEventListener('pagehide', onHide));
      // Every context change starts a new telemetry batch, so the address in it is updated
      // at most once per flush, not on every view message (issue #145).
      const obsAddressMs =
        typeof opts.obsAddressMs === 'number' &&
        Number.isFinite(opts.obsAddressMs) &&
        opts.obsAddressMs >= 0
          ? opts.obsAddressMs
          : 10_000;
      let lastObsAddress = Number.NEGATIVE_INFINITY;
      sim.on('view', (m) => {
        if (stopped) return;
        const activeSpec = app.spec;
        if (!activeSpec) return;
        if (isSwapSnapshotPending(m.pos)) return;
        lastView = {
          pos: { ...m.pos },
          look: [m.look[0], m.look[1]],
          timeS: m.timeS,
          mode: m.mode,
        };
        const a = addressFromView(activeSpec, app.address, m, app.flags);
        sync.push(a);
        const now = performance.now();
        if (now - lastObsAddress < obsAddressMs) return;
        lastObsAddress = now;
        hub.setContext({
          address: formatAddress(a),
        });
      });
    });
  } catch (err) {
    if (wiring) {
      const closePort = (p: MessagePort) => {
        try {
          p.close();
        } catch {
          // Ignore close errors on already-transferred or closed ports.
        }
      };
      closePort(wiring.simRender.port1);
      closePort(wiring.simRender.port2);
      for (const g of wiring.gens) {
        closePort(g.port1);
        closePort(g.port2);
      }
      for (const c of wiring.obsPorts) {
        closePort(c.port1);
        closePort(c.port2);
      }
    }
    app.stop();
    throw err;
  }

  // Started once gen workers spawn & input attaches; bare-ring start-view settles ringReady (#6618).
  void Promise.all([extraGenWorkersReady, inputReady]).then(() => {
    if (stopped) return;
    obs.event('boot.started', {
      ms: performance.now() - t0,
      shared: app.shared,
      genWorkers: genCount,
    });
    started.resolve(true);
  });
  return app;
}

/**
 * The ring class a new player stands on first (decision 2026-12-08-first-ring-is-small, D1).
 * Only the home page and broken links use it: a named ring's class comes from its name, and
 * "New world" draws from every class.
 */
export const FIRST_RING_CLASS = 'small';

/** The address in the URL, or a random ring of the first-ring class with the error that made it fall back. */
export function readAddress(
  pathname: string,
  search: string,
  random: () => number,
): { address: WorldAddress; error?: string } {
  const safePath = typeof pathname === 'string' ? pathname : '';
  const safeSearch = typeof search === 'string' ? search : '';
  const safeRandom = typeof random === 'function' ? random : Math.random;
  const randomRing = (): WorldAddress => {
    const a = parseAddress(`/r/${randomRingName(safeRandom)}${safeSearch}`);
    if ('error' in a) {
      return {
        ring: randomRingName(safeRandom),
        overrides: { ringClass: FIRST_RING_CLASS },
        flags: [],
      };
    }
    return { ...a, overrides: { ringClass: FIRST_RING_CLASS, ...a.overrides } };
  };
  if (safePath === '/' || safePath === '') return { address: randomRing() };
  const a = parseAddress(safePath + safeSearch);
  if ('error' in a) return { address: randomRing(), error: a.error };
  return { address: a };
}

function readCookie(): string {
  try {
    return (globalThis as { document?: { cookie: string } }).document?.cookie ?? '';
  } catch {
    return '';
  }
}

function deferred<T>(): { promise: Promise<T>; resolve(v: T): void } {
  let resolve: (v: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function withoutPlace(a: WorldAddress): WorldAddress {
  const { sector: _s, x: _x, y: _y, ...rest } = a;
  return rest;
}

/** Calls `fn` with the capped offscreen canvas size and DPR now and on every resize. */
function watchSize(
  canvas: HTMLCanvasElement,
  readDpr: () => number,
  useDeviceBox: boolean,
  getPreset: () => QualityPreset,
  fn: (width: number, height: number, dpr: number) => void,
): { stop(): void; emit(): void } {
  let lastCssWidth = 0;
  let lastCssHeight = 0;
  let lastBox: { readonly inlineSize: number; readonly blockSize: number } | undefined;
  let observed = false;

  const emit = (): void => {
    const css = observed
      ? { width: lastCssWidth, height: lastCssHeight }
      : canvas.getBoundingClientRect();
    if (css.width <= 0 || css.height <= 0) return;
    const { width, height, dpr } = scaledCanvasSizeForPreset(
      css.width,
      css.height,
      readDpr(),
      getPreset(),
      observed && useDeviceBox ? lastBox : undefined,
    );
    fn(width, height, dpr);
  };

  if (typeof ResizeObserver !== 'function') {
    return { stop: () => {}, emit };
  }
  const ro = new ResizeObserver((entries) => {
    const e = entries[entries.length - 1];
    if (!e) return;
    observed = true;
    lastCssWidth = e.contentRect.width;
    lastCssHeight = e.contentRect.height;
    const box = e.devicePixelContentBoxSize?.[0];
    lastBox = box ? { inlineSize: box.inlineSize, blockSize: box.blockSize } : undefined;
    emit();
  });
  try {
    ro.observe(canvas, { box: 'device-pixel-content-box' });
  } catch {
    try {
      ro.observe(canvas);
    } catch {
      // Ignore observe errors on synthetic canvas stubs.
    }
  }
  return {
    stop: () => {
      try {
        ro.disconnect();
      } catch {
        // Ignore disconnect errors on torn-down observers.
      }
    },
    emit,
  };
}
