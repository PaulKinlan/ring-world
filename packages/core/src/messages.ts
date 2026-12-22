// Every message between threads (plan section 6). Each has `v: 1` and a `type`.
// Arrays inside TileData and OverviewData travel in the transfer list, not copied.
import type { RingPos, TileKey } from './coords.ts';
import type { CraftTelemetry, CraftTier } from './craft.ts';
import type {
  AtlasEntry,
  AtlasSnapshot,
  FeatureKind,
  FeatureRef,
  SectorFeatures,
} from './explore.ts';
import type { MigrationForecastRequest, MigrationForecastResult } from './forecast.ts';
import type { GrovePlantsJob, PlantingsUpdate } from './groves.ts';
import type { HullWalkCommand, HullWalkRenderView, HullWalkUpdate } from './hull-walk.ts';
import type { Quality } from './ids.ts';
import type { ObsRecord } from './obs.ts';
import type { PlantJob, PlantJobResult } from './plants.ts';
import type { OutputRange, QualityPreset } from './quality.ts';
import type {
  ActiveRenderBackend,
  RenderBackendPreference,
  RenderFallbackReason,
} from './render-backend/index.ts';
import type { RingFaultId } from './ring-faults.ts';
import type { RingKey, RingSpec } from './ring-spec.ts';
import type {
  ResolvedSidekickRef,
  SidekickAddress,
  SidekickEvent,
  SidekickRef,
  SidekickRenderUpdate,
  SidekickSnapshot,
  SidekickState,
  SidekickTask,
} from './sidekick.ts';
import type {
  SidekickBuildJobMessage,
  SidekickJobStateMessage,
  SidekickJobStopMessage,
} from './sidekick-build/index.ts';
import type { WaterKind } from './water.ts';
import type { MaterialId, OverviewData, TileData } from './worldgen.ts';

export const PROTOCOL_VERSION = 1;
type M<T extends string, P = object> = { v: 1; type: T } & P;

/** Shared-memory snapshots; null when not cross-origin isolated (then copies come by `snapshot` messages). */
export interface SnapshotBuffers {
  input: SharedArrayBuffer | null;
  view: SharedArrayBuffer | null;
}

// main -> render
export type RenderInit = M<
  'init',
  {
    canvas: OffscreenCanvas;
    quality: Quality;
    preset?: QualityPreset;
    /** What the screen can show (42-hdr-sky). Absent: `standard`. */
    outputRange?: OutputRange;
    /** The player's HDR strength, 1..4 (`clampHdrHeadroom`). Absent: 1, off. */
    hdrHeadroom?: number;
    /** Requested renderer backend (`78-non-webgpu-mobile-fallback.md`). Absent defaults to `'webgpu'`. */
    backend?: RenderBackendPreference;
    flags: string[];
    dpr: number;
    snapshots: SnapshotBuffers;
    /** One port per worldgen worker, for the job pool. */
    worldgen: MessagePort[];
    /** Receives view copies from sim when snapshots.view is null. Input copies come from main as `snapshot` messages. */
    snapshotPort: MessagePort;
    obs: MessagePort;
  }
>;
/** Visualization mode for `?flags=shader-debug` (`ShaderDebugPass`). */
export type ShaderDebugMode = 'split' | 'depth' | 'normals' | 'distance';

/** 1×1 depth/normal readback snapshot from the active render depth target (#265). */
export interface ShaderDebugProbe {
  readonly normX: number;
  readonly normY: number;
  /** Reversed-Z raw depth in `[0, 1]` (`0` = far/sky). */
  readonly depth: number;
  /** Linear view distance in metres (`Infinity` on sky). */
  readonly distanceM: number;
  /** Camera-relative world offset in metres, or `null` on sky. */
  readonly worldPos: readonly [number, number, number] | null;
  /** Reconstructed outward surface normal in `(s, u, h)` coordinates, or `null` on sky. */
  readonly normal: readonly [number, number, number] | null;
}

/** Request a one-shot clean frame readback from the render worker for postcard export (#251). */
export interface FrameCaptureRequest {
  readonly id: number;
  /** Output scale relative to the current drawing-buffer dimensions (`1` or `2`). Default `1`. */
  readonly scale?: 1 | 2;
  /** Maximum width or height in pixels after scaling (clamped by renderer). Default `4096`. */
  readonly maxDim?: number;
}

