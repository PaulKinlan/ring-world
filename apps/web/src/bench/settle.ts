// Pure terrain-tile settle state machine for shot-only bench/visual captures (#858).
// Keeps genuine streaming stalls failing at the base timeout while extending up to a hard cap
// when CPU-bound software WebGPU adapters are actively making forward tile upload progress.
import { type ObsRecord, tilesMetric } from '@arcward/core';
import { isSoftwareAdapterInfo } from './collect.ts';
import type { BenchAdapterInfo } from './types.ts';

/** Default first-frame timeout for shot-only bench/visual captures (ms). */
export const SHOT_FIRST_FRAME_DEFAULT_MS = 30_000;
/** Maximum `?firstFrameTimeoutMs=` override for CPU-bound SwiftShader CI captures (#2310). */
export const SHOT_FIRST_FRAME_MAX_MS = 180_000;
/** Default base settle timeout for comparison captures (ms). */
export const SHOT_SETTLE_BASE_MS = 120_000;
/** Base settle timeout when `?fullSettle=1` requests 100% upload drain (ms). */
export const SHOT_SETTLE_FULL_MS = 180_000;
/** Additional wait granted after recent forward upload progress under SwiftShader contention (ms). */
export const SHOT_SETTLE_PROGRESS_GRACE_MS = 45_000;
/** Absolute hard ceiling for tile settle wait even when uploads are still trickling (ms). */
export const SHOT_SETTLE_HARD_CAP_MS = 240_000;
/**
 * Minimum highest-priority uploads on software WebGPU adapters before a comparison capture may
 * settle once worldgen is idle (`queued === 0`). Matches hardware baselines within < 0.5%.
 */
export const SOFTWARE_UPLOADED_FLOOR = 112;

/**
 * Parses an optional `?firstFrameTimeoutMs=` query parameter, returning `[5_000, 180_000]`
 * ms or falling back to `SHOT_FIRST_FRAME_DEFAULT_MS` (`30_000` ms) when absent or invalid (#2310).
 */
export function parseShotFirstFrameTimeoutMs(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return SHOT_FIRST_FRAME_DEFAULT_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return SHOT_FIRST_FRAME_DEFAULT_MS;
  }
  return Math.max(5_000, Math.min(SHOT_FIRST_FRAME_MAX_MS, Math.round(parsed)));
}

export interface ShotSettleOptions {
  readonly fullSettle: boolean;
  readonly baseTimeoutMs?: number;
  readonly progressGraceMs?: number;
  readonly hardCapMs?: number;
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

/** Creates a deterministic terrain-tile settle tracker for `apps/web/src/bench/entry.ts`. */
export function createShotSettleTracker(opts: ShotSettleOptions): ShotSettleTracker {
  const fullSettle = opts.fullSettle;
  const baseTimeoutMs = positiveOr(
    opts.baseTimeoutMs,
    fullSettle ? SHOT_SETTLE_FULL_MS : SHOT_SETTLE_BASE_MS,
  );
  const progressGraceMs = positiveOr(opts.progressGraceMs, SHOT_SETTLE_PROGRESS_GRACE_MS);
  const hardCapMs = Math.max(baseTimeoutMs, positiveOr(opts.hardCapMs, SHOT_SETTLE_HARD_CAP_MS));
  const softwareUploadedFloor = positiveOr(opts.softwareUploadedFloor, SOFTWARE_UPLOADED_FLOOR);

  let adapter: BenchAdapterInfo = { vendor: '', architecture: '', description: '' };
  let adapterReady = false;
  const errors: string[] = [];
  let settled = false;
  let totalUploaded = 0;
  let lastResident = 0;
  let lastQueued = 0;
  let lastUploaded = 0;
  let flushes = 0;
  let lastProgressMs: number | null = null;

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
      let sawResident = false;
      let resident = 0;
      let queued = 0;
      let uploaded = 0;
      let sawError = false;
      for (const r of records) {
        if (
          r.k === 'error' &&
          (r.d?.kind === 'terrain.tile' || r.th === 'render' || r.th.startsWith('gen'))
        ) {
          errors.push(`[${r.th}] ${r.msg}`);
          settled = false;
          sawError = true;
          continue;
        }
        if (r.th !== 'render' || r.k !== 'count') continue;
        if (r.n === RESIDENT_METRIC) {
          sawResident = true;
          resident = r.v;
        } else if (r.n === QUEUED_METRIC) {
          queued = r.v;
        } else if (r.n === UPLOADED_METRIC) {
          uploaded = r.v;
        }
      }
      if (sawError) return true;
      if (!sawResident) return false;

      flushes++;
      lastResident = resident;
      lastQueued = queued;
      lastUploaded = uploaded;
      totalUploaded += uploaded;
      if (uploaded > 0 && Number.isFinite(nowMs)) {
        lastProgressMs = nowMs;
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
      const elapsedMs = Math.max(0, nowMs - waitStartMs);
      const remainingCapMs = hardCapMs - elapsedMs;
      if (
        remainingCapMs > 0 &&
        lastProgressMs !== null &&
        totalUploaded > 0 &&
        nowMs - lastProgressMs < progressGraceMs
      ) {
        const graceRemainingMs = progressGraceMs - (nowMs - lastProgressMs);
        const retryInMs = Math.max(1, Math.ceil(Math.min(graceRemainingMs, remainingCapMs)));
        return { timedOut: false, retryInMs };
      }
      const reportedMs = Math.max(baseTimeoutMs, Math.round(elapsedMs));
      return {
        timedOut: true,
        retryInMs: 0,
        message: `terrain tiles did not finish streaming within ${reportedMs} ms (flushes=${flushes}, resident=${lastResident}, queued=${lastQueued}, uploaded=${lastUploaded}, totalUploaded=${totalUploaded})`,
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
        errors,
      };
    },
  };
}
