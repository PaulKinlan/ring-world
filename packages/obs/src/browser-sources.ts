// Chrome Crash Reporting Key-Value API helpers (#4796); heavy page observers live in
// `runtime/browser-observers.ts` so bare `/` boot-shell never bundles Performance/LoAF/DOM observers.
import { telemetryEnabled } from './consent.ts';
import { scrubText } from './scrub.ts';

export {
  type BufferedPageErrorEvent,
  observeMemory,
  observePageErrors,
  observePerformance,
  observeReports,
  reportData,
} from './runtime/browser-observers.ts';

/** Default fixed byte buffer requested from `window.crashReport.initialize(bytes)`. */
const DEFAULT_CRASH_REPORT_BYTES = 1024;
const MIN_CRASH_REPORT_BYTES = 256;
const MAX_CRASH_REPORT_BYTES = 4096;
/** Hard cap on distinct low-cardinality diagnostic keys written to `window.crashReport`. */
const MAX_CRASH_REPORT_KEYS = 16;
const MAX_CRASH_REPORT_VALUE_CHARS = 64;
const CRASH_KEY_RE = /^[A-Za-z][A-Za-z0-9._-]{0,31}$/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface CrashReportContextLike {
  initialize?: (length: number) => Promise<void> | void;
  set?: (key: string, value: string) => void;
  delete?: (key: string) => void;
}

export interface CrashReportOptions {
  /** Override telemetry consent check (defaults to `telemetryEnabled()`, honoring `Sec-GPC: 1`). */
  telemetry?: boolean;
  /** Fixed byte budget passed to `window.crashReport.initialize(bytes)` (clamped to 256..4096). */
  bufferBytes?: number;
}

let crashTarget: CrashReportContextLike | null = null;
let crashState: 'idle' | 'initializing' | 'ready' | 'disabled' = 'idle';
let crashInitPromise: Promise<boolean> | null = null;
const crashApplied = new Map<string, string>();
const crashPending = new Map<string, string>();

function readCrashReportGlobal(): CrashReportContextLike | null {
  try {
    const cr = (globalThis as { crashReport?: unknown }).crashReport;
    if (!cr || typeof cr !== 'object') return null;
    const typed = cr as CrashReportContextLike;
    if (typeof typed.set !== 'function') return null;
    return typed;
  } catch {
    return null;
  }
}

function syncCrashTarget(cr: CrashReportContextLike | null): void {
  if (cr === crashTarget) return;
  resetCrashReport();
  crashTarget = cr;
}

function isCrashReportPermitted(opts?: CrashReportOptions): boolean {
  if (opts && typeof opts.telemetry === 'boolean') return opts.telemetry;
  return telemetryEnabled();
}

function sanitizeCrashKey(key: unknown): string | null {
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (!CRASH_KEY_RE.test(trimmed) || RESERVED_KEYS.has(trimmed)) return null;
  return trimmed;
}

function sanitizeCrashValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  let raw: string;
  if (typeof value === 'string') {
    raw = value;
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    raw = String(value);
  } else if (typeof value === 'boolean') {
    raw = value ? 'true' : 'false';
  } else {
    return null;
  }
  const cleaned = scrubText(raw.trim()).replace(/[\r\n\t]+/g, ' ');
  if (cleaned.length === 0) return null;
  return cleaned.length > MAX_CRASH_REPORT_VALUE_CHARS
    ? cleaned.slice(0, MAX_CRASH_REPORT_VALUE_CHARS)
    : cleaned;
}

function hasCrashKeyCapacity(key: string): boolean {
  if (crashApplied.has(key) || crashPending.has(key)) return true;
  let count = crashApplied.size;
  for (const k of crashPending.keys()) {
    if (!crashApplied.has(k)) count++;
  }
  return count < MAX_CRASH_REPORT_KEYS;
}

function flushPendingCrashTags(cr: CrashReportContextLike): void {
  if (typeof cr.set !== 'function') {
    crashPending.clear();
    return;
  }
  for (const [k, v] of crashPending) {
    if (crashApplied.get(k) === v) continue;
    try {
      cr.set(k, v);
      crashApplied.set(k, v);
    } catch {
      // Ignore QuotaExceededError / InvalidStateError from browser crash-report buffer.
    }
  }
  crashPending.clear();
}

/** Resets local `window.crashReport` bookkeeping (for tests or clean page teardown). */
export function resetCrashReport(): void {
  crashTarget = null;
  crashState = 'idle';
  crashInitPromise = null;
  crashApplied.clear();
  crashPending.clear();
}

/**
 * Initializes the Chrome Crash Reporting Key-Value API (`window.crashReport.initialize`) and
 * writes optional low-cardinality diagnostic tags. Strictly a no-op when unsupported or when
 * telemetry is opted out (`?telemetry=off`, cookie, or `Sec-GPC: 1` / `globalPrivacyControl`).
 */