/** Result of a `captureFrame` readback; `rgba` holds tightly packed RGBA8 sRGB bytes. */
export interface FrameCaptureResult {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  /** Zero-copy transferable `width * height * 4` RGBA8 buffer, or `null` on failure. */
  readonly rgba: ArrayBuffer | null;
  readonly error?: string;
}

/** One verified solo fault, not a save row or a simulated light override. */
export interface WaterHouseSite {
  readonly faultId: RingFaultId;
  /** Footprint centre. The sole supported fixture has a fixed primary bearing of 0°. */
  readonly pos: RingPos;
  /** Saved repair state: false keeps the inlet blocked; true restores it open. */
  readonly completed: boolean;
}

/** Design 77 §7. Page-owned placement journal, never a brain-provided camera or blueprint. */
export interface SidekickBuildCaptureRequest {
  /** Unique request id, including across refine passes and ring changes. */
  readonly id: number;
  readonly ringKey: RingKey;
  readonly job: {
    readonly id: string;
    readonly phase: 'checking' | 'done';
    readonly partsPlaced: number;
  };
  /** One bounding sphere in ring metres per committed part of this job, excluding skipped steps. */
  readonly parts: readonly (RingPos & { readonly radius: number })[];
}

export type MainToRender =
  | RenderInit
  | M<'resize', { width: number; height: number; dpr: number }>
  | M<
      'setRing',
      {
        spec: RingSpec;
        /** Trusted page state, replaced on every setRing. Missing, shared or /w/ denies build capture. */
        buildCaptureContext?: { readonly solo: boolean; readonly pathname: string };
      }
    >
  /**
   * `outputRange` and `hdrHeadroom` (42-hdr-sky) ride here because this is the settings
   * message: the page sends it again when the screen or the player's choice changes.
   * Absent: `standard` and 1 (off).
   */
  | M<
      'setQuality',
      { quality: Quality; preset?: QualityPreset; outputRange?: OutputRange; hdrHeadroom?: number }
    >
  /** Switch `?flags=shader-debug` pass visualization mode or split position live (#265). */
  | M<'setShaderDebug', { mode: ShaderDebugMode; splitX?: number }>
  /** Request a 1×1 pixel depth/normal probe at normalized `[0, 1]` viewport coordinates (#265). */
  | M<'probeShaderDebug', { normX: number; normY: number }>
  /** Update the 24-bit repaired Scheme C artificial-light segment bitmask (#264). */
  | M<'setArtificialRepairs', { repairedMask: number }>
  /**
   * Optional solo channel, initially empty. No message (including mask-only updates)
   * leaves it unchanged. For the current ring only, replace the snapshot or clear
   * with null. Replays are idempotent, not repair events. Reset on ring change.
   */
  | M<'setWaterHouseSite', { ringKey: RingKey; site: WaterHouseSite | null }>
  /** Update the ring's live spin speed (m/s) without reloading or rebuilding passes. */
  | M<'setSpin', { spinMps: number }>
  /** Request a one-shot HUD-free frame readback without keeping persistent swapchain `COPY_SRC` (#251). */
  | M<'captureFrame', FrameCaptureRequest>
  /** Sidekick plan image (39 §4); renderer bounds the long edge to 256–512 px. */
  | M<'captureForSidekick', { id: number; maxDim: number; hideAuthoredBy: 'others' | 'none' }>
  /** Requires active solo context, matching ring, sidekick and sidekick-build through delivery. */
  | M<'captureSidekickBuild', SidekickBuildCaptureRequest>
  /** Bounded render-only drone pose, mode, work indicator, and clear signal (`?flags=sidekick`, #5765). */
  | M<'setSidekickState', SidekickRenderUpdate>
  /** Forward bounded craft telemetry to the render worker behind `?flags=craft` (#331). */
  | M<'setCraftState', CraftTelemetry>
  /**
   * A ring's planted groves, the whole list each time, behind `?flags=seed-carrying`
   * (design 56, `contract-planted-groves`).
   */
  | M<'setPlantings', PlantingsUpdate>
  /** Update the exterior hull-walk view for `HullPass` (`null` when inside, design 60, #4954). */
  | M<'setHullView', { readonly view: HullWalkRenderView | null }>
  /** Input copies, only when snapshots.input is null. */
  | SnapshotCopy;

