// Lazy-loaded `?flags=shared-directory` controller & WCAG 2.2 AA Directory Modal:
// Privacy-first Shared-Worlds Active Directory (`GET /_/w/directory?limit=20`) with zero
// automatic network requests on private `/r/` worlds, 1-click Join World links, AI Explorers
// badges, Start a New Shared World form, collision-free `Alt+Shift+7`, capture-phase `Escape`,
// and idempotent `stop()` teardown.
import type { App } from '../app.ts';
import { isReported, onReportsChanged } from '../echo-stones/report-visibility.ts';
import { navigateRingUrl } from '../skeleton/spa-ring-nav.ts';
import {
  buildJoinSharedWorldUrl,
  buildMcpJoinCliCommand,
  DEFAULT_DIRECTORY_LIMIT,
  fetchSharedDirectory,
  filterSharedDirectoryEntries,
  formatRelativeActivity,
  hasBlockingModalDialog,
  isCleanViewActive,
  isEditableSharedDirectoryTarget,
  isSharedWorldPath,
  SHARED_DIRECTORY_ENDPOINT,
  SHARED_DIRECTORY_FILTERS,
  type SharedDirectoryEntry,
  type SharedDirectoryFilterId,
  shouldHandleSharedDirectoryEscape,
  shouldToggleSharedDirectoryKey,
} from './model.ts';

export const SHARED_DIRECTORY_STATUS_EVENT = 'arcward:shared-directory-status';

const STYLE_ID = 'aw-shared-directory-styles';
const styleRefCounts = new WeakMap<Document, number>();

export type SharedDirectoryLoadState = 'idle' | 'consent' | 'loading' | 'loaded' | 'error';

export interface SharedDirectoryController {
  readonly open: boolean;
  readonly isSharedWorld: boolean;
  readonly loadState: SharedDirectoryLoadState;
  readonly entries: readonly SharedDirectoryEntry[];
  readonly filteredEntries: readonly SharedDirectoryEntry[];
  readonly filter: SharedDirectoryFilterId;
  readonly searchQuery: string;
  readonly lastError: string | null;
  setOpen(next: boolean): void;
  setFilter(next: SharedDirectoryFilterId): void;
  setSearchQuery(next: string): void;
  copyMcpJoinCommand(ringKey: string): Promise<boolean>;
  refresh(): Promise<void>;
  stop(): void;
}

export interface AttachSharedDirectoryOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly pathname?: string;
  readonly endpoint?: string;
  readonly limit?: number;
  readonly fetchFn?: typeof fetch;
  readonly nowMs?: () => number;
  readonly navigate?: (url: string) => void;
  readonly copyText?: (text: string) => Promise<void> | void;
}

function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-sd-host {
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  z-index: var(--aw-z-hud-pill, 15);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
.aw-sd-host[data-open="true"],
.aw-sd-host:has([data-open="true"]),
.aw-sd-host:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
body:has(.aw-oneill-pill:not([hidden])) .aw-sd-host,
body:has(.aw-first-light:not([hidden])) .aw-sd-host,
body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])) .aw-sd-host {
  top: 108px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])) .aw-sd-host,
