// Graceful recovery from stale hashed asset chunks after rapid Cloudflare deploys (#5233).
// Catches `vite:preloadError`, unhandled dynamic-import rejections, and lazy launcher/flag
// `import(...)` failures when online, emits one deduplicated `web.stale-chunk` telemetry event
// (instead of spamming `obs.error`), and surfaces a gentle non-blocking reload notice.
import { obs } from '@arcward/obs';
import {
  type ChunkReloadStorage,
  registerActiveStaleChunkReporter,
  tryGuardedStaleChunkReload,
} from './chunk-reload.ts';

const STYLE_ID = 'aw-stale-chunk-style';
const NOTICE_CLASS = 'aw-stale-chunk-notice';

const STALE_CHUNK_CSS = `
.${NOTICE_CLASS} {
  position: fixed;
  left: 50%;
  bottom: max(18px, env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-popover, 50);
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(520px, calc(100vw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid rgb(168 198 232 / 0.34);
  background: rgb(12 18 28 / 0.92);
  color: #eef3fb;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  box-shadow: 0 10px 28px rgb(0 0 0 / 0.42);
}
.${NOTICE_CLASS}[hidden] {
  display: none;
}
.${NOTICE_CLASS}-text {
  margin: 0;
}
.${NOTICE_CLASS}-reload,
.${NOTICE_CLASS}-dismiss {
  flex: 0 0 auto;
  padding: 5px 11px;
  border-radius: 6px;
  border: 1px solid rgb(168 198 232 / 0.35);
  background: rgb(32 52 78 / 0.9);
  color: #eef3fb;
  font: inherit;
  cursor: pointer;
}
.${NOTICE_CLASS}-reload:hover,
.${NOTICE_CLASS}-dismiss:hover {
  background: rgb(46 74 110 / 0.95);
}
.${NOTICE_CLASS}-reload:focus-visible,
.${NOTICE_CLASS}-dismiss:focus-visible {
  outline: 2px solid #9bd0ff;
  outline-offset: 2px;
}
.${NOTICE_CLASS}-dismiss {
  background: transparent;
  padding: 5px 8px;
}
@media (pointer: coarse) {
  .${NOTICE_CLASS}-reload,
  .${NOTICE_CLASS}-dismiss {
    min-width: 44px;
    min-height: 44px;
  }
}
@media (forced-colors: active) {
  .${NOTICE_CLASS},
  .${NOTICE_CLASS}-reload,
  .${NOTICE_CLASS}-dismiss {
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .${NOTICE_CLASS}-reload:focus-visible,
  .${NOTICE_CLASS}-dismiss:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const DYNAMIC_IMPORT_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /unable to preload css for/i,
  /failed to load module script/i,
];

const NON_STALE_ERROR_NAMES: ReadonlySet<string> = new Set([
  'ReferenceError',
  'SyntaxError',
  'RangeError',
  'EvalError',
  'URIError',
]);

const RUNTIME_EVALUATION_PATTERNS: readonly RegExp[] = [
  /^(?:Uncaught\s+)?(?:ReferenceError|SyntaxError|RangeError|EvalError|URIError)\b/,
  /cannot read propert(?:y|ies) of (?:undefined|null)/i,
  /cannot set propert(?:y|ies) of (?:undefined|null)/i,
  /cannot destructure property/i,
  /cannot access [^\n]{1,120} before initialization/i,
  /(?:undefined|null) is not an object/i,
  /can't access property/i,
  /\bis not a (?:function|constructor|iterable)\b/i,
  /\bis (?:undefined|null)\b/i,
  /assignment to constant variable/i,
];

const PRELOAD_EVENT_PATTERNS: readonly RegExp[] = [
  /unable to preload/i,
  /\bpreload\b(?:\s+(?:failed|error|reset|aborted|timed?\s*out))/i,
  /\b(?:failed|error|reset|aborted|timed?\s*out|network)(?:\s+\w+){0,3}\s+preload\b/i,
  /failed to fetch\b/i,
  /network\s*error/i,
  /^load failed\b/i,
  /\b(?:chunk|module|script|css|asset|preload)\s+load failed\b/i,
  /failed to load (?:resource|script|chunk|stylesheet)/i,
  /error loading\b/i,
  /loading (?:css )?chunk\b/i,
  /cannot load script\b/i,
  /not a valid javascript mime type/i,
  /responded with a mime type of/i,
  /(?:^|[\s(:])404(?=$|[\s):,;!]|\.(?:\s|$))/,
];

const CHUNK_FILE_RE = /\/assets\/([A-Za-z0-9._-]+\.(?:m?js|css))\b/i;

export interface StaleChunkMatchOptions {
  readonly online?: boolean;
  readonly fromPreloadEvent?: boolean;
}

export interface StaleChunkRecoveryOptions {
  readonly win?: Window | null;
  readonly doc?: Document | null;
  readonly isOnline?: () => boolean;
  readonly onReload?: () => void;
  /** Enables once-per-60s guarded reload via `tryGuardedStaleChunkReload` (defaults to false in tests). */
  readonly autoReload?: boolean;
  /** True for the early `main.ts` fallback handler so `wire.ts` overrides/restores it cleanly. */
  readonly isBootFallback?: boolean;
  /** Optional `sessionStorage` override passed through to `tryGuardedStaleChunkReload` in tests. */
  readonly reloadStorage?: ChunkReloadStorage | null;
  /** Optional clock override (`Date.now`) for `autoReload` cooldown testing. */
  readonly now?: () => number;
}

export interface StaleChunkRecoveryHandle {
  /** Handles `err` if it is a stale hashed-chunk import error; returns `true` when suppressed. */
  handleError(err: unknown, source?: string, fromPreloadEvent?: boolean): boolean;
  /** Number of stale-chunk failures intercepted (first reported + subsequent deduplicated). */
  readonly interceptedCount: number;
  /** True once the deduplicated `web.stale-chunk` event has been emitted. */
  readonly reported: boolean;
  /** Removes global listeners and cleans up any mounted notice/stylesheet. */
  stop(): void;
}

function errorMessage(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string') return msg;
  }
  return '';
}

function errorName(err: unknown): string {
  if (err && typeof err === 'object') {
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return '';
}

function isJsRuntimeErrorClass(err: unknown): boolean {
  if (
    err instanceof ReferenceError ||
    err instanceof SyntaxError ||
    err instanceof RangeError ||
    err instanceof EvalError ||
    err instanceof URIError
  ) {
    return true;
  }
  const name = errorName(err);
  return name.length > 0 && NON_STALE_ERROR_NAMES.has(name);
}

function isRuntimeEvaluationMessage(msg: string): boolean {
  for (let i = 0; i < RUNTIME_EVALUATION_PATTERNS.length; i++) {
    if ((RUNTIME_EVALUATION_PATTERNS[i] as RegExp).test(msg)) return true;
  }
  return false;
}

function isPreloadErrorEvent(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof Error) return false;
  const rec = err as { type?: unknown; message?: unknown; name?: unknown; error?: unknown };
  if (typeof rec.message === 'string' || typeof rec.name === 'string' || rec.error !== undefined) {
    return false;
  }
  return rec.type === 'error';
}

function defaultIsOnline(): boolean {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  } catch {
    // Treat unavailable navigator as online.
  }
  return true;
}

function unwrapErrorInput(err: unknown): { payload: unknown; filename?: string } {
  if (err && typeof err === 'object' && !(err instanceof Error)) {
    const rec = err as { error?: unknown; message?: unknown; filename?: unknown };
    const filename = typeof rec.filename === 'string' ? rec.filename : undefined;
    if (rec.error !== undefined && rec.error !== null) {
      return { payload: rec.error, ...(filename ? { filename } : {}) };
    }
    if (typeof rec.message === 'string' && rec.message.length > 0) {
      return { payload: rec.message, ...(filename ? { filename } : {}) };
    }
  }
  return { payload: err };
}

/** Extracts just the hashed asset filename (e.g. `boot-B-3QJg8Y.js`) without origin or query. */
export function extractChunkName(err: unknown, fallbackUrl?: string): string | undefined {
  const { payload, filename } = unwrapErrorInput(err);
  const msg = errorMessage(payload);
  if (msg) {
    const m = CHUNK_FILE_RE.exec(msg);
    if (m?.[1]) return m[1];
  }
  const url = filename ?? fallbackUrl;
  if (typeof url === 'string' && url.length > 0) {
    return CHUNK_FILE_RE.exec(url)?.[1];
  }
  return undefined;
}

/**
 * Returns `true` when `err` looks like a stale hashed-asset dynamic import / Vite preload failure
 * caused by a newer deploy replacing previous build chunks while the browser is online.
 *
 * Even when `opts.fromPreloadEvent` is `true`, JS module evaluation errors (e.g. `TypeError`
 * property-access crashes, `ReferenceError` TDZ errors, `SyntaxError`, `RangeError`) forwarded
 * by Vite's `__vitePreload` via `baseModule().catch(handlePreloadError)` return `false` so real
 * runtime crashes are never swallowed or turned into reload loops (#5621).
 */
export function isStaleChunkError(err: unknown, opts: StaleChunkMatchOptions = {}): boolean {
  const online = opts.online ?? defaultIsOnline();
  if (!online) return false;
  const fromPreloadEvent = opts.fromPreloadEvent === true;
  if (fromPreloadEvent && isPreloadErrorEvent(err)) return true;

  const { payload } = unwrapErrorInput(err);
  if (isJsRuntimeErrorClass(payload)) return false;

  const msg = errorMessage(payload);
  if (!msg) {
    return fromPreloadEvent && errorName(payload) === 'NetworkError';
  }
  if (isRuntimeEvaluationMessage(msg)) return false;

  for (let i = 0; i < DYNAMIC_IMPORT_PATTERNS.length; i++) {
    if ((DYNAMIC_IMPORT_PATTERNS[i] as RegExp).test(msg)) return true;
  }
  if (!fromPreloadEvent) return false;

  if (errorName(payload) === 'NetworkError') return true;
  for (let i = 0; i < PRELOAD_EVENT_PATTERNS.length; i++) {
    if ((PRELOAD_EVENT_PATTERNS[i] as RegExp).test(msg)) return true;
  }
  return false;
}

let activeHandler: StaleChunkRecoveryHandle | null = null;
let bootFallbackHandler: StaleChunkRecoveryHandle | null = null;
let styleRefCount = 0;

function setActiveHandler(next: StaleChunkRecoveryHandle | null): void {
  activeHandler = next;
  registerActiveStaleChunkReporter(
    next
      ? (err, source, fromPreloadEvent) => next.handleError(err, source, fromPreloadEvent)
      : null,
  );
}

function acquireStyle(doc: Document): boolean {
  if (!doc.head || typeof doc.createElement !== 'function') return false;
  styleRefCount++;
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STALE_CHUNK_CSS;
    doc.head.appendChild(style);
  }
  return true;
}

function releaseStyle(doc: Document): void {
  styleRefCount = Math.max(0, styleRefCount - 1);
  if (styleRefCount === 0) {
    doc.getElementById(STYLE_ID)?.remove();
  }
}

/**
 * Routes a caught lazy-import error through the active session's stale-chunk recovery handler.
 * Returns `true` if the error was recognized as a stale hashed chunk and handled (so the caller
 * should not spam `obs.error`), or `false` if the caller should report it normally.
 */
export function reportIfStaleChunk(err: unknown, source?: string): boolean {
  if (!activeHandler) return false;
  return activeHandler.handleError(err, source, false);
}

/**
 * Routes a Worker `'error'` `ErrorEvent` or rejected worker module-load error through the active
 * stale-chunk recovery handler (`#5828`).
 */