// render -> main
export type RenderToMain =
  | M<
      'ready',
      {
        adapter: Record<string, string>;
        features: string[];
        /** Active renderer backend (`78-non-webgpu-mobile-fallback.md`). Absent: `'webgpu'`. */
        backend?: ActiveRenderBackend;
        /** Closed-vocabulary reason when a fallback or override selected the backend. */
        fallbackReason?: RenderFallbackReason;
      }
    >
  | M<'firstFrame', { ms: number }>
  | M<'fatal', { reason: string }>
  /** Result of the latest `probeShaderDebug` readback (#265). */
  | M<'shaderDebugProbe', ShaderDebugProbe>
  /** Result of a one-shot `captureFrame` readback request (#251). */
  | M<'capturedFrame', FrameCaptureResult>
  /** Transfer `webp` with the matching capture request id. */
  | M<'sidekickCapture', { id: number; webp: ArrayBuffer }>
  /** Transfer both views together for the request id; null on denial, stale context or failure. */
  | M<'sidekickBuildCapture', { id: number; webps: readonly [ArrayBuffer, ArrayBuffer] | null }>;

// main -> sim
export type SimInit = M<
  'init',
  {
    flags: string[];
    snapshots: SnapshotBuffers;
    /** Where sim posts view copies when snapshots are null (the render worker). */
    snapshotPort: MessagePort;
    obs: MessagePort;
  }
>;
export type MainToSim =
  | SimInit
  /** `look` is [yaw, pitch] in radians everywhere in messages (addresses use degrees). */
  | M<'setRing', { spec: RingSpec; spawn: RingPos; look: [number, number]; altM?: number }>
  | M<'setTimeScale', { x: number }>
  | M<'setTime', { timeS: number }>
  /**
   * Ring time (61). `real`: the clock follows the real clock (`nowMs`, Unix ms, defaults to
   * the worker's own clock) and `setTime`/`setTimeScale` act on a viewing offset (a preview).
   * `free`: the clock as before (the default; benches and tests stay here).
   */
  | M<'setClockMode', { mode: 'free' | 'real'; nowMs?: number }>
  /** Clear the viewing offset and the time scale: leave the preview (61). No-op in `free`. */
  | M<'returnToNow'>
  | M<'setSpin', { spinMps: number }>
  | M<'teleport', { pos: RingPos; look: [number, number] }>
  | M<'setMode', { mode: 'walk' | 'fly' }>
  /** Set fly speed directly to `10 ** speedLog10` m/s (sim clamps to its supported range). */
  | M<'setFlySpeed', { speedLog10: number }>
  /** Execute a debug transport hop directly against sim's current pose, preserving look. */
  | M<'debugHop', DebugHop>
  /** Benchmarks and scripted cameras: sim moves the view along the keyframes, ignoring input. */
  | M<'followPath', { keyframes: PathKeyframe[] }>
  /** Restore the saved atlas for the active ring, or clear with `null` (20). */
  | M<'loadAtlas', { snapshot: AtlasSnapshot | null }>
  /** Place a waypoint at a ring position, optionally anchored to a notable feature (20). */
  | M<'setWaypoint', { pos: RingPos; label: string; feature?: FeatureRef }>
  /** Remove an active waypoint by id (20). */
  | M<'clearWaypoint', { id: number }>
  /** Repair one faulted Scheme C artificial-light segment (`0..23`) (#264). */
  | M<'repairArtificialSegment', { segmentIndex: number }>
  /** Request a compact deterministic 30-second input-ring crash replay snapshot (#181). */
  | M<'exportCrashReplay', { id: number }>
  /** Switch the player's active craft tier behind `?flags=craft` (#331). */
  | M<'setCraftTier', { tier: CraftTier }>
  /** Update craft comfort options (`reducedMotion`) behind `?flags=craft` (#331). */
  | M<'setCraftOptions', { reducedMotion?: boolean }>
  /** Ask when migrations pass the given places; answered by `migrationForecast` (46, #5053). */
  | M<'forecastMigrations', MigrationForecastRequest>
  /** Control the hull walk (cycle out/in, tether recall, comfort settings) behind `?flags=hull-walk` (60, #4954). */
  | M<'hullWalk', HullWalkCommand>
  /** Deterministic sidekick commands behind `?flags=sidekick` (39 §3). */
  | M<'sidekickSpawn', SidekickAddress>
  | M<'sidekickTask', { task: SidekickTask }>
  | M<'sidekickRecall', SidekickAddress>
  | M<'sidekickUndo', SidekickAddress & { taskId: string }>
  | M<'resolveRefs', SidekickAddress & { id: number; refs: readonly SidekickRef[] }>
  | M<'sidekickSnapshotRequest', SidekickAddress & { id: number }>
  | M<'sidekickRestore', { snapshot: SidekickSnapshot }>
  /** One streamed build step (place or modify) behind `?flags=sidekick-build` (77 §§1–2, #7187). */
  | SidekickBuildJobMessage
  /** Stop a build job; parts already placed stay (77 §1). */
  | SidekickJobStopMessage
  /** Input copies, only when snapshots.input is null. */
  | SnapshotCopy;