body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])) .aw-sd-host {
  top: 152px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])) .aw-sd-host {
  top: 196px;
}
html.aw-clean .aw-sd-host,
body.aw-clean .aw-sd-host,
.aw-ui.aw-clean .aw-sd-host,
.aw-clean .aw-sd-host,
body:has(.aw-ui.aw-clean) .aw-sd-host,
html.aw-clean dialog.aw-sd-dialog,
body.aw-clean dialog.aw-sd-dialog,
.aw-ui.aw-clean dialog.aw-sd-dialog,
.aw-clean dialog.aw-sd-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-sd-dialog {
  display: none;
}
.aw-sd-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid rgba(118, 184, 255, 0.42);
  background: rgba(11, 18, 32, 0.92);
  color: #f0f6fc;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
}
.aw-sd-pill:hover,
.aw-sd-btn:hover,
.aw-sd-join:hover {
  background: rgba(24, 40, 70, 0.96);
  border-color: rgba(126, 200, 255, 0.78);
}
.aw-sd-pill:focus-visible,
.aw-sd-btn:focus-visible,
.aw-sd-join:focus-visible,
.aw-sd-input:focus-visible,
.aw-sd-search-input:focus-visible,
.aw-sd-filter-chip:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-sd-dialog {
  box-sizing: border-box;
  width: min(560px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  max-height: min(680px, calc(100vh - 48px));
  margin: auto;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid rgba(118, 184, 255, 0.48);
  background: rgba(10, 16, 28, 0.96);
  color: #f0f6fc;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.62);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.aw-sd-dialog::backdrop {
  background: rgba(4, 8, 16, 0.62);
}
.aw-sd-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.aw-sd-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f4f8ff;
}
.aw-sd-actions {
  display: flex;
  gap: 8px;
}
.aw-sd-btn,
.aw-sd-join {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 5px 11px;
  border-radius: 8px;
  border: 1px solid rgba(140, 185, 240, 0.38);
  background: rgba(20, 34, 58, 0.94);
  color: #f2f7ff;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}
.aw-sd-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.aw-sd-primary {
  background: rgba(28, 86, 134, 0.96);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-sd-status {
  margin: 0 0 12px;
  color: #c8dcf2;
  font-size: 12px;
  line-height: 1.45;
}
.aw-sd-consent {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid rgba(118, 184, 255, 0.3);
  background: rgba(16, 26, 46, 0.88);
  margin-bottom: 12px;
}
.aw-sd-consent[hidden],
.aw-sd-error[hidden],
.aw-sd-controls[hidden] {
  display: none;
}
.aw-sd-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid rgba(118, 184, 255, 0.26);
  background: rgba(13, 22, 38, 0.92);
}
.aw-sd-search-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.aw-sd-search-input {
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid rgba(140, 185, 240, 0.42);
  background: #070c16;
  color: #f2f7ff;
  font-size: 12px;
}
.aw-sd-search-input::placeholder {
  color: #9db7d8;
}
.aw-sd-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-sd-filter-chip {
  min-height: 28px;
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid rgba(140, 185, 240, 0.4);
  background: #14223b;
  color: #f0f6fc;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.aw-sd-filter-chip[aria-pressed="true"] {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-sd-controls-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11px;
}
.aw-sd-filter-count {
  color: #c8dcf2;
  font-variant-numeric: tabular-nums;
}
.aw-sd-copy-status {
  color: #bae6fd;
  min-height: 15px;
}
.aw-sd-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 146, 138, 0.55);
  background: rgba(66, 22, 26, 0.9);
  color: #ffdeda;
  font-size: 12px;
  margin-bottom: 12px;
}
.aw-sd-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 0 14px;
  padding: 0;
  list-style: none;
}
.aw-sd-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(118, 184, 255, 0.28);
  background: rgba(15, 25, 44, 0.9);
}
.aw-sd-card-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.aw-sd-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-sd-slug {
  font-size: 13px;
  font-weight: 700;
  color: #f4f9ff;
}
.aw-sd-agent-badge {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  background: #0d5266;
  border: 1px solid rgba(94, 242, 255, 0.55);
  color: #e9fdff;
  font-size: 11px;
  font-weight: 600;
}
.aw-sd-habitat-badge,
.aw-sd-gen-badge {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(140, 185, 240, 0.42);
  background: #162540;
  color: #e8f3ff;
  font-size: 11px;
  font-weight: 600;
}
.aw-sd-habitat-badge[data-habitat="Island Three"],
.aw-sd-habitat-badge[data-habitat="Deep Cylinder"] {
  border-color: #fbbf24;
  background: #35270b;
  color: #fef3c7;
}
.aw-sd-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex: none;
}
.aw-sd-copy-mcp {
  background: #075985;
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-sd-copy-mcp:hover {
  background: #0369a1;
  border-color: #bae6fd;
}
.aw-sd-empty-filter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px dashed rgba(140, 185, 240, 0.35);
  background: rgba(15, 25, 44, 0.72);
  color: #d0e2f8;
  font-size: 12px;
}
.aw-sd-meta {
  color: #c2d6ee;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.aw-sd-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid rgba(118, 184, 255, 0.24);
}
.aw-sd-form-label {
  font-size: 12px;
  font-weight: 600;
  color: #e4f0ff;
}
.aw-sd-form-row {
  display: flex;
  gap: 8px;
}
.aw-sd-input {
  flex: 1;
  min-width: 0;
  min-height: 34px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(140, 185, 240, 0.42);
  background: rgba(7, 12, 22, 0.94);
  color: #f2f7ff;
  font-size: 13px;
}
.aw-sd-form-msg {
  margin: 0;
  min-height: 16px;
  font-size: 11px;
  color: #ffd3a8;
}
@media (max-width: 600px) {
  .aw-sd-host {
    max-width: calc(100dvw - 20px);
  }
  dialog.aw-sd-dialog,
  .aw-sd-dialog {
    width: calc(100dvw - 24px);
    max-width: calc(100dvw - 24px);
    padding: 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-sd-pill,
  .aw-sd-btn,
  .aw-sd-join,
  .aw-sd-filter-chip {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sd-dialog,
  .aw-sd-card,
  .aw-sd-consent,
  .aw-sd-controls,
  .aw-sd-error,
  .aw-sd-empty-filter,
  .aw-sd-agent-badge,
  .aw-sd-habitat-badge,
  .aw-sd-habitat-badge[data-habitat="Island Three"],
  .aw-sd-habitat-badge[data-habitat="Deep Cylinder"],
  .aw-sd-gen-badge {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-sd-title,
  .aw-sd-status,
  .aw-sd-filter-count,
  .aw-sd-copy-status,
  .aw-sd-slug,
  .aw-sd-meta,
  .aw-sd-form-label,
  .aw-sd-form-msg {
    color: CanvasText;
  }
  .aw-sd-pill,
  .aw-sd-pill:hover,
  .aw-sd-pill:focus-visible,
  .aw-sd-btn,
  .aw-sd-btn:hover,
  .aw-sd-btn:focus-visible,
  .aw-sd-join,
  .aw-sd-join:hover,
  .aw-sd-join:focus-visible,
  .aw-sd-copy-mcp,
  .aw-sd-copy-mcp:hover,
  .aw-sd-copy-mcp:focus-visible,
  .aw-sd-filter-chip,
  .aw-sd-filter-chip:hover,
  .aw-sd-filter-chip:focus-visible {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-sd-primary,
  .aw-sd-primary:hover,
  .aw-sd-primary:focus-visible,
  .aw-sd-filter-chip[aria-pressed="true"],
  .aw-sd-filter-chip[aria-pressed="true"]:hover,
  .aw-sd-filter-chip[aria-pressed="true"]:focus-visible {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-sd-btn:disabled,
  .aw-sd-btn:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-sd-input,
  .aw-sd-input:focus-visible,
  .aw-sd-search-input,
  .aw-sd-search-input:focus-visible {
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-sd-input::placeholder,
  .aw-sd-search-input::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-sd-pill:focus-visible,
  .aw-sd-btn:focus-visible,
  .aw-sd-join:focus-visible,
  .aw-sd-copy-mcp:focus-visible,
  .aw-sd-filter-chip:focus-visible,
  .aw-sd-input:focus-visible,
  .aw-sd-search-input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
  (doc.head ?? doc.documentElement ?? doc.body)?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const next = (styleRefCounts.get(doc) ?? 0) - 1;
  if (next <= 0) {
    styleRefCounts.delete(doc);
    try {
      doc.getElementById?.(STYLE_ID)?.remove?.();
    } catch {
      // Ignore already-detached style teardown errors.
    }
  } else {
    styleRefCounts.set(doc, next);
  }
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate listener / teardown throws.
  }
}

function isValidDirectoryFilter(v: unknown): v is SharedDirectoryFilterId {
  return v === 'all' || v === 'open-rings' || v === 'oneill-cylinders' || v === 'with-activity';
}

function createButton(doc: Document, label: string, className: string): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  return btn;
}

export function attachSharedDirectory(
  app: App,
  opts: AttachSharedDirectoryOptions = {},
): SharedDirectoryController {
  const safeOpts: AttachSharedDirectoryOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const endpoint = safeOpts.endpoint ?? SHARED_DIRECTORY_ENDPOINT;
  const limit = safeOpts.limit ?? DEFAULT_DIRECTORY_LIMIT;

  const initialPathname =
    typeof safeOpts.pathname === 'string'
      ? safeOpts.pathname
      : typeof win?.location?.pathname === 'string'
        ? win.location.pathname
        : '/r/';
  let sharedWorld = isSharedWorldPath(initialPathname);
  let open = false;
  let loadState: SharedDirectoryLoadState = sharedWorld ? 'idle' : 'consent';
  let entries: readonly SharedDirectoryEntry[] = [];
  const visible = (e: SharedDirectoryEntry) => !isReported('name', e.ringKey, e.ringKey);
  const offReports = onReportsChanged(() => {
    entries = entries.filter(visible);
    renderDialog();
  });
  let activeFilter: SharedDirectoryFilterId = 'all';
  let searchQuery = '';
  let lastError: string | null = null;
  let stopped = false;
  let reqGen = 0;
  let activeAbort: AbortController | null = null;
  let copyResetTimer: ReturnType<Window['setTimeout']> | null = null;

  function getFilteredEntries(): SharedDirectoryEntry[] {
    return filterSharedDirectoryEntries(entries, {
      filter: activeFilter,
      query: searchQuery,
    });
  }

  async function writeClipboardText(text: string): Promise<boolean> {
    if (typeof safeOpts.copyText === 'function') {
      try {
        await safeOpts.copyText(text);
        return true;
      } catch {
        return false;
      }
    }
    try {
      const clip = win?.navigator?.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        await clip.writeText(text);
        return true;
      }
    } catch {
      // Fall through to execCommand('copy') fallback below.
    }
    if (doc?.body && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      try {
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.setAttribute('aria-hidden', 'true');
        if (ta.style) {
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          ta.style.pointerEvents = 'none';
        }
        doc.body.appendChild(ta);
        ta.select?.();
        return Boolean(doc.execCommand('copy'));
      } catch {
        return false;
      } finally {
        ta.remove();
      }
    }
    return false;
  }

  function setCopyStatus(msg: string): void {
    if (!copyStatusEl) return;
    copyStatusEl.textContent = msg;
    if (copyResetTimer !== null && typeof win?.clearTimeout === 'function') {
      win.clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    if (msg && typeof win?.setTimeout === 'function') {
      copyResetTimer = win.setTimeout(() => {
        copyResetTimer = null;
        if (!stopped && copyStatusEl) copyStatusEl.textContent = '';
      }, 2500);
    }
  }

  const navigateFn =
    typeof safeOpts.navigate === 'function'
      ? safeOpts.navigate
      : (url: string) => navigateRingUrl(url, { app, win });

  function dispatchStatus(): void {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    try {
      doc.dispatchEvent(
        new CustomEvent(SHARED_DIRECTORY_STATUS_EVENT, {
          detail: {
            open,
            sharedWorld,
            loadState,
            count: entries.length,
          },
        }),
      );
    } catch {
      // Isolate synthetic DOM dispatch failures.
    }
  }

  let host: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let refreshBtn: HTMLButtonElement | null = null;
  let statusLine: HTMLParagraphElement | null = null;
  let controlsBox: HTMLDivElement | null = null;
  let searchInput: HTMLInputElement | null = null;
  let filterCountEl: HTMLSpanElement | null = null;
  let copyStatusEl: HTMLSpanElement | null = null;
  const filterBtns = new Map<SharedDirectoryFilterId, HTMLButtonElement>();
  let consentBox: HTMLDivElement | null = null;
  let errorBox: HTMLDivElement | null = null;
  let errorText: HTMLSpanElement | null = null;
  let listEl: HTMLUListElement | null = null;
  let customInput: HTMLInputElement | null = null;
  let formMsg: HTMLParagraphElement | null = null;

  function renderDialog(): void {
    if (!doc || !dialog) return;

    const filtered = getFilteredEntries();

    if (refreshBtn) {
      refreshBtn.disabled = loadState === 'loading' || loadState === 'consent';
    }
    if (consentBox) {
      consentBox.hidden = loadState !== 'consent';
    }
    if (controlsBox) {
      controlsBox.hidden = loadState === 'consent';
    }
    for (const [id, btn] of filterBtns) {
      btn.setAttribute('aria-pressed', activeFilter === id ? 'true' : 'false');
    }
    if (searchInput && searchInput.value !== searchQuery) {
      searchInput.value = searchQuery;
    }
    if (filterCountEl) {
      if (loadState !== 'loaded') {
        filterCountEl.textContent = '0 worlds';
      } else if (filtered.length === entries.length) {
        filterCountEl.textContent = `${entries.length} world${entries.length === 1 ? '' : 's'}`;
      } else {
        filterCountEl.textContent = `${filtered.length} of ${entries.length} worlds`;
      }
    }
    if (errorBox && errorText) {
      errorBox.hidden = loadState !== 'error';
      errorText.textContent = lastError ?? 'Could not load shared worlds.';
    }
    if (statusLine) {
      if (loadState === 'consent') {
        statusLine.textContent =
          'Private /r/ world: zero network requests are sent until you click "Browse Live Worlds".';
      } else if (loadState === 'loading') {
        statusLine.textContent = 'Loading active shared worlds…';
      } else if (loadState === 'error') {
        statusLine.textContent = 'Shared worlds directory is temporarily unavailable.';
      } else if (loadState === 'loaded' && entries.length === 0) {
        statusLine.textContent = 'No active shared worlds yet — start a new one below!';
      } else if (loadState === 'loaded') {
        statusLine.textContent = `Showing ${filtered.length} of ${entries.length} active shared world${entries.length === 1 ? '' : 's'} sorted by recent activity.`;
      } else {
        statusLine.textContent = 'Browse active /w/ shared worlds or start a new one.';
      }
    }

    if (listEl) {
      while (listEl.firstChild) listEl.firstChild.remove();
      const now = nowMs();
      if (loadState === 'loaded' && entries.length > 0 && filtered.length === 0) {
        const emptyLi = doc.createElement('li');
        emptyLi.className = 'aw-sd-empty-filter';
        const msg = doc.createElement('span');
        msg.textContent = 'No shared worlds match the current search or habitat filter.';
        const resetBtn = createButton(doc, 'Reset Filters', 'aw-sd-btn');
        resetBtn.dataset.action = 'reset-filters';
        resetBtn.addEventListener('click', () => {
          activeFilter = 'all';
          searchQuery = '';
          renderDialog();
          dispatchStatus();
        });
        emptyLi.append(msg, resetBtn);
        listEl.appendChild(emptyLi);
        return;
      }

      for (const item of filtered) {
        const joinUrl = buildJoinSharedWorldUrl(item.ringKey);
        if (!joinUrl) continue;

        const li = doc.createElement('li');
        li.className = 'aw-sd-card';
        li.dataset.ring = item.ringKey;

        const main = doc.createElement('div');
        main.className = 'aw-sd-card-main';

        const head = doc.createElement('div');
        head.className = 'aw-sd-card-head';
        const slugEl = doc.createElement('span');
        slugEl.className = 'aw-sd-slug';
        slugEl.textContent = `/w/${item.ringKey}`;
        head.appendChild(slugEl);

        const habBadge = doc.createElement('span');
        habBadge.className = 'aw-sd-habitat-badge';
        habBadge.dataset.habitat = item.habitatClass;
        habBadge.textContent = item.habitatClass;
        head.appendChild(habBadge);

        const genBadge = doc.createElement('span');
        genBadge.className = 'aw-sd-gen-badge';
        genBadge.dataset.generator = item.generatorId;
        genBadge.textContent = item.generatorLabel;
        head.appendChild(genBadge);

        if (item.hasAgentActivity) {
          const badge = doc.createElement('span');
          badge.className = 'aw-sd-agent-badge';
          badge.textContent = 'AI Explorers Active';
          head.appendChild(badge);
        }

        const meta = doc.createElement('span');
        meta.className = 'aw-sd-meta';
        meta.textContent = `${item.worldOpCount} notes · ${item.editOpCount} edits · ${item.regionCount} regions · ${formatRelativeActivity(item.lastActivityMs, now)}`;

        main.append(head, meta);

        const cardActions = doc.createElement('div');
        cardActions.className = 'aw-sd-card-actions';

        const copyMcpBtn = createButton(doc, 'Copy MCP Join CLI', 'aw-sd-btn aw-sd-copy-mcp');
        copyMcpBtn.dataset.action = 'copy-mcp-join';
        copyMcpBtn.dataset.ring = item.ringKey;
        copyMcpBtn.title = 'Copy tools/mcp-explorer CLI command to join this shared world';
        copyMcpBtn.addEventListener('click', () => {
          void controller.copyMcpJoinCommand(item.ringKey);
        });

        const link = doc.createElement('a');
        link.className = 'aw-sd-join aw-sd-primary';
        link.href = joinUrl;
        link.textContent = 'Join World';
        link.addEventListener('click', (ev) => {
          if (typeof safeOpts.navigate === 'function') {
            ev.preventDefault();
            navigateFn(joinUrl);
          }
        });

        cardActions.append(copyMcpBtn, link);
        li.append(main, cardActions);
        listEl.appendChild(li);
      }
    }
  }

  function showDialog(): void {
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeDialog(): void {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    } else {
      dialog.removeAttribute('open');
    }
  }

  if (doc?.body) {
    ensureStyles(doc);
    host = doc.createElement('div');
    host.className = 'aw-sd-host';
    host.dataset.panel = 'shared-directory';

    pillBtn = createButton(doc, 'Shared Worlds · Alt+Shift+7', 'aw-sd-pill');
    pillBtn.setAttribute('aria-haspopup', 'dialog');
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.addEventListener('click', () => controller.setOpen(!open));

    dialog = doc.createElement('dialog');
    dialog.className = 'aw-sd-dialog';
    dialog.setAttribute('aria-label', 'Shared Worlds Active Directory');

    const header = doc.createElement('div');
    header.className = 'aw-sd-header';
    const title = doc.createElement('h2');
    title.className = 'aw-sd-title';
    title.textContent = 'Shared Worlds Directory';

    const actions = doc.createElement('div');
    actions.className = 'aw-sd-actions';
    refreshBtn = createButton(doc, 'Refresh', 'aw-sd-btn');
    refreshBtn.addEventListener('click', () => {
      void controller.refresh();
    });
    const closeBtn = createButton(doc, 'Close', 'aw-sd-btn');
    closeBtn.setAttribute('aria-label', 'Close Shared Worlds Directory');
    closeBtn.addEventListener('click', () => {
      controller.setOpen(false);
      if (!isCleanViewActive(doc)) pillBtn?.focus?.();
    });
    actions.append(refreshBtn, closeBtn);
    header.append(title, actions);

    statusLine = doc.createElement('p');
    statusLine.className = 'aw-sd-status';
    statusLine.setAttribute('aria-live', 'polite');

    controlsBox = doc.createElement('div');
    controlsBox.className = 'aw-sd-controls';
    controlsBox.dataset.section = 'directory-filters';
    controlsBox.hidden = loadState === 'consent';

    const searchRow = doc.createElement('div');
    searchRow.className = 'aw-sd-search-row';
    searchInput = doc.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'aw-sd-search-input';
    searchInput.setAttribute('role', 'searchbox');
    searchInput.setAttribute('aria-label', 'Filter shared worlds by name, habitat, or generator');
    searchInput.placeholder = 'Filter worlds, habitats, or generators…';
    searchInput.autocomplete = 'off';
    searchInput.addEventListener('input', () => {
      controller.setSearchQuery(searchInput?.value ?? '');
    });
    searchRow.appendChild(searchInput);

    const filterRow = doc.createElement('div');
    filterRow.className = 'aw-sd-filters';
    filterRow.setAttribute('role', 'group');
    filterRow.setAttribute('aria-label', 'Filter shared worlds');
    for (const f of SHARED_DIRECTORY_FILTERS) {
      const btn = createButton(doc, f.label, 'aw-sd-filter-chip');
      btn.dataset.sdFilter = f.id;
      btn.setAttribute('aria-pressed', f.id === activeFilter ? 'true' : 'false');
      btn.addEventListener('click', () => {
        controller.setFilter(f.id);
      });
      filterBtns.set(f.id, btn);
      filterRow.appendChild(btn);
    }

    const controlsMeta = doc.createElement('div');
    controlsMeta.className = 'aw-sd-controls-meta';
    filterCountEl = doc.createElement('span');
    filterCountEl.className = 'aw-sd-filter-count';
    filterCountEl.dataset.sdResultCount = '';
    filterCountEl.setAttribute('role', 'status');
    filterCountEl.setAttribute('aria-live', 'polite');
    copyStatusEl = doc.createElement('span');
    copyStatusEl.className = 'aw-sd-copy-status';
    copyStatusEl.dataset.sdCopyStatus = '';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');
    controlsMeta.append(filterCountEl, copyStatusEl);

    controlsBox.append(searchRow, filterRow, controlsMeta);

    consentBox = doc.createElement('div');
    consentBox.className = 'aw-sd-consent';
    const consentText = doc.createElement('span');
    consentText.textContent =
      'You are exploring a private /r/ ring. Load the public /w/ directory only when you choose to browse live worlds.';
    const browseBtn = createButton(doc, 'Browse Live Worlds', 'aw-sd-btn aw-sd-primary');
    browseBtn.addEventListener('click', () => {
      void controller.refresh();
    });
    consentBox.append(consentText, browseBtn);

    errorBox = doc.createElement('div');
    errorBox.className = 'aw-sd-error';
    errorBox.hidden = true;
    errorText = doc.createElement('span');
    const retryBtn = createButton(doc, 'Retry', 'aw-sd-btn');
    retryBtn.addEventListener('click', () => {
      void controller.refresh();
    });
    errorBox.append(errorText, retryBtn);

    listEl = doc.createElement('ul');
    listEl.className = 'aw-sd-list';

    const form = doc.createElement('form');
    form.className = 'aw-sd-form';
    const inputId = 'aw-sd-new-ring';
    const label = doc.createElement('label');
    label.className = 'aw-sd-form-label';
    label.htmlFor = inputId;
    label.textContent = 'Start a New Shared World (/w/<ring-name>)';

    const formRow = doc.createElement('div');
    formRow.className = 'aw-sd-form-row';
    customInput = doc.createElement('input');
    customInput.id = inputId;
    customInput.type = 'text';
    customInput.className = 'aw-sd-input';
    customInput.placeholder = 'e.g. aurora-ridge';
    customInput.autocomplete = 'off';

    const submitBtn = doc.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'aw-sd-btn aw-sd-primary';
    submitBtn.textContent = 'Open Shared World';
    formRow.append(customInput, submitBtn);

    formMsg = doc.createElement('p');
    formMsg.className = 'aw-sd-form-msg';
    formMsg.setAttribute('aria-live', 'polite');

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const targetUrl = buildJoinSharedWorldUrl(customInput?.value ?? '');
      if (!targetUrl) {
        if (formMsg) formMsg.textContent = 'Enter letters, digits, or dashes (1–64 chars).';
        return;
      }
      if (formMsg) formMsg.textContent = '';
      navigateFn(targetUrl);
    });
    form.append(label, formRow, formMsg);

    // Backdrop click closes cleanly (ignoring clicks on dialog interior padding).
    dialog.addEventListener('click', (ev) => {
      if (ev.target !== dialog) return;
      const rect = dialog?.getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0) {
        const inside =
          ev.clientX >= rect.left &&
          ev.clientX <= rect.right &&
          ev.clientY >= rect.top &&
          ev.clientY <= rect.bottom;
        if (inside) return;
      }
      controller.setOpen(false);
      if (!isCleanViewActive(doc)) pillBtn?.focus?.();
    });
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      controller.setOpen(false);
      if (!isCleanViewActive(doc)) pillBtn?.focus?.();
    });
    dialog.addEventListener('close', () => {
      if (!stopped && open) {
        controller.setOpen(false);
        if (!isCleanViewActive(doc)) pillBtn?.focus?.();
      }
    });

    dialog.append(header, statusLine, controlsBox, consentBox, errorBox, listEl, form);
    host.append(pillBtn, dialog);
    doc.body.appendChild(host);
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (open && shouldHandleSharedDirectoryEscape(e, doc, dialog)) {
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(false);
      if (!isCleanViewActive(doc)) pillBtn?.focus?.();
      return;
    }
    if (shouldToggleSharedDirectoryKey(e, doc)) {
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(!open);
      return;
    }
    // Keep typing inside the new-world input cleanly isolated from game shortcuts.
    if (open && isEditableSharedDirectoryTarget(e, doc)) {
      e.stopPropagation();
    }
  };
  safeCall(() => win?.addEventListener('keydown', onKeyDown, true));

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.(() => {
      if (stopped) return;
      sharedWorld = isSharedWorldPath(
        typeof win?.location?.pathname === 'string' ? win.location.pathname : initialPathname,
      );
      if (!sharedWorld && loadState === 'idle') {
        loadState = 'consent';
      }
      renderDialog();
    });
  } catch {
    unsubRing = undefined;
  }

  const controller: SharedDirectoryController = {
    get open(): boolean {
      return open;
    },
    get isSharedWorld(): boolean {
      return sharedWorld;
    },
    get loadState(): SharedDirectoryLoadState {
      return loadState;
    },
    get entries(): readonly SharedDirectoryEntry[] {
      return entries;
    },
    get filteredEntries(): readonly SharedDirectoryEntry[] {
      return getFilteredEntries();
    },
    get filter(): SharedDirectoryFilterId {
      return activeFilter;
    },
    get searchQuery(): string {
      return searchQuery;
    },
    get lastError(): string | null {
      return lastError;
    },

    setFilter(next: SharedDirectoryFilterId): void {
      if (stopped) return;
      activeFilter = isValidDirectoryFilter(next) ? next : 'all';
      renderDialog();
      dispatchStatus();
    },

    setSearchQuery(next: string): void {
      if (stopped) return;
      searchQuery = typeof next === 'string' ? next : '';
      renderDialog();
      dispatchStatus();
    },

    async copyMcpJoinCommand(ringKey: string): Promise<boolean> {
      if (stopped) return false;
      const origin = typeof win?.location?.origin === 'string' ? win.location.origin : undefined;
      const cmd = buildMcpJoinCliCommand(ringKey, origin);
      if (!cmd) return false;
      const copied = await writeClipboardText(cmd);
      if (stopped) return false;
      setCopyStatus(
        copied ? `Copied MCP join CLI for /w/${ringKey}` : 'Copy unavailable in this browser',
      );
      return copied;
    },

    setOpen(next: boolean): void {
      if (stopped) return;
      const want = Boolean(next);
      if (want === open) return;
      if (want && doc && hasBlockingModalDialog(doc)) return;
      open = want;
      pillBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        app.exitPointerLock?.();
        showDialog();
        renderDialog();
        // Auto-fetch ONLY on /w/ shared worlds; private /r/ requires explicit button click.
        if (sharedWorld && loadState === 'idle') {
          void controller.refresh();
        }
      } else {
        closeDialog();
      }
      dispatchStatus();
    },

    async refresh(): Promise<void> {
      if (stopped) return;
      activeAbort?.abort();
      activeAbort = typeof AbortController === 'function' ? new AbortController() : null;
      const gen = ++reqGen;
      loadState = 'loading';
      lastError = null;
      renderDialog();
      dispatchStatus();

      const res = await fetchSharedDirectory({
        endpoint,
        limit,
        fetchFn: safeOpts.fetchFn,
        signal: activeAbort?.signal,
      });
      if (stopped || gen !== reqGen) return;

      if (res.ok) {
        entries = res.entries.filter(visible);
        loadState = 'loaded';
        lastError = null;
      } else {
        loadState = 'error';
        lastError = res.error;
      }
      renderDialog();
      dispatchStatus();
    },

    stop(): void {
      if (stopped) return;
      stopped = true;
      offReports();
      const wasOpen = open;
      open = false;
      pillBtn?.setAttribute('aria-expanded', 'false');
      reqGen++;
      activeAbort?.abort();
      activeAbort = null;
      if (copyResetTimer !== null && typeof win?.clearTimeout === 'function') {
        win.clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      safeCall(() => win?.removeEventListener('keydown', onKeyDown, true));
      safeCall(unsubRing);
      unsubRing = undefined;
      safeCall(() => closeDialog());
      if (wasOpen) dispatchStatus();
      safeCall(() => host?.remove());
      host = null;
      pillBtn = null;
      dialog = null;
      refreshBtn = null;
      statusLine = null;
      controlsBox = null;
      searchInput = null;
      filterCountEl = null;
      copyStatusEl = null;
      filterBtns.clear();
      consentBox = null;
      errorBox = null;
      errorText = null;
      listEl = null;
      customInput = null;
      formMsg = null;
      if (doc) releaseStyles(doc);
    },
  };

  renderDialog();
  dispatchStatus();
  return controller;
}
