// Bounded loopback HTTP fetch and collector `/_/health` readiness probes for `apps/web/dev/serve.ts`
// and `apps/web/dev/serve.test.ts` (#5812, #6144). Keeps cold Wrangler `workerd` boot retries bounded
// inside the setup deadline and stops immediately if the worker exits early or returns hard errors.

export const DEFAULT_ROUTE_ATTEMPT_TIMEOUT_MS = 10_000;
const DEFAULT_LOOPBACK_RETRY_DELAY_MS = 50;
const DEFAULT_LOOPBACK_MAX_ATTEMPTS = 4;
const DEFAULT_COLLECTOR_READY_TOTAL_TIMEOUT_MS = 165_000;
const DEFAULT_COLLECTOR_READY_ATTEMPT_TIMEOUT_MS = 45_000;
const DEFAULT_COLLECTOR_READY_RETRY_DELAY_MS = 150;
const DEFAULT_COLLECTOR_READY_MAX_RETRY_DELAY_MS = 2_000;

const TRANSIENT_LOOPBACK_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

const TRANSIENT_LOOPBACK_RE =
  /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)\b/;

// Wrangler's ProxyWorker can return 500 while workerd is still starting (#6547).
const TRANSIENT_COLLECTOR_STATUSES = new Set([500, 502, 503, 504]);

/** True when `err` (or its `.cause` chain) is a transient loopback socket error or `TimeoutError`. */
function isTransientLoopbackError(err: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 8; depth++) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const rec = cur as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    if (rec.name === 'TimeoutError') return true;
    if (typeof rec.code === 'string' && TRANSIENT_LOOPBACK_CODES.has(rec.code)) return true;
    if (typeof rec.message === 'string' && TRANSIENT_LOOPBACK_RE.test(rec.message)) return true;
    cur = rec.cause;
  }
  return false;
}