/**
 * A sim-relative debug transport hop executed against sim's live pose so hops do not suffer
 * snapshot lag or travel deltas on main. All variants preserve the current look direction.
 */
export type DebugHop =
  /** Land on dry walkable ground near the current sim position (walk mode, or fly over water). */
  | { kind: 'ground' }
  /** Switch to fly mode and shift the current sim position by `(ds, du, dh)` metres (wrapping `s`). */
  | { kind: 'offset'; ds?: number; du?: number; dh?: number }
  /** Switch to fly mode and jump to absolute altitude `altM` metres above the current `(s, u)`. */
  | { kind: 'altitude'; altM: number };

/** A point on a scripted camera path. Positions are interpolated with deltaPosS, so paths may cross s = 0. */
export interface PathKeyframe {
  /** Seconds of real time from the start of the path. */
  atS: number;
  pos: RingPos;
  look: [number, number];
}

/** Fault classification for a Scheme C artificial-light spine segment (#264). */
export type ArtificialSegmentFault = 'nominal' | 'brownout' | 'flicker' | 'dead';

/** Diagnostic metadata when a survey ray hits the overhead artificial-light spine (#264). */
export interface SurveyArtificialSegment {
  /** Zero-based segment index (`0..23`). */
  readonly segmentIndex: number;
  /** One-based display segment number (`1..24`). */
  readonly segmentNumber: number;
  readonly fault: ArtificialSegmentFault;
  /** Local ring artificial-light condition percentage (`0..100`). */
  readonly conditionPct: number;
  /** Effective segment health in `[0, 1]`. */
  readonly health: number;
  /** Lateral off-axis distance from the spine centerline in metres. */
  readonly offAxisM: number;
  readonly repaired: boolean;
}

export interface SurveyResult {
  kind: 'ground' | 'arch' | 'sky';
  sector?: string;
  material?: MaterialId;
  distanceM?: number;
  /** Set when the ray lands on water: what kind, and how deep it is at that point (35). */
  water?: { kind: Exclude<WaterKind, 'none'>; depthM: number };
  /** Set when the ray snaps to a notable feature (20). */
  feature?: { ref: FeatureRef; kind: FeatureKind; nameSeed: number; discovered: boolean };
  /** Set when the upward ray intersects the overhead `axis-line` / `track-sun` spine (#264). */
  artificial?: SurveyArtificialSegment;
}

