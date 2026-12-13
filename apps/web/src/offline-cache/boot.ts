// Runtime UI & lifecycle wiring for `?flags=offline-cache`:
// - Bounded 32 MiB LRU Cache Storage manager (`arcward-assets-v1`) with deferred same-origin pre-warm
// - Debounced (`1.5 s` + `visibilitychange`/`pagehide`) tab-discard & crash spot saver (`arcward.resume.v1`)
// - Compact WCAG 2.2 AA zero-`innerHTML` `#5106`-compliant status pill, drawer, and 1-click
//   "Resume Last Spot" toast toggled via collision-free `Alt+Shift+Q` + capture-phase `Escape`.
import { PROTOCOL_VERSION } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { installSpaPopstateSync, navigateRingUrl } from '../skeleton/spa-ring-nav.ts';
import {
  createOfflineCacheManager,
  discoverPrewarmUrls,
  OFFLINE_CACHE_NAME,
  type OfflineCacheManager,
  type OfflineCacheStats,
  type PrewarmResult,
} from './cache.ts';
import {
  clearResumeSpot,
  createResumeSessionTracker,
  extractPresetFromLocation,
  formatResumeAge,
  isMeaningfullyDifferentSpot,
  type ResumeSessionTracker,
  type ResumeSpotSnapshot,
  readResumeSpot,
  type StorageLike,
  sanitizeResumePath,
} from './session.ts';

/** Collision-free hotkey (`Alt+Shift+Q`) toggling the Offline Cache & Resume drawer. */
export const OFFLINE_CACHE_HOTKEY_CODE = 'KeyQ';

/** Global inspection key attached on `window` while `?flags=offline-cache` is active. */
export const OFFLINE_CACHE_GLOBAL_KEY = '__arcwardOfflineCache';

const STYLE_ID = 'aw-offline-cache-style';
const MAX_PREWARM_DELAY_MS = 3_600_000;
const styleRefsByDoc = new WeakMap<Document, number>();

/** Stylesheet injected for `?flags=offline-cache` with all 5 Clean View selectors and mobile viewport clamps. */
export const OFFLINE_CACHE_CSS = [
  '.aw-oc-host{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:var(--aw-z-hud-pill, 15);display:flex;flex-direction:column;align-items:center;gap:8px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:12px;line-height:1.4;color:#eef4ff;pointer-events:none;box-sizing:border-box;max-width:calc(100dvw - 16px);}',
  '.aw-oc-host[data-open="true"],.aw-oc-host:has([data-open="true"]),.aw-oc-host:has([aria-expanded="true"]){z-index:var(--aw-z-hud-popover, 50);}',
  'html.aw-clean .aw-oc-host,body.aw-clean .aw-oc-host,.aw-ui.aw-clean .aw-oc-host,.aw-clean .aw-oc-host,body:has(.aw-ui.aw-clean) .aw-oc-host{display:none;}',
  '.aw-oc-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;pointer-events:auto;}',
  '.aw-oc-pill,.aw-oc-btn{appearance:none;border:1px solid rgba(158,197,254,0.42);background:rgba(11,16,26,0.92);color:#eef4ff;border-radius:999px;min-height:36px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px;box-shadow:0 4px 16px rgba(0,0,0,0.4);box-sizing:border-box;}',
  '.aw-oc-pill:hover,.aw-oc-btn:hover{background:rgba(20,30,48,0.96);border-color:#93c5fd;}',
  '.aw-oc-pill:focus-visible,.aw-oc-btn:focus-visible{outline:2px solid #93c5fd;outline-offset:2px;}',
  '.aw-oc-btn-primary{background:#1d4ed8;border-color:#93c5fd;color:#ffffff;}',
  '.aw-oc-btn-primary:hover{background:#2563eb;}',
  '.aw-oc-btn-danger{background:rgba(127,29,29,0.92);border-color:rgba(252,165,165,0.6);color:#fff5f5;}',
  '.aw-oc-btn-danger:hover{background:rgba(153,27,27,0.96);}',
  '.aw-oc-toast{pointer-events:auto;background:rgba(11,16,26,0.95);border:1px solid rgba(147,197,253,0.55);border-radius:12px;padding:10px 12px;max-width:min(300px,calc(100dvw - 24px));display:flex;flex-direction:column;gap:8px;box-shadow:0 10px 28px rgba(0,0,0,0.48);box-sizing:border-box;}',
  '.aw-oc-drawer{pointer-events:auto;background:rgba(11,16,26,0.95);border:1px solid rgba(158,197,254,0.45);border-radius:12px;padding:12px;width:290px;max-width:min(290px,calc(100dvw - 24px));display:flex;flex-direction:column;gap:10px;box-shadow:0 12px 32px rgba(0,0,0,0.52);box-sizing:border-box;}',
  '.aw-oc-drawer[hidden],.aw-oc-toast[hidden]{display:none;}',
  '.aw-oc-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;}',
  '.aw-oc-title{font-weight:700;font-size:13px;color:#ffffff;margin:0;}',
  '.aw-oc-sub{color:#c7d8f7;font-size:11px;margin:0;}',
  '.aw-oc-bar{width:100%;height:6px;border-radius:999px;background:rgba(148,163,184,0.28);overflow:hidden;}',
  '.aw-oc-fill{height:100%;background:#60a5fa;border-radius:999px;width:0%;transition:width 140ms ease;}',
  '.aw-oc-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;font-size:11px;color:#dbeafe;}',
  '.aw-oc-actions{display:flex;flex-wrap:wrap;gap:6px;}',
  '.aw-oc-live{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}',
  '@media (max-width: 600px){.aw-oc-host{bottom:max(10px,env(safe-area-inset-bottom,0px));}.aw-oc-drawer,.aw-oc-toast{width:min(290px,calc(100dvw - 20px));max-width:calc(100dvw - 20px);}.aw-oc-pill,.aw-oc-btn{min-height:36px;}}',
  '@media (prefers-reduced-motion: reduce){.aw-oc-fill{transition:none;}}',
  '@media (forced-colors: active){.aw-oc-host,.aw-oc-drawer,.aw-oc-toast,.aw-oc-pill,.aw-oc-btn,.aw-oc-pill:hover,.aw-oc-btn:hover,.aw-oc-btn-primary:hover,.aw-oc-btn-danger:hover{forced-color-adjust:auto;}.aw-oc-pill:focus-visible,.aw-oc-btn:focus-visible{outline:2px solid Highlight;outline-offset:2px;}}',
].join('\n');