interface LoopbackFetchOptions {
  readonly fetchFn?: typeof fetch;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly attemptTimeoutMs?: number;
  readonly totalTimeoutMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function formatErr(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/**
 * Fetches `url` over loopback with `connection: close`, per-attempt timeout clamping against an
 * optional `totalTimeoutMs` deadline, and short retry on transient socket errors for `GET`/`HEAD`.
 */
export async function fetchLoopback(
  url: string,
  init: RequestInit = {},
  opts: LoopbackFetchOptions = {},
): Promise<Response> {
  const fetchFn = opts.fetchFn ?? fetch;
  const maxAttempts = Math.max(1, opts.maxAttempts ?? DEFAULT_LOOPBACK_MAX_ATTEMPTS);
  const retryDelayMs = Math.max(0, opts.retryDelayMs ?? DEFAULT_LOOPBACK_RETRY_DELAY_MS);
  const baseAttemptTimeoutMs = Math.max(
    1,
    opts.attemptTimeoutMs ?? DEFAULT_ROUTE_ATTEMPT_TIMEOUT_MS,
  );
  const totalTimeoutMs =
    opts.totalTimeoutMs !== undefined && Number.isFinite(opts.totalTimeoutMs)
      ? Math.max(1, opts.totalTimeoutMs)
      : undefined;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const deadline = totalTimeoutMs !== undefined ? now() + totalTimeoutMs : undefined;

  const method = (init.method ?? 'GET').toUpperCase();
  const canRetry =
    (method === 'GET' || method === 'HEAD') &&
    !(typeof ReadableStream !== 'undefined' && init.body instanceof ReadableStream);

  const headers = new Headers(init.headers);
  if (!headers.has('connection') && !headers.has('upgrade')) {
    headers.set('connection', 'close');
  }

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (init.signal?.aborted) {
      return await fetchFn(url, { ...init, headers });
    }
    const remainingMs = deadline !== undefined ? deadline - now() : baseAttemptTimeoutMs;
    if (deadline !== undefined && remainingMs <= 0) {
      break;
    }
    const attemptTimeoutMs =
      deadline !== undefined
        ? Math.max(1, Math.min(baseAttemptTimeoutMs, remainingMs))
        : baseAttemptTimeoutMs;
    const timeoutSignal = AbortSignal.timeout(attemptTimeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
    try {
      return await fetchFn(url, { ...init, headers, signal });
    } catch (err) {
      lastErr = err;
      const shouldRetry =
        canRetry && !init.signal?.aborted && attempt < maxAttempts && isTransientLoopbackError(err);
      if (!shouldRetry) throw err;
      const delayMs = retryDelayMs * attempt;
      if (delayMs > 0) {
        if (deadline !== undefined) {
          const left = deadline - now();
          if (left <= delayMs) break;
        }
        await sleep(delayMs);
      }
    }
  }
  throw lastErr ?? new Error(`fetchLoopback timed out after ${totalTimeoutMs} ms for ${url}`);
}

interface CollectorReadyOptions {
  readonly fetchFn?: typeof fetch;
  readonly totalTimeoutMs?: number;
  readonly attemptTimeoutMs?: number;
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  readonly signal?: AbortSignal;
  /** Optional early-exit hook (e.g. worker exited or failed) to abort retries immediately. */
  readonly earlyExitReason?: () => string | null | undefined;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Waits until `healthUrl` (`/_/health`) responds with HTTP 200 JSON `{ ok: true }`, retrying only
 * transient loopback socket failures and startup proxy errors inside
 * `totalTimeoutMs` without overshooting caller/hook deadlines.
 */
export async function waitForCollectorReady(
  healthUrl: string,
  opts: CollectorReadyOptions = {},
): Promise<{ status: number; body: Record<string, unknown>; attempts: number; elapsedMs: number }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const totalTimeoutMs = Math.max(
    1,
    opts.totalTimeoutMs ?? DEFAULT_COLLECTOR_READY_TOTAL_TIMEOUT_MS,
  );
  const baseAttemptTimeoutMs = Math.max(
    1,
    opts.attemptTimeoutMs ?? DEFAULT_COLLECTOR_READY_ATTEMPT_TIMEOUT_MS,
  );
  const baseDelayMs = Math.max(0, opts.retryDelayMs ?? DEFAULT_COLLECTOR_READY_RETRY_DELAY_MS);
  const maxDelayMs = Math.max(
    baseDelayMs,
    opts.maxRetryDelayMs ?? DEFAULT_COLLECTOR_READY_MAX_RETRY_DELAY_MS,
  );
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const startedAt = now();
  const deadline = startedAt + totalTimeoutMs;

  let attempts = 0;
  let lastDetail = 'no attempt made';

  while (true) {
    const exitReason = opts.earlyExitReason?.();
    if (exitReason) {
      throw new Error(
        `Collector exited before /_/health became ready (${attempts} attempts, ${now() - startedAt} ms): ${exitReason}`,
      );
    }
    if (opts.signal?.aborted) {
      throw opts.signal.reason ?? new Error(`Collector readiness aborted for ${healthUrl}`);
    }
    const remainingMs = deadline - now();
    if (remainingMs <= 0) {
      throw new Error(
        `Collector /_/health did not become ready within ${totalTimeoutMs} ms (${attempts} attempts, last=${lastDetail}) for ${healthUrl}`,
      );
    }

    attempts += 1;
    const attemptTimeoutMs = Math.max(1, Math.min(baseAttemptTimeoutMs, remainingMs));
    let res: Response | null = null;
    let bodyText: string | null = null;
    try {
      res = await fetchLoopback(
        healthUrl,
        {
          headers: { accept: 'application/json' },
          ...(opts.signal ? { signal: opts.signal } : {}),
        },
        {
          fetchFn,
          maxAttempts: 1,
          attemptTimeoutMs,
          totalTimeoutMs: remainingMs,
          now,
          sleep,
        },
      );
      if (res.status === 200) {
        bodyText = await res.text();
      } else {
        await res.body?.cancel();
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      if (!isTransientLoopbackError(err)) throw err;
      lastDetail = formatErr(err);
      res = null;
    }

    if (res !== null) {
      if (res.status === 200) {
        const text = bodyText ?? '';
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new Error(`Collector /_/health returned non-JSON 200 body: ${text.slice(0, 120)}`);
        }
        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          Array.isArray(parsed) ||
          (parsed as { ok?: unknown }).ok !== true
        ) {
          throw new Error(
            `Collector /_/health returned unhealthy 200 payload: ${text.slice(0, 120)}`,
          );
        }
        return {
          status: res.status,
          body: parsed as Record<string, unknown>,
          attempts,
          elapsedMs: Math.max(0, now() - startedAt),
        };
      }
      const collectorErr = res.headers.get('x-arcward-collector-error')?.trim();
      lastDetail = collectorErr ? `HTTP ${res.status} (${collectorErr})` : `HTTP ${res.status}`;
      if (!TRANSIENT_COLLECTOR_STATUSES.has(res.status)) {
        throw new Error(
          `Collector /_/health returned non-retryable HTTP ${res.status} for ${healthUrl}`,
        );
      }
    }

    const afterAttemptExit = opts.earlyExitReason?.();
    if (afterAttemptExit) {
      throw new Error(
        `Collector exited before /_/health became ready (${attempts} attempts, ${now() - startedAt} ms): ${afterAttemptExit}`,
      );
    }
    const leftMs = deadline - now();
    if (leftMs <= 0) {
      throw new Error(
        `Collector /_/health did not become ready within ${totalTimeoutMs} ms (${attempts} attempts, last=${lastDetail}) for ${healthUrl}`,
      );
    }
    const stepDelayMs = Math.min(maxDelayMs, baseDelayMs * attempts, leftMs);
    if (stepDelayMs > 0) await sleep(stepDelayMs);
  }
}
