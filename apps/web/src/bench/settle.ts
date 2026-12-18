// Pure terrain-tile settle state machine for shot-only bench/visual captures (#858).
// Keeps genuine streaming stalls failing at the base timeout while extending for as long as
// CPU-bound software WebGPU adapters keep making forward tile upload progress, bounded by the
// work done (tiles uploaded) rather than by elapsed time, which a loaded CI runner stretches.
import { type ObsRecord, tilesMetric } from '@arcward/core';
import { isSoftwareAdapterInfo } from './collect.ts';
import type { BenchAdapterInfo } from './types.ts';

/** Default first-frame timeout for hardware shot captures (ms). */
export const SHOT_FIRST_FRAME_BASE_MS = 30_000;
/** Generous first-frame timeout for CPU-bound software WebGPU adapters under parallel CI (ms, #2310). */
export const SHOT_FIRST_FRAME_SOFTWARE_MS = 90_000;
/** Minimum allowed explicit `?firstFrameTimeoutMs=` override (ms). */
export const SHOT_FIRST_FRAME_MIN_MS = 1_000;
/** Hard ceiling for explicit `?firstFrameTimeoutMs=` override (ms). */
export const SHOT_FIRST_FRAME_MAX_MS = 240_000;

/** Default base settle timeout for comparison captures (ms). */
export const SHOT_SETTLE_BASE_MS = 120_000;
/** Base settle timeout when `?fullSettle=1` requests 100% upload drain (ms). */
export const SHOT_SETTLE_FULL_MS = 180_000;
/** Additional wait granted after recent forward upload progress under SwiftShader contention (ms). */
export const SHOT_SETTLE_PROGRESS_GRACE_MS = 45_000;
/**
 * Minimum highest-priority uploads on software WebGPU adapters before a comparison capture may
 * settle once worldgen is idle (`queued === 0`). Matches hardware baselines within < 0.5%.
 */
export const SOFTWARE_UPLOADED_FLOOR = 112;
/**
 * Work bound for a settle wait that keeps making upload progress: a scene that settles uploads
 * about `SOFTWARE_UPLOADED_FLOOR` tiles, so uploading this many without settling means the
 * streamer is churning rather than converging, and the wait gives up whatever the clock says.
 */
export const SHOT_SETTLE_MAX_UPLOADS = 4 * SOFTWARE_UPLOADED_FLOOR;
/**
 * Stall bound, counted in work: this many consecutive render flushes with no tile uploaded means
 * streaming has stopped. Counting flushes (not seconds) keeps a CPU-starved runner, which flushes
 * rarely, from being judged stalled while it is still converging.
 */
export const SHOT_SETTLE_STALL_FLUSHES = 8;

export interface ShotSettleOptions {
  readonly fullSettle: boolean;
  readonly baseTimeoutMs?: number;
  readonly progressGraceMs?: number;
  readonly maxTotalUploads?: number;
  readonly stallFlushes?: number;
  readonly softwareUploadedFloor?: number;
}

export interface ShotSettleSnapshot {
  readonly settled: boolean;
  readonly flushes: number;
  readonly resident: number;
  readonly queued: number;
  readonly uploaded: number;
  readonly totalUploaded: number;
  readonly lastProgressMs: number | null;
  readonly errors: readonly string[];
}

export interface ShotSettleDecision {
  /** True when the wait should terminate with a timeout error; false to re-arm for `retryInMs`. */
  readonly timedOut: boolean;
  /** Milliseconds until the next timeout check when `timedOut === false`. */
  readonly retryInMs: number;
  /** Formatted diagnostic error message when `timedOut === true`. */
  readonly message?: string;
}

export interface ShotSettleTracker {
  setAdapter(adapter: BenchAdapterInfo): void;
  recordFatal(reason: string): void;
  ingest(records: readonly ObsRecord[], nowMs: number): boolean;
  evaluateTimeout(waitStartMs: number, nowMs: number): ShotSettleDecision;
  snapshot(): ShotSettleSnapshot;
}

const RESIDENT_METRIC = tilesMetric('resident');
const QUEUED_METRIC = tilesMetric('queued');
const UPLOADED_METRIC = tilesMetric('uploaded');

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function hasAdapterMetadata(adapter: BenchAdapterInfo | undefined): adapter is BenchAdapterInfo {
  if (!adapter || typeof adapter !== 'object') return false;
  return Boolean(
    adapter.vendor?.trim() ||
      adapter.architecture?.trim() ||
      adapter.description?.trim() ||
      adapter.device?.trim(),
  );
}

/**
 * Resolves the shot-only `firstFrame` wait deadline (`apps/web/src/bench/entry.ts`, #2310).
 * Honors an explicit finite `?firstFrameTimeoutMs=` query override (clamped to `[1 s, 240 s]`),
 * otherwise grants `90 s` on known software WebGPU adapters (SwiftShader/llvmpipe under parallel
 * CI pipeline compilation) and `30 s` on hardware adapters.
 */
export function resolveShotFirstFrameTimeoutMs(
  rawParam: string | null | undefined,
  adapter?: BenchAdapterInfo,
): number {
  if (typeof rawParam === 'string' && rawParam.trim().length > 0) {
    const parsed = Number(rawParam);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(
        SHOT_FIRST_FRAME_MIN_MS,
        Math.min(SHOT_FIRST_FRAME_MAX_MS, Math.round(parsed)),
      );
    }
  }
  if (hasAdapterMetadata(adapter) && isSoftwareAdapterInfo(adapter)) {
    return SHOT_FIRST_FRAME_SOFTWARE_MS;
  }
  return SHOT_FIRST_FRAME_BASE_MS;
}