export interface AttachOfflineCacheOptions {
  /** Override `window` target (defaults to `globalThis.window`). */
  readonly win?: (Window & Record<string, unknown>) | null;
  /** Override `document` target (defaults to `globalThis.document`). */
  readonly doc?: Document | null;
  /** Injectable `CacheStorage` for deterministic tests. */
  readonly caches?: CacheStorage | null;
  /** Injectable `fetch` for deterministic tests. */
  readonly fetchFn?: typeof fetch | null;
  /** Injectable `sessionStorage`. */
  readonly sessionStorage?: StorageLike | null;
  /** Injectable `localStorage`. */
  readonly localStorage?: StorageLike | null;
  /** Override page origin (defaults to `win.location.origin`). */
  readonly origin?: string;
  /** Override page relative path (defaults to `win.location.pathname + search`). */
  readonly currentPath?: string;
  /** Override cache byte budget (defaults to 32 MiB). */
  readonly budgetBytes?: number;
  /** Override debounce ms for live spot persistence (defaults to `1500 ms`). */
  readonly debounceMs?: number;
  /** Additional same-origin static asset URLs to include during pre-warm. */
  readonly extraPrewarmUrls?: readonly string[];
  /** Whether to run a gentle deferred pre-warm pass after boot (default `true`). */
  readonly autoPrewarm?: boolean;
  /** Delay before deferred pre-warm runs in ms (default `250`). */
  readonly prewarmDelayMs?: number;
  /** Wall-clock ms provider (default `Date.now`). */
  readonly nowMs?: () => number;
  /** Optional navigation hook when resuming a spot on a different ring/preset. */
  readonly onNavigate?: (safePath: string) => void;
}

export interface OfflineCacheController {
  readonly cache: OfflineCacheManager;
  readonly tracker: ResumeSessionTracker;
  /** Whether the status drawer is currently expanded. */
  readonly open: boolean;
  /** Returns latest cache stats snapshot. */
  getStats(): OfflineCacheStats;
  /** Returns the currently available resumable spot (if any). */
  getResumeSpot(): ResumeSpotSnapshot | null;
  /** Expands or collapses the drawer. */
  setOpen(open: boolean): void;
  /** Toggles the drawer open/closed. */
  toggleOpen(): boolean;
  /** Runs a pre-warm pass over discovered + extra same-origin static assets. */
  prewarmNow(): Promise<PrewarmResult>;
  /** Clears the `arcward-assets-v1` cache bucket and updates HUD status. */
  clearCache(): Promise<{ clearedEntries: number; clearedBytes: number }>;
  /** Restores the saved spot (instant sim teleport on same ring/preset, or safe same-origin navigate). */
  resumeLastSpot(): boolean;
  /** Dismisses the quick-resume boot toast without deleting stored cache. */
  dismissResumeToast(): void;
  /** Removes DOM, listeners, timers, ref-counted `<style>`, and window handle idempotently. */
  stop(): void;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown or listener errors.
  }
}

function isEditableNode(node: EventTarget | null | undefined): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (k: string) => string | null;
  };
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  }
  if (typeof el.getAttribute === 'function') {
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'combobox' || role === 'searchbox') return true;
  }
  return false;
}