// sim -> main
export type SimToMain =
  | M<'ready'>
  | M<
      'view',
      {
        pos: RingPos;
        look: [number, number];
        timeS: number;
        mode: 'walk' | 'fly';
        /** log10 of the selected unboosted fly speed in m/s, not the current velocity. */
        flySpeedLog10?: number;
        /** Ring time now (61): the time that counts. Present only in the clock's `real` mode. */
        ringNowS?: number;
        /** True when `timeS` is a preview (differs from `ringNowS`). Only in `real` mode. */
        previewing?: boolean;
        spinMps?: number;
        gravityG?: number;
        effectiveG?: number;
        /** World position of the player's single uncollected dropped pack (Design 75 §6, #5965). */
        droppedPack?: { pos: RingPos };
      }
    >
  | M<'survey', SurveyResult>
  | M<'pathDone'>
  /** Emitted when sim records a newly discovered notable feature (20). */
  | M<'discovery', { entry: AtlasEntry }>
  /** Current ring atlas, sent after `loadAtlas` and on each change at most once a second (20). */
  | M<'atlas', { snapshot: AtlasSnapshot }>
  /** Updated 24-bit repaired Scheme C artificial-light segment bitmask (#264). */
  | M<'artificialRepairs', { repairedMask: number }>
  /** Compact base64url deterministic crash replay snapshot from sim's input ring (#181). */
  | M<'crashReplay', { id: number; encoded: string; byteLength: number; error?: string }>
  /** Bounded craft HUD telemetry emitted by sim while `?flags=craft` is active (#331). */
  | M<'craft', CraftTelemetry>
  /** The answer to a `forecastMigrations` request, with the same `id` (46, #5053). */
  | M<'migrationForecast', MigrationForecastResult>
  /** Hull-walk live state and events (`released`, `tetherReturn`) behind `?flags=hull-walk` (60, #4954). */
  | M<'hullWalkState', HullWalkUpdate>
  | M<'sidekickState', SidekickState>
  | M<'sidekickEvent', SidekickEvent>
  /** Build job phase and progress for the owner's job card (77 §1, #7187). */
  | SidekickJobStateMessage
  /** Echo the matching request id for bindings and snapshots. */
  | M<'refsResolved', SidekickAddress & { id: number; refs: readonly ResolvedSidekickRef[] }>
  | M<'sidekickSnapshot', { id: number; snapshot: SidekickSnapshot }>;

// main -> each worldgen worker, once
export type MainToGen = M<
  'init',
  {
    /** 0-based; the worker's ThreadId is `gen${index}`. */
    index: number;
    flags: string[];
    /** The other end is in the render worker's job pool. */
    jobs: MessagePort;
    obs: MessagePort;
  }
>;

// render -> worldgen. Jobs travel through @arcward/transport's JobPool, which wraps each
// one in its own envelope and carries the job number, priority, cancellation and failure
// itself, so the types here are only the payload and the result.

/** Sent to every worldgen worker with JobPool.broadcast() when the ring changes. */
export type GenBroadcast = M<'setRing', { spec: RingSpec }>;

/** What render asks a worldgen worker for: the payload of a transport job. */
export type GenJob =
  | { kind: 'genTile'; ringKey: RingKey; key: TileKey }
  | {
      kind: 'genOverview';
      ringKey: RingKey;
      width: number;
      height: number;
      /** The rows to make, [start, end), so the pool can split one overview over workers. */
      rows: [number, number];
    }
  | PlantJob
  /** A plant tile with planted groves laid over it, behind `?flags=seed-carrying` (56). */
  | GrovePlantsJob
  /** The rivers, lakes and seas of one province (35). */
  | { kind: 'genWaterNetwork'; ringKey: RingKey; provinceId: number }
  /** Ranked notable features of one sector (20). */
  | { kind: 'genSectorFeatures'; ringKey: RingKey; i: number; j: number };

/** What a job resolves to. Typed arrays and buffers inside `data` travel in the transfer list. */
export type GenResult =
  | { kind: 'tile'; data: TileData }
  | { kind: 'overview'; data: OverviewData }
  | PlantJobResult
  /** An opaque network: worldgen owns the layout of `data`. `byteLength` survives the transfer. */
  | {
      kind: 'waterNetwork';
      ringKey: RingKey;
      provinceId: number;
      data: ArrayBuffer;
      byteLength: number;
    }
  /** Ranked notable features for one sector, sorted by `score` descending (20). */
  | { kind: 'sectorFeatures'; data: SectorFeatures };