export function reportWorkerError(errOrEvent: unknown, workerName?: string): boolean {
  if (!activeHandler) return false;
  const source = workerName ? `worker:${workerName}` : 'worker-error';
  return activeHandler.handleError(errOrEvent, source, false);
}

/**
 * Handles a caught lazy-import error: suppresses `obs.error` via `reportIfStaleChunk` when caused
 * by a stale hashed chunk, and falls back cleanly to isolated `obs.error(err, data)` otherwise.
 */
export function reportLazyImportError(
  err: unknown,
  source: string,
  data: Record<string, unknown> = { source },
): void {
  if (reportIfStaleChunk(err, source)) return;
  try {
    obs.error(err, data);
  } catch {
    // Isolate telemetry failures from lazy-import recovery paths.
  }
}

/**
 * Installs `vite:preloadError` and `unhandledrejection` listeners for stale hashed-chunk recovery
 * and activates `reportIfStaleChunk` for lazy loaders/flags during this skeleton session.
 */
export function installStaleChunkRecovery(
  opts: StaleChunkRecoveryOptions = {},
): StaleChunkRecoveryHandle {
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const checkOnline = opts.isOnline ?? defaultIsOnline;
  const doReload =
    opts.onReload ??
    (() => {
      try {
        win?.location?.reload();
      } catch {
        // Ignore reload failures in restricted test environments.
      }
    });

  const isBootFallback = opts.isBootFallback === true;
  const useAutoReload =
    opts.autoReload ?? (!isBootFallback && opts.win === undefined && bootFallbackHandler !== null);
  let stopped = false;
  let reported = false;
  let interceptedCount = 0;
  let styleHeld = false;
  let noticeEl: HTMLDivElement | null = null;
  const seenPreloadErrors = new WeakSet<object>();

  const ensureNotice = (): void => {
    if (stopped || !doc?.body || typeof doc.createElement !== 'function') return;
    if (noticeEl) {
      noticeEl.hidden = false;
      return;
    }
    if (!styleHeld) styleHeld = acquireStyle(doc);
    const root = doc.createElement('div');
    root.className = NOTICE_CLASS;
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');

    const text = doc.createElement('p');
    text.className = `${NOTICE_CLASS}-text`;
    text.textContent = 'A newer version of Arcward is live — reload to load this tool.';

    const reloadBtn = doc.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = `${NOTICE_CLASS}-reload`;
    reloadBtn.textContent = 'Reload';
    reloadBtn.addEventListener('click', () => doReload());

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = `${NOTICE_CLASS}-dismiss`;
    dismissBtn.setAttribute('aria-label', 'Dismiss reload notice');
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener('click', () => {
      if (noticeEl) noticeEl.hidden = true;
    });

    root.append(text, reloadBtn, dismissBtn);
    doc.body.appendChild(root);
    noticeEl = root;
  };

  const handleError = (
    err: unknown,
    source = 'dynamic-import',
    fromPreloadEvent = false,
  ): boolean => {
    if (stopped) return false;
    const knownPreload = err !== null && typeof err === 'object' && seenPreloadErrors.has(err);
    if (
      !isStaleChunkError(err, {
        online: checkOnline(),
        fromPreloadEvent: fromPreloadEvent || knownPreload,
      })
    ) {
      return false;
    }
    if (fromPreloadEvent && err !== null && typeof err === 'object') {
      seenPreloadErrors.add(err);
    }
    interceptedCount++;
    const chunk = extractChunkName(err);
    if (useAutoReload) {
      const outcome = tryGuardedStaleChunkReload({
        source,
        ...(chunk ? { chunk } : {}),
        isOnline: checkOnline,
        ...(opts.reloadStorage !== undefined ? { storage: opts.reloadStorage } : {}),
        ...(opts.now !== undefined ? { now: opts.now } : {}),
        onReload: doReload,
      });
      if (outcome === 'reloaded') {
        return true;
      }
      if (outcome === 'offline') {
        return false;
      }
    }
    if (!reported) {
      reported = true;
      try {
        obs.event('web.stale-chunk', chunk ? { source, chunk } : { source });
      } catch {
        // Isolate telemetry failures from recovery UI.
      }
    }
    ensureNotice();
    return true;
  };

  const onPreloadError = (ev: Event): void => {
    if (isBootFallback && activeHandler !== handle) return;
    const preloadEv = ev as Event & { payload?: unknown; detail?: unknown };
    const payload =
      'payload' in preloadEv
        ? preloadEv.payload
        : 'detail' in preloadEv
          ? preloadEv.detail
          : undefined;
    // Do NOT call ev.preventDefault(): Vite's __vitePreload checks `if (!e.defaultPrevented) throw err`
    // and otherwise resolves dynamic `import()` to `undefined`, crashing destructuring callers (#5286).
    handleError(payload, 'vite-preload', true);
  };

  const onUnhandledRejection = (ev: Event): void => {
    if (isBootFallback && activeHandler !== handle) return;
    const reason = (ev as PromiseRejectionEvent).reason;
    if (handleError(reason, 'unhandledrejection', false)) {
      ev.preventDefault();
    }
  };

  const onWindowError = (ev: Event): void => {
    if (isBootFallback && activeHandler !== handle) return;
    const errEv = ev as Event & { error?: unknown; message?: unknown; filename?: unknown };
    if (
      errEv.error === undefined &&
      (typeof errEv.message !== 'string' || errEv.message.length === 0)
    ) {
      return;
    }
    if (handleError(errEv, 'window-error', false)) {
      ev.preventDefault?.();
    }
  };

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('vite:preloadError', onPreloadError);
    win.addEventListener('unhandledrejection', onUnhandledRejection);
    win.addEventListener('error', onWindowError);
  }

  const handle: StaleChunkRecoveryHandle = {
    handleError,
    get interceptedCount() {
      return interceptedCount;
    },
    get reported() {
      return reported;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (isBootFallback && bootFallbackHandler === handle) {
        bootFallbackHandler = null;
      }
      if (activeHandler === handle) {
        setActiveHandler(isBootFallback ? null : bootFallbackHandler);
      }
      if (win && typeof win.removeEventListener === 'function') {
        try {
          win.removeEventListener('vite:preloadError', onPreloadError);
        } catch {
          // Ignore teardown listener removal errors.
        }
        try {
          win.removeEventListener('unhandledrejection', onUnhandledRejection);
        } catch {
          // Ignore teardown listener removal errors.
        }
        try {
          win.removeEventListener('error', onWindowError);
        } catch {
          // Ignore teardown listener removal errors.
        }
      }
      noticeEl?.remove();
      noticeEl = null;
      if (styleHeld && doc) {
        releaseStyle(doc);
        styleHeld = false;
      }
    },
  };

  if (isBootFallback) {
    bootFallbackHandler = handle;
    if (!activeHandler) setActiveHandler(handle);
  } else {
    setActiveHandler(handle);
  }
  return handle;
}
