// Main-thread ephemeral worker harness for sidekick layout scripts (Design 77 §6, Issue #7196).
// Spawns one dedicated Worker per script, enforces 24 KB / 1.5 s / 32 MB / 512 parts limits,
// validates the returned Blueprint on the host side, and unconditionally terminates the worker.
import { createTrustedModuleWorker } from '../../skeleton/trusted-types.ts';
import { validateSandboxBlueprint } from './blueprint-output.ts';
import {
  type LayoutWorkerRequest,
  type LayoutWorkerResponse,
  measureUtf8Bytes,
  prepareSandboxInput,
  SANDBOX_COLD_START_GRACE_MS,
  SANDBOX_MAX_MEMORY_BYTES,
  SANDBOX_MAX_SOURCE_BYTES,
  SANDBOX_MAX_WALL_MS,
  type SandboxErrorCode,
  type SandboxInput,
  type SandboxResult,
  userMessageForError,
} from './limits.ts';

export interface RunLayoutScriptRequest {
  readonly source: string;
  readonly input: SandboxInput;
}

export interface RunLayoutScriptOptions {
  /** Wall-clock timeout in ms (clamped to <= 1500 ms). */
  readonly timeoutMs?: number;
  /** QuickJS heap ceiling in bytes (clamped to <= 32 MiB). */
  readonly memoryLimitBytes?: number;
  /** Optional abort signal that immediately terminates the worker. */
  readonly signal?: AbortSignal;
  /** Custom Worker factory for unit tests; defaults to a Trusted Types module Worker. */
  readonly createWorker?: () => Worker;
  /** Optional monotonic clock for deterministic timing tests. */
  readonly now?: () => number;
}

let nextRequestId = 1;

// Isolated module worker URL; kept off `?worker&url` until wave 60 (`#7205`) registers this
// lazy worker in `apps/web/dev/shared-workers.ts` (outside `#7196` owns).
function defaultCreateWorker(): Worker {
  return createTrustedModuleWorker(
    new URL('./layout.worker.ts', import.meta.url),
    'sidekick-layout-sandbox',
  );
}

function makeFailure(
  code: SandboxErrorCode,
  detail: string,
  coldStartMs: number,
  runMs: number,
  totalMs: number,
): SandboxResult {
  return {
    ok: false,
    code,
    message: userMessageForError(code),
    detail,
    timing: {
      coldStartMs: Math.max(0, coldStartMs),
      runMs: Math.max(0, runMs),
      totalMs: Math.max(0, totalMs),
    },
  };
}

function isWorkerResponse(raw: unknown, expectedId: number): raw is LayoutWorkerResponse {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const msg = raw as Record<string, unknown>;
  return (
    msg.v === 1 &&
    msg.type === 'result' &&
    msg.id === expectedId &&
    typeof msg.ok === 'boolean' &&
    typeof msg.coldStartMs === 'number' &&
    Number.isFinite(msg.coldStartMs) &&
    typeof msg.runMs === 'number' &&
    Number.isFinite(msg.runMs)
  );
}

/**
 * Executes a single layout script in a brand-new dedicated Worker and always terminates the
 * worker before resolving. Never throws on guest failures; returns a typed `SandboxResult`.
 */
