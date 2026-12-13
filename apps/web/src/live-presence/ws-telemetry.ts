// Scrubbed, rate-limited observability telemetry (`net.ws_error`) for live-presence WebSockets
// (`docs/tasks/obs-ws-failure-telemetry.md`, #5507). Emits route-template channel identifiers
// (`'shard' | 'presence'`) only, never raw URLs, query parameters, ring names, or close reasons.
import { obs } from '@arcward/obs';

/** Maximum `net.ws_error` events emitted per session minute during reconnect storms. */
export const WS_ERROR_EVENTS_PER_MIN = 20;

const RATE_WINDOW_MS = 60_000;
const DEDUP_WINDOW_MS = 2_000;

export type WsChannelKind = 'shard' | 'presence';

export interface WsFailureRecord {
  readonly channel: WsChannelKind;
  readonly code: number;
  readonly wasClean: boolean;
  readonly retries: number;
}

export interface WsErrorReporterOptions {
  readonly nowMs?: () => number;
  readonly emit?: (rec: WsFailureRecord) => void;
}

export interface WsErrorReporter {
  reportClose(channel: WsChannelKind, code: number, wasClean: boolean, retries: number): boolean;
  reportError(channel: WsChannelKind, retries: number): boolean;
  reset(): void;
}

interface PendingPairEntry {
  readonly kind: 'error' | 'close';
  readonly retries: number;
  readonly ts: number;
}

/** False for normal close (`1000`) and going-away (`1001`); true for all abnormal/synthetic failures. */
export function isAbnormalWsClose(code: number): boolean {
  if (typeof code !== 'number' || !Number.isFinite(code)) return true;
  const normalized = Math.trunc(code);
  return normalized !== 1000 && normalized !== 1001;
}

const cleanCh = (ch: WsChannelKind): WsChannelKind => (ch === 'presence' ? 'presence' : 'shard');
const cleanInt = (v: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;

function defaultEmitWsError(rec: WsFailureRecord): void {
  obs.event('net.ws_error', { ...rec });
  obs.count('net.ws_error', 1);
}

/** Creates a rate-limited, paired-error-deduplicated `net.ws_error` reporter. */
export function createWsErrorReporter(opts: WsErrorReporterOptions = {}): WsErrorReporter {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const rawNow = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const emitFn = typeof safeOpts.emit === 'function' ? safeOpts.emit : defaultEmitWsError;
  const recentTimestamps: number[] = [];
  const pendingPair = new Map<WsChannelKind, PendingPairEntry>();

  const safeNow = (): number => {
    try {
      const t = rawNow();
      return typeof t === 'number' && Number.isFinite(t) ? t : Date.now();
    } catch {
      return Date.now();
    }
  };

  const record = (
    kind: 'error' | 'close',
    channel: WsChannelKind,
    code: number,
    wasClean: boolean,
    retries: number,
  ): boolean => {
    const ch = cleanCh(channel);
    const cleanCode = kind === 'error' ? 0 : cleanInt(code, 1006);
    if (kind === 'close' && !isAbnormalWsClose(cleanCode)) {
      pendingPair.delete(ch);
      return false;
    }
    const cleanRetries = cleanInt(retries, 0);
    const now = safeNow();
    const prev = pendingPair.get(ch);
    if (
      prev &&
      prev.kind !== kind &&
      prev.retries === cleanRetries &&
      now >= prev.ts &&
      now - prev.ts <= DEDUP_WINDOW_MS
    ) {
      pendingPair.delete(ch);
      return false;
    }
    while (recentTimestamps.length > 0 && now - (recentTimestamps[0] as number) >= RATE_WINDOW_MS) {
      recentTimestamps.shift();
    }
    if (recentTimestamps.length >= WS_ERROR_EVENTS_PER_MIN) return false;
    recentTimestamps.push(now);
    pendingPair.set(ch, { kind, retries: cleanRetries, ts: now });
    try {
      emitFn({ channel: ch, code: cleanCode, wasClean: Boolean(wasClean), retries: cleanRetries });
    } catch {
      // Never propagate telemetry sink exceptions into reconnect state machines.
    }
    return true;
  };

  return {
    reportClose: (channel, code, wasClean, retries) =>
      record('close', channel, code, wasClean, retries),
    reportError: (channel, retries) => record('error', channel, 0, false, retries),
    reset: () => {
      recentTimestamps.length = 0;
      pendingPair.clear();
    },
  };
}

/** Routes a `WsFailureRecord` either to a custom `onSocketError` sink or the main-thread reporter. */
export function dispatchWsFailure(
  reporter: WsErrorReporter,
  rec: WsFailureRecord,
  onSocketError?: (rec: WsFailureRecord) => void,
): void {
  const clean: WsFailureRecord = {
    channel: cleanCh(rec.channel),
    code: cleanInt(rec.code, 1006),
    wasClean: Boolean(rec.wasClean),
    retries: cleanInt(rec.retries, 0),
  };
  if (onSocketError) {
    try {
      onSocketError(clean);
    } catch {
      // Isolate user listener exceptions.
    }
    return;
  }
  if (clean.code === 0) reporter.reportError(clean.channel, clean.retries);
  else reporter.reportClose(clean.channel, clean.code, clean.wasClean, clean.retries);
}
