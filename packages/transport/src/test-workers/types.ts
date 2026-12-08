// Message types shared by the test workers and the browser tests.
export type ToEcho =
  | { v: 1; type: 'add'; a: number; b: number }
  | { v: 1; type: 'fail' }
  | { v: 1; type: 'never' }
  | { v: 1; type: 'ping'; n: number }
  | { v: 1; type: 'echoBuffer'; buffer: ArrayBuffer }
  | { v: 1; type: 'slowAdd'; a: number; b: number; ms: number }
  | { v: 1; type: 'uncloneable' };

export type FromEcho = { v: 1; type: 'pong'; n: number };

export interface SpinJob {
  n: number;
  spinMs?: number;
  bytes?: number;
  /** Hold the job (and so the worker's queue) until a `release` broadcast names this gate. */
  gate?: string;
}

/** Broadcast to the jobs worker: lets a job waiting on `gate` finish. */
export type ReleaseGate = { v: 1; type: 'release'; gate: string };
export interface SpinResult {
  n: number;
  doubled: number;
  ring: string | null;
  buffer?: ArrayBuffer;
}

/** Stress snapshot: seq, then COUNT copies of one counter, then their checksum. */
export const STRESS_BYTES = 256;
export const STRESS_COUNT = 60;
export const STRESS_FIRST = 1; // u32 index of the first counter copy
export const STRESS_SUM = STRESS_FIRST + STRESS_COUNT;

export type ToWriter = {
  buffer: SharedArrayBuffer | ArrayBuffer;
  /** Copy mode: where copies go. */
  port?: MessagePort;
  durationMs: number;
  maxWrites: number;
};