export async function runLayoutScript(
  request: RunLayoutScriptRequest,
  options: RunLayoutScriptOptions = {},
): Promise<SandboxResult> {
  const now = options.now ?? (() => performance.now());
  const startTotal = now();

  if (options.signal?.aborted) {
    return makeFailure('aborted', 'aborted before worker spawn', 0, 0, now() - startTotal);
  }

  if (typeof request.source !== 'string') {
    return makeFailure(
      'invalid_input',
      'layout script source must be a non-empty string',
      0,
      0,
      now() - startTotal,
    );
  }

  if (request.source.length > SANDBOX_MAX_SOURCE_BYTES) {
    return makeFailure(
      'source_too_large',
      `source length ${request.source.length} exceeds ${SANDBOX_MAX_SOURCE_BYTES} B limit`,
      0,
      0,
      now() - startTotal,
    );
  }

  const sourceBytes = measureUtf8Bytes(request.source);
  if (sourceBytes > SANDBOX_MAX_SOURCE_BYTES) {
    return makeFailure(
      'source_too_large',
      `source size ${sourceBytes} B exceeds ${SANDBOX_MAX_SOURCE_BYTES} B limit`,
      0,
      0,
      now() - startTotal,
    );
  }

  if (request.source.trim().length === 0) {
    return makeFailure(
      'invalid_input',
      'layout script source must be a non-empty string',
      0,
      0,
      now() - startTotal,
    );
  }

  const prepared = prepareSandboxInput(request.input);
  if (!prepared.ok) {
    return makeFailure('invalid_input', prepared.reason, 0, 0, now() - startTotal);
  }

  const requestedTimeout = options.timeoutMs ?? SANDBOX_MAX_WALL_MS;
  const timeoutMs =
    typeof requestedTimeout === 'number' && Number.isFinite(requestedTimeout)
      ? Math.max(1, Math.min(SANDBOX_MAX_WALL_MS, Math.floor(requestedTimeout)))
      : SANDBOX_MAX_WALL_MS;

  const requestedMem = options.memoryLimitBytes ?? SANDBOX_MAX_MEMORY_BYTES;
  const memoryLimitBytes =
    typeof requestedMem === 'number' && Number.isFinite(requestedMem)
      ? Math.max(1024 * 1024, Math.min(SANDBOX_MAX_MEMORY_BYTES, Math.floor(requestedMem)))
      : SANDBOX_MAX_MEMORY_BYTES;

  const workerFactory = options.createWorker ?? defaultCreateWorker;
  let worker: Worker;
  try {
    worker = workerFactory();
  } catch (err) {
    return makeFailure(
      'worker_error',
      err instanceof Error ? err.message : String(err),
      0,
      0,
      now() - startTotal,
    );
  }

  const requestId = nextRequestId++;
  const payload: LayoutWorkerRequest = {
    v: 1,
    type: 'run',
    id: requestId,
    source: request.source,
    input: prepared.input,
    timeoutMs,
    memoryLimitBytes,
  };

  return await new Promise<SandboxResult>((resolve) => {
    let settled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const cleanupAndTerminate = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      try {
        options.signal?.removeEventListener('abort', onAbort);
      } catch {
        // Ignore abort detach errors.
      }
      try {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        worker.removeEventListener('messageerror', onMessageError);
      } catch {
        // Ignore worker listener detach errors.
      }
      try {
        worker.terminate();
      } catch {
        // Ignore double-terminate errors.
      }
    };

    const finish = (result: SandboxResult) => {
      if (settled) return;
      settled = true;
      cleanupAndTerminate();
      resolve(result);
    };

    const onAbort = () => {
      finish(makeFailure('aborted', 'aborted during layout execution', 0, 0, now() - startTotal));
    };

    const onMessage = (ev: MessageEvent) => {
      if (!isWorkerResponse(ev?.data, requestId)) {
        finish(
          makeFailure(
            'worker_error',
            'received malformed response from layout worker',
            0,
            0,
            now() - startTotal,
          ),
        );
        return;
      }
      const res = ev.data;
      const totalMs = Math.max(0, now() - startTotal);
      if (!res.ok) {
        finish(makeFailure(res.code, res.detail, res.coldStartMs, res.runMs, totalMs));
        return;
      }
      // Defense in depth: re-validate the blueprint on the host side before returning to caller.
      const hostCheck = validateSandboxBlueprint(res.blueprint);
      if (!hostCheck.ok) {
        finish(makeFailure(hostCheck.code, hostCheck.reason, res.coldStartMs, res.runMs, totalMs));
        return;
      }
      finish({
        ok: true,
        blueprint: hostCheck.blueprint,
        timing: {
          coldStartMs: Math.max(0, res.coldStartMs),
          runMs: Math.max(0, res.runMs),
          totalMs,
        },
      });
    };

    const onError = (ev: Event) => {
      const msg =
        ev && 'message' in ev && typeof (ev as ErrorEvent).message === 'string'
          ? (ev as ErrorEvent).message
          : 'layout worker crashed';
      finish(makeFailure('worker_error', msg, 0, 0, now() - startTotal));
    };

    const onMessageError = () => {
      finish(
        makeFailure(
          'worker_error',
          'layout worker message could not be deserialized',
          0,
          0,
          now() - startTotal,
        ),
      );
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.addEventListener('messageerror', onMessageError);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    // The worker enforces `timeoutMs` on the script itself (QuickJS interrupt handler). This
    // backstop also covers fetching and compiling the engine on a cold start (design 77 §6
    // records cold start apart from run time), so a slow first load is not "too big".
    timerId = setTimeout(() => {
      finish(
        makeFailure(
          'timeout',
          `layout script exceeded ${timeoutMs} ms wall-clock limit`,
          0,
          timeoutMs,
          now() - startTotal,
        ),
      );
    }, timeoutMs + SANDBOX_COLD_START_GRACE_MS);

    try {
      worker.postMessage(payload);
    } catch (err) {
      finish(
        makeFailure(
          'worker_error',
          err instanceof Error ? err.message : String(err),
          0,
          0,
          now() - startTotal,
        ),
      );
    }
  });
}