/** Creates a deterministic terrain-tile settle tracker for `apps/web/src/bench/entry.ts`. */
export function createShotSettleTracker(opts: ShotSettleOptions): ShotSettleTracker {
  const safeOpts: Partial<ShotSettleOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const fullSettle = Boolean(safeOpts.fullSettle);
  const baseTimeoutMs = positiveOr(
    safeOpts.baseTimeoutMs,
    fullSettle ? SHOT_SETTLE_FULL_MS : SHOT_SETTLE_BASE_MS,
  );
  const progressGraceMs = positiveOr(safeOpts.progressGraceMs, SHOT_SETTLE_PROGRESS_GRACE_MS);
  const maxTotalUploads = positiveOr(safeOpts.maxTotalUploads, SHOT_SETTLE_MAX_UPLOADS);
  const stallFlushes = positiveOr(safeOpts.stallFlushes, SHOT_SETTLE_STALL_FLUSHES);
  const softwareUploadedFloor = positiveOr(safeOpts.softwareUploadedFloor, SOFTWARE_UPLOADED_FLOOR);

  let adapter: BenchAdapterInfo = { vendor: '', architecture: '', description: '' };
  let adapterReady = false;
  const errors: string[] = [];
  let settled = false;
  let totalUploaded = 0;
  let lastResident = 0;
  let lastQueued = 0;
  let lastUploaded = 0;
  // Receipt time of any render telemetry, diagnostic only. Only resident samples count as flushes.
  let lastRenderMs: number | null = null;
  let flushes = 0;
  let lastProgressMs: number | null = null;
  let lastFlushMs: number | null = null;
  let flushesSinceProgress = 0;

  return {
    setAdapter(next: BenchAdapterInfo): void {
      adapterReady = true;
      adapter = next;
    },

    recordFatal(reason: string): void {
      errors.push(reason);
      settled = false;
    },

    ingest(records: readonly ObsRecord[], nowMs: number): boolean {
      if (!Array.isArray(records)) return false;
      let sawResident = false;
      let resident = 0;
      let queued = 0;
      let uploaded = 0;
      let sawError = false;
      for (const r of records) {
        if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.th !== 'string') continue;
        if (
          r.k === 'error' &&
          (r.d?.kind === 'terrain.tile' || r.th === 'render' || r.th.startsWith('gen'))
        ) {
          errors.push(`[${r.th}] ${String(r.msg ?? '')}`);
          settled = false;
          sawError = true;
          continue;
        }
        if (r.th !== 'render') continue;
        if (Number.isFinite(nowMs)) lastRenderMs = nowMs;
        if (r.k !== 'count' || !Number.isFinite(r.v)) continue;
        if (r.n === RESIDENT_METRIC) {
          sawResident = true;
          resident = Math.max(0, r.v);
        } else if (r.n === QUEUED_METRIC) {
          queued = Math.max(0, r.v);
        } else if (r.n === UPLOADED_METRIC) {
          uploaded = Math.max(0, r.v);
        }
      }
      if (sawError) return true;
      if (!sawResident) return false;

      flushes++;
      lastResident = resident;
      lastQueued = queued;
      lastUploaded = uploaded;
      totalUploaded += uploaded;
      if (Number.isFinite(nowMs)) lastFlushMs = nowMs;
      if (uploaded > 0) {
        flushesSinceProgress = 0;
        if (Number.isFinite(nowMs)) lastProgressMs = nowMs;
      } else {
        flushesSinceProgress++;
      }

      const softwareReady =
        !fullSettle &&
        adapterReady &&
        isSoftwareAdapterInfo(adapter) &&
        totalUploaded >= softwareUploadedFloor;
      if (
        errors.length === 0 &&
        resident > 0 &&
        queued === 0 &&
        (uploaded === 0 || softwareReady)
      ) {
        settled = true;
        return true;
      }
      settled = false;
      return false;
    },

    evaluateTimeout(waitStartMs: number, nowMs: number): ShotSettleDecision {
      const safeStart = Number.isFinite(waitStartMs) ? waitStartMs : 0;
      const safeNow = Number.isFinite(nowMs) ? nowMs : safeStart;
      const elapsedMs = Math.max(0, safeNow - safeStart);
      // Keep waiting while the renderer is alive (it flushed within the base window) and streaming
      // is making progress: fewer than `stallFlushes` flushes since the last upload, and not so
      // many uploads that the streamer is churning instead of converging.
      const alive = lastFlushMs !== null && safeNow - lastFlushMs < baseTimeoutMs;
      if (
        alive &&
        lastProgressMs !== null &&
        totalUploaded > 0 &&
        totalUploaded <= maxTotalUploads &&
        flushesSinceProgress < stallFlushes
      ) {
        return { timedOut: false, retryInMs: progressGraceMs };
      }
      const reportedMs = Math.max(baseTimeoutMs, Math.round(elapsedMs));
      const lastRenderAgeMs =
        lastRenderMs === null ? 'none' : Math.max(0, Math.round(safeNow - lastRenderMs));
      return {
        timedOut: true,
        retryInMs: 0,
        message: `terrain tiles did not finish streaming within ${reportedMs} ms (flushes=${flushes}, resident=${lastResident}, queued=${lastQueued}, uploaded=${lastUploaded}, totalUploaded=${totalUploaded}, lastRenderAgeMs=${lastRenderAgeMs})`,
      };
    },

    snapshot(): ShotSettleSnapshot {
      return {
        settled,
        flushes,
        resident: lastResident,
        queued: lastQueued,
        uploaded: lastUploaded,
        totalUploaded,
        lastProgressMs,
        errors: [...errors],
      };
    },
  };
}