function isEditableEventTarget(ev: KeyboardEvent, doc?: Document | null): boolean {
  if (isEditableNode(ev.target)) return true;
  if (typeof ev.composedPath === 'function') {
    try {
      for (const node of ev.composedPath()) {
        if (isEditableNode(node)) return true;
      }
    } catch {
      // Ignore synthetic event composedPath failures.
    }
  }
  if (doc) {
    try {
      if (isEditableNode(doc.activeElement)) return true;
    } catch {
      // Ignore inaccessible activeElement in synthetic/sandboxed documents.
    }
  }
  return false;
}

function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors.
  }
  try {
    if (doc.querySelector?.('.aw-ui.aw-clean, .aw-clean')) return true;
  } catch {
    // Ignore querySelector errors.
  }
  return false;
}

function hasOpenModalDialog(doc: Document | null | undefined): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return Boolean(doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])'));
  } catch {
    return false;
  }
}

function focusElementOutsideCleanView(
  el: HTMLElement | null | undefined,
  doc: Document | null | undefined,
): void {
  if (!el || isCleanViewActive(doc)) return;
  try {
    el.focus?.();
  } catch {
    // Ignore focus failures in synthetic DOM environments.
  }
}

/**
 * Guards collision-free `Alt+Shift+Q` against wrong modifiers, repeats, IME composition,
 * editable targets (incl. Shadow DOM), open modal dialogs, and Clean View (`.aw-clean`).
 */