export function initCrashReport(
  initialTags?: Readonly<Record<string, string | number | boolean | null | undefined>>,
  opts?: CrashReportOptions,
): Promise<boolean> {
  const cr = readCrashReportGlobal();
  syncCrashTarget(cr);
  if (!isCrashReportPermitted(opts)) {
    crashState = 'disabled';
    crashPending.clear();
    return Promise.resolve(false);
  }
  if (!cr) return Promise.resolve(false);

  if (initialTags && typeof initialTags === 'object') {
    for (const [rawKey, rawVal] of Object.entries(initialTags)) {
      const k = sanitizeCrashKey(rawKey);
      const v = sanitizeCrashValue(rawVal);
      if (k !== null && v !== null && hasCrashKeyCapacity(k)) {
        if (crashApplied.get(k) !== v) crashPending.set(k, v);
      }
    }
  }

  if (crashState === 'ready') {
    flushPendingCrashTags(cr);
    return Promise.resolve(true);
  }
  if (crashState === 'initializing' && crashInitPromise) {
    return crashInitPromise;
  }
  if (crashState === 'disabled') {
    crashPending.clear();
    return Promise.resolve(false);
  }

  const rawBytes = opts?.bufferBytes;
  const bufferBytes =
    typeof rawBytes === 'number' && Number.isFinite(rawBytes)
      ? Math.max(MIN_CRASH_REPORT_BYTES, Math.min(MAX_CRASH_REPORT_BYTES, Math.round(rawBytes)))
      : DEFAULT_CRASH_REPORT_BYTES;

  if (typeof cr.initialize !== 'function') {
    crashState = 'ready';
    flushPendingCrashTags(cr);
    return Promise.resolve(true);
  }

  crashState = 'initializing';
  try {
    const res = cr.initialize(bufferBytes);
    if (res && typeof (res as Promise<void>).then === 'function') {
      const targetAtStart = cr;
      const p = Promise.resolve(res).then(
        () => {
          if (crashTarget !== targetAtStart) return false;
          if (!isCrashReportPermitted(opts)) {
            crashState = 'disabled';
            crashPending.clear();
            return false;
          }
          crashState = 'ready';
          flushPendingCrashTags(targetAtStart);
          return true;
        },
        () => {
          if (crashTarget === targetAtStart) {
            crashState = 'disabled';
            crashPending.clear();
          }
          return false;
        },
      );
      crashInitPromise = p;
      return p;
    }
    crashState = 'ready';
    flushPendingCrashTags(cr);
    return Promise.resolve(true);
  } catch {
    crashState = 'disabled';
    crashPending.clear();
    return Promise.resolve(false);
  }
}

/**
 * Sets one bounded, low-cardinality diagnostic key/value tag on `window.crashReport`.
 * Deduplicates unchanged values, queues while `initialize()` is pending, and stays a graceful
 * no-op when unsupported or telemetry is opted out (`Sec-GPC: 1` / `?telemetry=off`).
 */
export function setCrashReportTag(
  key: string,
  value: string | number | boolean | null | undefined,
  opts?: CrashReportOptions,
): boolean {
  const cr = readCrashReportGlobal();
  syncCrashTarget(cr);
  if (!isCrashReportPermitted(opts)) {
    crashState = 'disabled';
    crashPending.clear();
    return false;
  }
  if (!cr || crashState === 'disabled') return false;
  const k = sanitizeCrashKey(key);
  const v = sanitizeCrashValue(value);
  if (k === null || v === null || !hasCrashKeyCapacity(k)) return false;

  if (crashState === 'ready') {
    if (crashApplied.get(k) === v) return true;
    try {
      cr.set?.(k, v);
      crashApplied.set(k, v);
      return true;
    } catch {
      return false;
    }
  }

  if (crashState === 'initializing') {
    if (crashPending.get(k) === v || crashApplied.get(k) === v) return true;
    crashPending.set(k, v);
    return true;
  }

  // Lazy initialization if caller invokes `setCrashReportTag` directly without `initCrashReport`.
  if (typeof cr.initialize === 'function') {
    void initCrashReport({ [k]: v }, opts);
    return true;
  }
  crashState = 'ready';
  try {
    cr.set?.(k, v);
    crashApplied.set(k, v);
    return true;
  } catch {
    return false;
  }
}

/** Removes one diagnostic tag from `window.crashReport` when supported. */
export function deleteCrashReportTag(key: string): void {
  const cr = readCrashReportGlobal();
  syncCrashTarget(cr);
  const k = sanitizeCrashKey(key);
  if (k === null) return;
  crashPending.delete(k);
  crashApplied.delete(k);
  if (!cr || crashState !== 'ready' || typeof cr.delete !== 'function') return;
  try {
    cr.delete(k);
  } catch {
    // Ignore browser crash-report deletion errors.
  }
}