/** The result type for a given job, for typing a pool: `JobPool<GenJob, GenResult>`. */
export type GenResultOf<J extends GenJob> = J extends { kind: 'genTile' }
  ? Extract<GenResult, { kind: 'tile' }>
  : J extends { kind: 'genOverview' }
    ? Extract<GenResult, { kind: 'overview' }>
    : J extends { kind: 'genPlants' } | { kind: 'genGrovePlants' }
      ? Extract<GenResult, { kind: 'plants' }>
      : J extends { kind: 'genTreeMesh' }
        ? Extract<GenResult, { kind: 'treeMesh' }>
        : J extends { kind: 'genWaterNetwork' }
          ? Extract<GenResult, { kind: 'waterNetwork' }>
          : J extends { kind: 'genSectorFeatures' }
            ? Extract<GenResult, { kind: 'sectorFeatures' }>
            : never;

// copy fallback for snapshots when shared memory is unavailable
export type SnapshotCopy = M<'snapshot', { name: 'input' | 'view'; buffer: ArrayBuffer }>;

// every thread -> main hub; the hub adds the context
export type ObsPortMessage = M<'obs', { records: ObsRecord[] }>;

export type AnyMessage =
  | MainToRender
  | RenderToMain
  | MainToSim
  | SimToMain
  | MainToGen
  | GenBroadcast
  | SnapshotCopy
  | ObsPortMessage;

/** Every message type. The compiler fails this table if a union above gains or loses a type. */
const MESSAGE_TYPES: Record<AnyMessage['type'], true> = {
  init: true,
  resize: true,
  setRing: true,
  setQuality: true,
  setShaderDebug: true,
  probeShaderDebug: true,
  shaderDebugProbe: true,
  setArtificialRepairs: true,
  setWaterHouseSite: true,
  setSpin: true,
  setCraftState: true,
  setPlantings: true,
  setHullView: true,
  captureFrame: true,
  capturedFrame: true,
  captureForSidekick: true,
  captureSidekickBuild: true,
  sidekickBuildCapture: true,
  setSidekickState: true,
  sidekickCapture: true,
  snapshot: true,
  ready: true,
  firstFrame: true,
  fatal: true,
  setTimeScale: true,
  setTime: true,
  setClockMode: true,
  returnToNow: true,
  teleport: true,
  setMode: true,
  setFlySpeed: true,
  debugHop: true,
  followPath: true,
  loadAtlas: true,
  setWaypoint: true,
  clearWaypoint: true,
  repairArtificialSegment: true,
  exportCrashReplay: true,
  setCraftTier: true,
  setCraftOptions: true,
  forecastMigrations: true,
  hullWalk: true,
  sidekickSpawn: true,
  sidekickTask: true,
  sidekickRecall: true,
  sidekickUndo: true,
  resolveRefs: true,
  sidekickSnapshotRequest: true,
  sidekickRestore: true,
  sidekickBuildJob: true,
  sidekickJobStop: true,
  view: true,
  survey: true,
  pathDone: true,
  discovery: true,
  atlas: true,
  artificialRepairs: true,
  crashReplay: true,
  craft: true,
  migrationForecast: true,
  hullWalkState: true,
  sidekickState: true,
  sidekickEvent: true,
  sidekickJobState: true,
  refsResolved: true,
  sidekickSnapshot: true,
  obs: true,
};

/** What every message has, whatever its type. */
export interface MessageEnvelope {
  v: typeof PROTOCOL_VERSION;
  type: string;
}

/** True if `x` has the envelope of the current protocol version. Says nothing about its type. */
export function isEnvelope(x: unknown): x is MessageEnvelope {
  return (
    typeof x === 'object' &&
    x !== null &&
    (x as { v?: unknown }).v === PROTOCOL_VERSION &&
    typeof (x as { type?: unknown }).type === 'string'
  );
}

/**
 * True if `x` has the current envelope and a known message type. The payload fields are
 * not checked: ports only ever connect our own threads, built from the same commit, so a
 * wrong payload is a bug for the type checker and tests, not something to guard at run
 * time. Use this to route by `type`; do not use it on data from outside the page.
 */
export function isMessage(x: unknown): x is AnyMessage {
  return isEnvelope(x) && Object.hasOwn(MESSAGE_TYPES, x.type);
}