export function shouldIgnoreOfflineCacheHotkey(
  e: Pick<
    KeyboardEvent,
    | 'code'
    | 'defaultPrevented'
    | 'repeat'
    | 'isComposing'
    | 'keyCode'
    | 'altKey'
    | 'shiftKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'target'
    | 'composedPath'
  >,
  doc: Document | null | undefined,
): boolean {
  if (!e || e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (e.code !== OFFLINE_CACHE_HOTKEY_CODE) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isEditableEventTarget(e as KeyboardEvent, doc)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (isCleanViewActive(doc)) return true;
  return false;
}

function formatBytesMiB(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 KiB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function acquireStyle(doc: Document): void {
  const prev = styleRefsByDoc.get(doc) ?? 0;
  styleRefsByDoc.set(doc, prev + 1);
  if (doc.getElementById?.(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = OFFLINE_CACHE_CSS;
  (doc.head ?? doc.documentElement)?.appendChild?.(style);
}

function releaseStyle(doc: Document | null | undefined): void {
  if (!doc) return;
  const prev = styleRefsByDoc.get(doc) ?? 0;
  const next = prev > 0 ? prev - 1 : 0;
  if (next > 0) {
    styleRefsByDoc.set(doc, next);
    return;
  }
  styleRefsByDoc.delete(doc);
  try {
    doc.getElementById?.(STYLE_ID)?.remove?.();
  } catch {
    // Ignore teardown errors.
  }
}

function isFiniteRingPos(
  pos: unknown,
): pos is { readonly ts0: number; readonly s: number; readonly u: number; readonly h: number } {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return false;
  const p = pos as Record<string, unknown>;
  return (
    typeof p.ts0 === 'number' &&
    typeof p.s === 'number' &&
    typeof p.u === 'number' &&
    typeof p.h === 'number' &&
    Number.isFinite(p.ts0) &&
    Number.isFinite(p.s) &&
    Number.isFinite(p.u) &&
    Number.isFinite(p.h)
  );
}

function isFiniteLook(look: unknown): look is readonly [number, number] {
  return (
    Array.isArray(look) &&
    look.length >= 2 &&
    typeof look[0] === 'number' &&
    typeof look[1] === 'number' &&
    Number.isFinite(look[0]) &&
    Number.isFinite(look[1])
  );
}

/**
 * Attaches the `?flags=offline-cache` bounded Cache Storage manager, debounced tab-discard
 * spot saver, and WCAG 2.2 AA `#5106`-compliant pill/drawer/toast UI.
 */
export function attachOfflineCache(
  app: App,
  opts: AttachOfflineCacheOptions = {},
): OfflineCacheController {
  const safeOpts: AttachOfflineCacheOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win =
    safeOpts.win !== undefined
      ? safeOpts.win
      : typeof window !== 'undefined'
        ? (window as unknown as Window & Record<string, unknown>)
        : null;
  const doc =
    safeOpts.doc !== undefined ? safeOpts.doc : typeof document !== 'undefined' ? document : null;
  const rawNowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const nowMs = (): number => {
    try {
      const t = rawNowMs();
      if (typeof t === 'number' && Number.isFinite(t) && t >= 0) return Math.floor(t);
    } catch {
      // Fall back to wall clock on custom clock failure.
    }
    return Date.now();
  };
  const origin =
    safeOpts.origin ??
    (() => {
      try {
        return win?.location &&
          typeof win.location.origin === 'string' &&
          win.location.origin !== 'null'
          ? win.location.origin
          : 'https://arcward.app';
      } catch {
        return 'https://arcward.app';
      }
    })();

  const resolveCurrentPath = (): string => {
    if (typeof safeOpts.currentPath === 'string') return sanitizeResumePath(safeOpts.currentPath);
    try {
      const loc = win?.location;
      if (loc) return sanitizeResumePath(`${loc.pathname ?? '/'}${loc.search ?? ''}`);
    } catch {
      // Ignore location access error.
    }
    return '/';
  };

  const resolveCurrentSearch = (): string => {
    if (typeof safeOpts.currentPath === 'string') {
      const q = safeOpts.currentPath.indexOf('?');
      return q >= 0 ? safeOpts.currentPath.slice(q) : '';
    }
    try {
      return win?.location?.search ?? '';
    } catch {
      return '';
    }
  };

  const safeReadLiveView = () => {
    try {
      return app?.readLiveView?.() ?? null;
    } catch {
      return null;
    }
  };

  const safeReadCurrentView = () => {
    try {
      return app?.readCurrentView?.() ?? null;
    } catch {
      return null;
    }
  };

  const sessionStore = safeOpts.sessionStorage;
  const localStore = safeOpts.localStorage;

  const cache = createOfflineCacheManager({
    origin,
    budgetBytes: safeOpts.budgetBytes,
    caches: safeOpts.caches,
    fetchFn: safeOpts.fetchFn,
    storage: localStore,
    nowMs,
  });

  // Capture any saved spot from a prior tab-discard/crash BEFORE live saves can overwrite it.
  const initialSaved = readResumeSpot(sessionStore, localStore);

  const initialLive = safeReadLiveView();
  const initialCur = safeReadCurrentView();
  let currentRingName = app?.address?.ring ?? app?.spec?.name ?? 'arcward';
  let currentRingClass = app?.spec?.ringClass ?? 'great';
  let currentEnds = app?.spec?.ends ?? 'rim';
  let currentPreset = extractPresetFromLocation(
    resolveCurrentSearch(),
    app?.spec?.generator,
    currentEnds,
  );
  let currentMode: 'walk' | 'fly' = initialCur?.mode === 'fly' ? 'fly' : 'walk';
  let latestPos = isFiniteRingPos(initialLive?.pos)
    ? initialLive.pos
    : isFiniteRingPos(initialCur?.pos)
      ? initialCur.pos
      : null;
  let latestLook: readonly [number, number] = isFiniteLook(initialLive?.look)
    ? initialLive.look
    : isFiniteLook(initialCur?.look)
      ? initialCur.look
      : ([0, 0] as const);

  let resumableSpot: ResumeSpotSnapshot | null = initialSaved;
  let showBootToast =
    initialSaved !== null &&
    isMeaningfullyDifferentSpot(
      initialSaved,
      latestPos ? { ringName: currentRingName, preset: currentPreset, pos: latestPos } : null,
    );
  // Don't overwrite the un-resumed prior tab's spot with an idle spawn until the player moves,
  // switches rings, resumes, or dismisses the boot toast.
  let canPersistLiveSpot = !showBootToast;
  let drawerOpen = false;
  let stopped = false;
  let prewarmTimer: ReturnType<typeof setTimeout> | undefined;

  const buildLiveSnapshot = (): ResumeSpotSnapshot | null => {
    if (!canPersistLiveSpot) return null;
    const live = safeReadLiveView();
    const cur = safeReadCurrentView();
    const pos = isFiniteRingPos(live?.pos)
      ? live.pos
      : isFiniteRingPos(cur?.pos)
        ? cur.pos
        : latestPos;
    const look = isFiniteLook(live?.look)
      ? live.look
      : isFiniteLook(cur?.look)
        ? cur.look
        : latestLook;
    if (!isFiniteRingPos(pos) || !isFiniteLook(look)) {
      return null;
    }
    return {
      v: 1,
      savedAtMs: nowMs(),
      ringName: currentRingName,
      ringClass: currentRingClass,
      preset: currentPreset,
      ends: currentEnds,
      path: resolveCurrentPath(),
      pos: {
        ts0: Math.trunc(pos.ts0) === 0 ? 0 : Math.trunc(pos.ts0),
        s: pos.s,
        u: pos.u,
        h: pos.h,
      },
      look: [look[0], look[1]],
      mode: cur?.mode === 'fly' ? 'fly' : cur?.mode === 'walk' ? 'walk' : currentMode,
    };
  };

  const tracker = createResumeSessionTracker({
    readSnapshot: buildLiveSnapshot,
    debounceMs: safeOpts.debounceMs,
    sessionStorage: sessionStore,
    localStorage: localStore,
    win,
    doc,
    onSaved: (snap) => {
      resumableSpot = snap;
      renderUi();
    },
  });

  // --- DOM Construction (0 innerHTML, WCAG 2.2 AA, #5106-compliant) ---
  let host: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let drawerEl: HTMLElement | null = null;
  let toastEl: HTMLDivElement | null = null;
  let toastSummaryEl: HTMLParagraphElement | null = null;
  let statusLineEl: HTMLParagraphElement | null = null;
  let meterFillEl: HTMLDivElement | null = null;
  let statEntriesEl: HTMLSpanElement | null = null;
  let statBytesEl: HTMLSpanElement | null = null;
  let statHitsEl: HTMLSpanElement | null = null;
  let statEvictsEl: HTMLSpanElement | null = null;
  let drawerResumeBox: HTMLDivElement | null = null;
  let drawerResumeLabel: HTMLParagraphElement | null = null;
  let liveRegionEl: HTMLDivElement | null = null;
  let styleAcquired = false;

  const announce = (msg: string): void => {
    if (!liveRegionEl) return;
    liveRegionEl.textContent = msg;
  };

  const renderUi = (): void => {
    if (stopped || !host) return;
    const stats = cache.getStats();
    const pct =
      stats.budgetBytes > 0
        ? Math.min(100, Math.round((stats.totalBytes / stats.budgetBytes) * 100))
        : 0;

    if (pillBtn) {
      pillBtn.textContent = stats.available
        ? `Cache ${stats.entryCount} · Alt+Shift+Q`
        : 'Cache Fallback · Alt+Shift+Q';
      pillBtn.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
    }
    if (drawerEl) {
      drawerEl.hidden = !drawerOpen;
    }
    if (statusLineEl) {
      let swTag = '';
      try {
        const nav = (win as { navigator?: Navigator } | null)?.navigator;
        if (nav?.serviceWorker?.controller) swTag = ' · SW active';
      } catch {
        // Ignore restricted navigator access.
      }
      statusLineEl.textContent = stats.available
        ? `${OFFLINE_CACHE_NAME}${swTag} · ${formatBytesMiB(stats.totalBytes)} / ${formatBytesMiB(stats.budgetBytes)} (${pct}%)`
        : 'Cache Storage unavailable (private/sandbox fallback active).';
    }
    if (meterFillEl) {
      meterFillEl.style.width = `${pct}%`;
    }
    if (statEntriesEl) statEntriesEl.textContent = `Assets: ${stats.entryCount}`;
    if (statBytesEl) statBytesEl.textContent = `Used: ${formatBytesMiB(stats.totalBytes)}`;
    if (statHitsEl) statHitsEl.textContent = `Hits/Miss: ${stats.hits}/${stats.misses}`;
    if (statEvictsEl) {
      statEvictsEl.textContent = `Evicts/Quota: ${stats.evictions}/${stats.quotaErrors}`;
    }

    if (toastEl && toastSummaryEl) {
      if (showBootToast && resumableSpot) {
        const presetTag = resumableSpot.preset ? ` · ${resumableSpot.preset}` : '';
        const age = formatResumeAge(resumableSpot.savedAtMs, nowMs());
        toastSummaryEl.textContent = `${resumableSpot.ringName}${presetTag} (${Math.round(resumableSpot.pos.s)}m, ${Math.round(resumableSpot.pos.u)}m) · ${age}`;
        toastEl.hidden = false;
      } else {
        toastEl.hidden = true;
      }
    }

    if (drawerResumeBox && drawerResumeLabel) {
      if (resumableSpot) {
        const presetTag = resumableSpot.preset ? ` · ${resumableSpot.preset}` : '';
        const age = formatResumeAge(resumableSpot.savedAtMs, nowMs());
        drawerResumeLabel.textContent = `Last spot: ${resumableSpot.ringName}${presetTag} (${Math.round(resumableSpot.pos.s)}m, ${Math.round(resumableSpot.pos.u)}m, h=${Math.round(resumableSpot.pos.h)}m · ${age})`;
        drawerResumeBox.hidden = false;
      } else {
        drawerResumeBox.hidden = true;
      }
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    drawerOpen = Boolean(next);
    renderUi();
  };

  const toggleOpen = (): boolean => {
    setOpen(!drawerOpen);
    return drawerOpen;
  };

  const dismissResumeToast = (): void => {
    showBootToast = false;
    canPersistLiveSpot = true;
    renderUi();
  };

  const resumeLastSpot = (): boolean => {
    if (stopped || !resumableSpot) return false;
    const target = resumableSpot;
    showBootToast = false;
    canPersistLiveSpot = true;

    const sameWorld = target.ringName === currentRingName && target.preset === currentPreset;
    if (sameWorld && app?.sim) {
      try {
        if (target.mode !== currentMode) {
          app.sim.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: target.mode });
          currentMode = target.mode;
        }
        app.sim.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: target.pos,
          look: [target.look[0], target.look[1]],
        });
      } catch {
        return false;
      }
      latestPos = target.pos;
      latestLook = target.look;
      try {
        obs.event('offline_cache.resume', { kind: 'teleport', ringName: target.ringName });
      } catch {
        // Isolate telemetry errors.
      }
      announce(`Resumed last spot on ${target.ringName}.`);
      renderUi();
      return true;
    }

    const safePath = sanitizeResumePath(target.path);
    try {
      obs.event('offline_cache.resume', { kind: 'navigate', ringName: target.ringName });
    } catch {
      // Isolate telemetry errors.
    }
    try {
      if (typeof safeOpts.onNavigate === 'function') safeOpts.onNavigate(safePath);
      else navigateRingUrl(safePath, { app, win });
    } catch {
      return false;
    }
    announce(`Opening saved spot on ${target.ringName}.`);
    renderUi();
    return true;
  };

  const prewarmNow = async (): Promise<PrewarmResult> => {
    if (stopped) return { attempted: 0, cached: 0, hits: 0, skipped: 0 };
    const urls = discoverPrewarmUrls(doc, origin, safeOpts.extraPrewarmUrls ?? []);
    const result = await cache.prewarm(urls);
    if (!stopped) {
      announce(`Cached ${result.cached + result.hits} assets.`);
      renderUi();
    }
    return result;
  };

  const clearCache = async (): Promise<{ clearedEntries: number; clearedBytes: number }> => {
    if (stopped) return { clearedEntries: 0, clearedBytes: 0 };
    const res = await cache.clear();
    if (!stopped) {
      announce(`Cleared ${res.clearedEntries} cached assets.`);
      renderUi();
    }
    return res;
  };

  const onHostKeyDown = (ev: Event): void => {
    const ke = ev as KeyboardEvent;
    if (!ke) return;
    if (ke.code === 'Escape') return;
    if (ke.code === 'KeyH' && !ke.altKey && !ke.shiftKey && !ke.ctrlKey && !ke.metaKey) return;
    if (
      ke.code === OFFLINE_CACHE_HOTKEY_CODE &&
      ke.altKey &&
      ke.shiftKey &&
      !ke.ctrlKey &&
      !ke.metaKey
    ) {
      return;
    }
    ke.stopPropagation?.();
  };

  if (doc && typeof doc.createElement === 'function') {
    acquireStyle(doc);
    styleAcquired = true;

    host = doc.createElement('div');
    host.className = 'aw-oc-host';
    host.setAttribute('data-flag', 'offline-cache');
    host.addEventListener('keydown', onHostKeyDown);

    liveRegionEl = doc.createElement('div');
    liveRegionEl.className = 'aw-oc-live';
    liveRegionEl.setAttribute('aria-live', 'polite');
    liveRegionEl.setAttribute('role', 'status');
    host.appendChild(liveRegionEl);

    // Quick-resume boot toast (hidden unless a meaningfully different prior spot exists).
    toastEl = doc.createElement('div');
    toastEl.className = 'aw-oc-toast';
    toastEl.setAttribute('role', 'region');
    toastEl.setAttribute('aria-label', 'Resume last spot');
    toastEl.hidden = true;

    const toastTitle = doc.createElement('p');
    toastTitle.className = 'aw-oc-title';
    toastTitle.textContent = 'Previous session spot saved';
    toastEl.appendChild(toastTitle);

    toastSummaryEl = doc.createElement('p');
    toastSummaryEl.className = 'aw-oc-sub';
    toastEl.appendChild(toastSummaryEl);

    const toastActions = doc.createElement('div');
    toastActions.className = 'aw-oc-actions';

    const toastResumeBtn = doc.createElement('button');
    toastResumeBtn.type = 'button';
    toastResumeBtn.className = 'aw-oc-btn aw-oc-btn-primary';
    toastResumeBtn.textContent = 'Resume Last Spot';
    toastResumeBtn.addEventListener('click', () => {
      resumeLastSpot();
    });
    toastActions.appendChild(toastResumeBtn);

    const toastDismissBtn = doc.createElement('button');
    toastDismissBtn.type = 'button';
    toastDismissBtn.className = 'aw-oc-btn';
    toastDismissBtn.textContent = 'Dismiss';
    toastDismissBtn.addEventListener('click', () => {
      dismissResumeToast();
    });
    toastActions.appendChild(toastDismissBtn);

    toastEl.appendChild(toastActions);
    host.appendChild(toastEl);

    // Collapsible status drawer.
    drawerEl = doc.createElement('section');
    drawerEl.className = 'aw-oc-drawer';
    drawerEl.setAttribute('aria-label', 'Offline Cache and Tab Resume');
    drawerEl.hidden = true;

    const hdr = doc.createElement('div');
    hdr.className = 'aw-oc-hdr';
    const title = doc.createElement('h2');
    title.className = 'aw-oc-title';
    title.textContent = 'Offline Cache & Resume';
    hdr.appendChild(title);

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-oc-btn';
    closeBtn.setAttribute('aria-label', 'Close Offline Cache drawer (Escape)');
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => {
      setOpen(false);
      focusElementOutsideCleanView(pillBtn, doc);
    });
    hdr.appendChild(closeBtn);
    drawerEl.appendChild(hdr);

    statusLineEl = doc.createElement('p');
    statusLineEl.className = 'aw-oc-sub';
    drawerEl.appendChild(statusLineEl);

    const bar = doc.createElement('div');
    bar.className = 'aw-oc-bar';
    meterFillEl = doc.createElement('div');
    meterFillEl.className = 'aw-oc-fill';
    bar.appendChild(meterFillEl);
    drawerEl.appendChild(bar);

    const grid = doc.createElement('div');
    grid.className = 'aw-oc-grid';
    statEntriesEl = doc.createElement('span');
    statBytesEl = doc.createElement('span');
    statHitsEl = doc.createElement('span');
    statEvictsEl = doc.createElement('span');
    grid.appendChild(statEntriesEl);
    grid.appendChild(statBytesEl);
    grid.appendChild(statHitsEl);
    grid.appendChild(statEvictsEl);
    drawerEl.appendChild(grid);

    const actions = doc.createElement('div');
    actions.className = 'aw-oc-actions';

    const prewarmBtn = doc.createElement('button');
    prewarmBtn.type = 'button';
    prewarmBtn.className = 'aw-oc-btn aw-oc-btn-primary';
    prewarmBtn.textContent = 'Pre-warm Assets';
    prewarmBtn.addEventListener('click', () => {
      void prewarmNow();
    });
    actions.appendChild(prewarmBtn);

    const clearBtn = doc.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'aw-oc-btn aw-oc-btn-danger';
    clearBtn.textContent = 'Clear Cache';
    clearBtn.addEventListener('click', () => {
      void clearCache();
    });
    actions.appendChild(clearBtn);
    drawerEl.appendChild(actions);

    drawerResumeBox = doc.createElement('div');
    drawerResumeBox.className = 'aw-oc-actions';
    drawerResumeBox.hidden = true;

    drawerResumeLabel = doc.createElement('p');
    drawerResumeLabel.className = 'aw-oc-sub';
    drawerResumeBox.appendChild(drawerResumeLabel);

    const drawerResumeBtn = doc.createElement('button');
    drawerResumeBtn.type = 'button';
    drawerResumeBtn.className = 'aw-oc-btn aw-oc-btn-primary';
    drawerResumeBtn.textContent = 'Resume Last Spot';
    drawerResumeBtn.addEventListener('click', () => {
      resumeLastSpot();
    });
    drawerResumeBox.appendChild(drawerResumeBtn);

    const forgetBtn = doc.createElement('button');
    forgetBtn.type = 'button';
    forgetBtn.className = 'aw-oc-btn';
    forgetBtn.textContent = 'Forget Spot';
    forgetBtn.addEventListener('click', () => {
      clearResumeSpot(sessionStore, localStore);
      resumableSpot = null;
      showBootToast = false;
      canPersistLiveSpot = true;
      announce('Cleared saved resume spot.');
      renderUi();
    });
    drawerResumeBox.appendChild(forgetBtn);
    drawerEl.appendChild(drawerResumeBox);

    host.appendChild(drawerEl);

    // Compact toggle pill.
    const row = doc.createElement('div');
    row.className = 'aw-oc-row';

    pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-oc-pill';
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.setAttribute('aria-label', 'Toggle Offline Cache and Resume drawer (Alt+Shift+Q)');
    pillBtn.addEventListener('click', () => {
      toggleOpen();
    });
    row.appendChild(pillBtn);
    host.appendChild(row);

    (doc.body ?? doc.documentElement)?.appendChild?.(host);
    renderUi();
  }

  // Capture-phase Escape closes the open drawer cleanly before gameplay/other listeners react.
  const onEscapeCapture = (ev: Event): void => {
    if (stopped || !drawerOpen) return;
    const ke = ev as KeyboardEvent;
    if (!ke || ke.defaultPrevented || ke.repeat) return;
    if (ke.isComposing || ke.keyCode === 229) return;
    if (ke.code !== 'Escape') return;
    if (isEditableEventTarget(ke, doc)) return;
    if (hasOpenModalDialog(doc)) return;
    if (isCleanViewActive(doc)) return;
    ke.preventDefault?.();
    ke.stopPropagation?.();
    setOpen(false);
    focusElementOutsideCleanView(pillBtn, doc);
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (shouldIgnoreOfflineCacheHotkey(ke, doc)) return;
    ke.preventDefault?.();
    toggleOpen();
  };

  safeCall(() => win?.addEventListener?.('keydown', onEscapeCapture, true));
  safeCall(() => win?.addEventListener?.('keydown', onKeyDown));

  let offView: (() => void) | undefined;
  try {
    offView = app?.sim?.on('view', (m) => {
      if (stopped || !m || typeof m !== 'object') return;
      if (m.mode === 'fly' || m.mode === 'walk') currentMode = m.mode;
      if (!isFiniteRingPos(m.pos) || !isFiniteLook(m.look)) return;
      if (latestPos === null) {
        latestPos = m.pos;
        latestLook = m.look;
        if (showBootToast && resumableSpot) {
          const stillDifferent = isMeaningfullyDifferentSpot(resumableSpot, {
            ringName: currentRingName,
            preset: currentPreset,
            pos: m.pos,
          });
          if (!stillDifferent) {
            showBootToast = false;
            canPersistLiveSpot = true;
          }
          renderUi();
        }
        return;
      }
      const movedFromInitial =
        m.pos.ts0 !== latestPos.ts0 ||
        Math.hypot(m.pos.s - latestPos.s, m.pos.u - latestPos.u, m.pos.h - latestPos.h) >= 2;
      latestPos = m.pos;
      latestLook = m.look;
      if (movedFromInitial) {
        canPersistLiveSpot = true;
        tracker.scheduleSave();
      }
    });
  } catch {
    offView = undefined;
  }

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.((next) => {
      if (stopped || !next || typeof next !== 'object') return;
      currentRingName = next.address?.ring ?? next.spec?.name ?? currentRingName;
      currentRingClass = next.spec?.ringClass ?? currentRingClass;
      currentEnds = next.spec?.ends ?? 'rim';
      currentPreset = extractPresetFromLocation(
        resolveCurrentSearch(),
        next.spec?.generator,
        currentEnds,
      );
      if (next.mode === 'fly' || next.mode === 'walk') currentMode = next.mode;
      if (isFiniteRingPos(next.spawn)) latestPos = next.spawn;
      if (isFiniteLook(next.look)) latestLook = next.look;
      canPersistLiveSpot = true;
      tracker.scheduleSave();
      renderUi();
    });
  } catch {
    offRing = undefined;
  }

  const offPopstate = installSpaPopstateSync(app, win);
  // Sync existing Cache Storage metadata on boot and optionally run a gentle deferred pre-warm.
  void cache
    .sync()
    .then(() => {
      if (!stopped) renderUi();
    })
    .catch(() => {});

  if (safeOpts.autoPrewarm !== false) {
    const delay =
      typeof safeOpts.prewarmDelayMs === 'number' &&
      Number.isFinite(safeOpts.prewarmDelayMs) &&
      safeOpts.prewarmDelayMs >= 0
        ? Math.min(MAX_PREWARM_DELAY_MS, Math.floor(safeOpts.prewarmDelayMs))
        : 250;
    prewarmTimer = setTimeout(() => {
      prewarmTimer = undefined;
      if (!stopped) {
        void prewarmNow();
      }
    }, delay);
  }

  const prevGlobal = win ? win[OFFLINE_CACHE_GLOBAL_KEY] : undefined;

  const controller: OfflineCacheController = {
    cache,
    tracker,
    get open(): boolean {
      return drawerOpen && !stopped;
    },
    getStats: () => cache.getStats(),
    getResumeSpot: () => resumableSpot,
    setOpen,
    toggleOpen,
    prewarmNow,
    clearCache,
    resumeLastSpot,
    dismissResumeToast,
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (prewarmTimer !== undefined) {
        clearTimeout(prewarmTimer);
        prewarmTimer = undefined;
      }
      safeCall(offPopstate);
      safeCall(offView);
      safeCall(offRing);
      safeCall(() => tracker.stop());
      safeCall(() => win?.removeEventListener?.('keydown', onEscapeCapture, true));
      safeCall(() => win?.removeEventListener?.('keydown', onKeyDown));
      safeCall(() => host?.removeEventListener?.('keydown', onHostKeyDown));
      safeCall(() => host?.remove?.());
      host = null;
      pillBtn = null;
      drawerEl = null;
      toastEl = null;
      toastSummaryEl = null;
      statusLineEl = null;
      meterFillEl = null;
      statEntriesEl = null;
      statBytesEl = null;
      statHitsEl = null;
      statEvictsEl = null;
      drawerResumeBox = null;
      drawerResumeLabel = null;
      liveRegionEl = null;
      if (styleAcquired) {
        styleAcquired = false;
        releaseStyle(doc);
      }
      if (win && win[OFFLINE_CACHE_GLOBAL_KEY] === controller) {
        try {
          if (prevGlobal === undefined) delete win[OFFLINE_CACHE_GLOBAL_KEY];
          else win[OFFLINE_CACHE_GLOBAL_KEY] = prevGlobal;
        } catch {
          win[OFFLINE_CACHE_GLOBAL_KEY] = prevGlobal;
        }
      }
    },
  };

  if (win) {
    try {
      win[OFFLINE_CACHE_GLOBAL_KEY] = controller;
    } catch {
      // Ignore read-only window hosts.
    }
  }

  return controller;
}
