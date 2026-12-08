import type { Quality, ThreadId } from './ids.ts';

/** Attached once per batch by the hub; every record inherits it (08). */
export interface ObsContext {
  build: string;
  gen: string;
  /** World address or, per docs/design/32, its privacy-safe form (ring seed, not typed name). */
  address: string;
  quality: Quality;
  gpu: string;
  /** Random per visit. */
  session: string;
}

export type ObsRecord =
  | { k: 'span'; n: string; th: ThreadId; t0: number; d: number }
  | {
      k: 'hist';
      n: string;
      th: ThreadId;
      t: number;
      count: number;
      p50: number;
      p95: number;
      p99: number;
      max: number;
    }
  | { k: 'count'; n: string; th: ThreadId; t: number; v: number }
  | { k: 'event'; n: string; th: ThreadId; t: number; d?: Record<string, unknown> }
  | {
      k: 'error';
      th: ThreadId;
      t: number;
      msg: string;
      stack?: string;
      src?: string;
      d?: Record<string, unknown>;
    };

/** What the hub sends to the collector's /_/obs route. At most 64 KB of JSON. */
export interface ObsBatch {
  v: 1;
  ctx: ObsContext;
  records: ObsRecord[];
}

export const OBS_MAX_BATCH_BYTES = 65536;
export const OBS_ENDPOINT = '/_/obs';
export const REPORTS_ENDPOINT = '/_/reports';
