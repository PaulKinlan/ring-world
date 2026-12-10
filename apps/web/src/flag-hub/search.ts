// Live search & filter enhancer for the Flag Hub modal (`apps/web/src/flag-hub/search.ts`, #3598).
// Pure zero-`innerHTML`, WCAG 2.2 AA, `#5106`-clean DOM enhancement injected cleanly into
// `dialog.aw-flaghub-dialog` without touching `packages/ui/`.
import type { FlagHubEntry } from '@arcward/ui';

export const FLAG_HUB_SEARCH_STYLE_ID = 'aw-flag-hub-search-style';
export const MAX_FLAG_HUB_QUERY_CHARS = 128;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

const styleRefCounts = new WeakMap<Document, number>();

export const FLAG_HUB_SEARCH_CSS = `
dialog.aw-flaghub-dialog .aw-flaghub-search {
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  margin: 0.55rem 0 0.7rem;
  padding: 0.5rem 0.65rem;
  border-radius: 0.55em;
  border: 1px solid #3d5678;
  background: #0b101b;
}
dialog.aw-flaghub-dialog .aw-flaghub-search-input {
  box-sizing: border-box;
  flex: 1 1 14rem;
  min-width: 0;
  min-height: 34px;
  padding: 0.35rem 0.65rem;
  border-radius: 0.45em;
  border: 1px solid #486285;
  background: #101726;
  color: #f4f7fc;
  font: inherit;
}
dialog.aw-flaghub-dialog .aw-flaghub-search-input::placeholder {
  color: #9db4d2;
}
dialog.aw-flaghub-dialog .aw-flaghub-search-input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
  border-color: #9be6ff;
}
dialog.aw-flaghub-dialog .aw-flaghub-search-count {
  font-size: 0.78em;
  font-weight: 600;
  color: #bae6fd;
  font-variant-numeric: tabular-nums;
}
dialog.aw-flaghub-dialog button.aw-flaghub-search-clear {
  appearance: none;
  min-height: 32px;
  padding: 0.3rem 0.68rem;
  border-radius: 0.45em;
  border: 1px solid #7292c0;
  background: #1a2438;
  color: #f4f7fc;
  font: inherit;
  font-size: 0.8em;
  font-weight: 600;
  cursor: pointer;
}
dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:hover,
dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:focus-visible {
  background: #24344f;
  border-color: #9be6ff;
  outline: 2px solid #9be6ff;
  outline-offset: 1px;
}
dialog.aw-flaghub-dialog button.aw-flaghub-copy-url {
  appearance: none;
  min-height: 32px;
  padding: 0.3rem 0.72rem;
  border-radius: 0.45em;
  border: 1px solid #7dd3fc;
  background: #075985;
  color: #f8fafc;
  font: inherit;
  font-size: 0.8em;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:hover,
dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:focus-visible {
  background: #0369a1;
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
dialog.aw-flaghub-dialog .aw-flaghub-copy-status {
  flex: 1 0 100%;
  min-width: 0;
  font-size: 0.78em;
  color: #bae6fd;
  min-height: 1.15em;
  overflow-wrap: anywhere;
}
dialog.aw-flaghub-dialog .aw-flaghub-copy-status:empty {
  display: none;
}
dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:disabled,
dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
html.aw-clean dialog.aw-flaghub-dialog,
body.aw-clean dialog.aw-flaghub-dialog,
.aw-clean dialog.aw-flaghub-dialog,
.aw-ui.aw-clean dialog.aw-flaghub-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-flaghub-dialog {
  display: none;
}
dialog.aw-flaghub-dialog button.aw-flaghub-search-clear[hidden],
dialog.aw-flaghub-dialog .aw-flaghub-search-empty[hidden],
dialog.aw-flaghub-dialog .aw-flaghub-chip[data-search-hidden="true"],
dialog.aw-flaghub-dialog .aw-flaghub-group[data-search-hidden="true"] {
  display: none;
}
dialog.aw-flaghub-dialog .aw-flaghub-search-empty {
  box-sizing: border-box;
  min-width: 0;
  margin: 0.5rem 0;
  padding: 0.7rem 0.85rem;
  border-radius: 0.55em;
  border: 1px dashed #486285;
  background: #101726;
  color: #d1def0;
  font-size: 0.86em;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  overflow-wrap: anywhere;
}
dialog.aw-flaghub-dialog .aw-flaghub-search-empty > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
@media (max-width: 600px) {
  dialog.aw-flaghub-dialog {
    box-sizing: border-box;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    max-height: max(220px, calc(100dvh - 32px));
    padding: 12px;
    overscroll-behavior: contain;
    overflow-wrap: anywhere;
  }
  dialog.aw-flaghub-dialog .aw-flaghub-search {
    padding: 8px;
    gap: 8px;
  }
  dialog.aw-flaghub-dialog .aw-flaghub-search-input {
    flex: 1 1 100%;
    width: 100%;
    min-height: 36px;
  }
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear,
  dialog.aw-flaghub-dialog button.aw-flaghub-copy-url {
    min-height: 36px;
  }
}
:where(body:has(.aw-live-presence:not([hidden]))) dialog.aw-flaghub-dialog,
:where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-flaghub-dialog {
  max-height: max(220px, calc(100dvh - 220px));
}
:where(body:has(.aw-p-tool-dock:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-flaghub-dialog,
:where(body:has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-flaghub-dialog {
  max-height: max(220px, calc(100dvh - 300px));
}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-flaghub-dialog .aw-flaghub-search-input,
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear,
  dialog.aw-flaghub-dialog button.aw-flaghub-copy-url {
    transition: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-flaghub-dialog .aw-flaghub-search,
  dialog.aw-flaghub-dialog .aw-flaghub-search-empty,
  dialog.aw-flaghub-dialog .aw-flaghub-search-input,
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear,
  dialog.aw-flaghub-dialog button.aw-flaghub-copy-url {
    forced-color-adjust: auto;
  }
  dialog.aw-flaghub-dialog .aw-flaghub-search,
  dialog.aw-flaghub-dialog .aw-flaghub-search-empty {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  dialog.aw-flaghub-dialog .aw-flaghub-search-input {
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  dialog.aw-flaghub-dialog .aw-flaghub-search-input::placeholder {
    color: GrayText;
  }
  dialog.aw-flaghub-dialog .aw-flaghub-search-count,
  dialog.aw-flaghub-dialog .aw-flaghub-copy-status {
    color: CanvasText;
  }
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear,
  dialog.aw-flaghub-dialog button.aw-flaghub-copy-url {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:hover:not(:disabled),
  dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:hover:not(:disabled) {
    background: ButtonFace;
    color: ButtonText;
    border-color: Highlight;
  }
  dialog.aw-flaghub-dialog .aw-flaghub-search-input:focus-visible,
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:focus-visible,
  dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:focus-visible {
    outline: 2px solid Highlight;
    border-color: Highlight;
  }
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:disabled,
  dialog.aw-flaghub-dialog button.aw-flaghub-copy-url:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
}
`;

/** Pure case-insensitive substring filter matching flag id, label, milestone category, and description. */
export function filterFlagHubEntries(
  entries: readonly FlagHubEntry[],
  rawQuery: string,
): FlagHubEntry[] {
  if (!Array.isArray(entries)) return [];
  const safeEntries: FlagHubEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      safeEntries.push(entry);
    }
  }
  const q =
    typeof rawQuery === 'string'
      ? stripControlChars(rawQuery).slice(0, MAX_FLAG_HUB_QUERY_CHARS).trim().toLowerCase()
      : '';
  if (!q) return safeEntries;
  return safeEntries.filter((entry) => {
    const id = typeof entry.id === 'string' ? entry.id : '';
    const label = typeof entry.label === 'string' ? entry.label : '';
    const milestone = typeof entry.milestone === 'string' ? entry.milestone : '';
    const description = typeof entry.description === 'string' ? entry.description : '';
    const haystack = `${id} ${label} ${milestone} ${description}`.toLowerCase();
    return haystack.includes(q);
  });
}

function acquireStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing =
      typeof doc.getElementById === 'function'
        ? doc.getElementById(FLAG_HUB_SEARCH_STYLE_ID)
        : null;
    if (!existing) {
      const style = doc.createElement('style');
      style.id = FLAG_HUB_SEARCH_STYLE_ID;
      style.textContent = FLAG_HUB_SEARCH_CSS;
      doc.head.appendChild(style);
    }
  } catch {
    // Ignore style injection failures on minimal stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        const el =
          typeof doc.getElementById === 'function'
            ? doc.getElementById(FLAG_HUB_SEARCH_STYLE_ID)
            : null;
        el?.remove?.();
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Ignore cleanup failures.
    }
  };
}

export interface FlagHubSearchEnhancerOptions {
  readonly getActiveCount?: () => number;
  readonly getShareUrl?: () => string;
  readonly copyText?: (text: string) => boolean | Promise<boolean>;
  readonly win?: Window;
}

export interface FlagHubSearchEnhancer {
  readonly query: string;
  setQuery(q: string): void;
  copyFlagsUrl(): Promise<boolean>;
  sync(): void;
  stop(): void;
}

async function defaultCopyText(
  text: string,
  win: Window | undefined,
  doc: Document | undefined,
): Promise<boolean> {
  try {
    const clipboard = win?.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback.
  }
  if (!doc || typeof doc.createElement !== 'function') return false;
  try {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    (doc.body ?? doc.documentElement)?.appendChild(ta);
    ta.select();
    const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

/**
 * Enhances an already-mounted `dialog.aw-flaghub-dialog` with an accessible live `role="searchbox"`
 * filter bar, active-count summary, Copy Flags URL button, Clear button, and empty-state banner.
 * Safe no-op on stub documents.
 */
export function attachFlagHubSearchEnhancer(
  doc: Document | undefined,
  getEntries: () => readonly FlagHubEntry[],
  opts: FlagHubSearchEnhancerOptions = {},
): FlagHubSearchEnhancer {
  const safeOpts: FlagHubSearchEnhancerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let stopped = false;
  let query = '';
  let releaseStyle: (() => void) | null = null;
  let barEl: HTMLElement | null = null;
  let inputEl: HTMLInputElement | null = null;
  let countEl: HTMLElement | null = null;
  let clearBtn: HTMLButtonElement | null = null;
  let copyBtn: HTMLButtonElement | null = null;
  let copyStatusEl: HTMLElement | null = null;
  let emptyEl: HTMLElement | null = null;
  let emptyTextEl: HTMLElement | null = null;
  let emptyClearBtn: HTMLButtonElement | null = null;
  let attachedDialog: Element | null = null;

  const readActiveCount = (): number => {
    if (typeof safeOpts.getActiveCount !== 'function') return 0;
    try {
      const raw = safeOpts.getActiveCount();
      return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
    } catch {
      return 0;
    }
  };

  const applyFilterToDom = (): void => {
    if (!attachedDialog || typeof attachedDialog.querySelectorAll !== 'function') return;
    let entries: readonly FlagHubEntry[] = [];
    if (typeof getEntries === 'function') {
      try {
        const rawEntries = getEntries();
        if (Array.isArray(rawEntries)) entries = rawEntries;
      } catch {
        entries = [];
      }
    }
    const matched = filterFlagHubEntries(entries, query);
    const matchedIds = new Set(matched.map((e) => e.id));
    const trimmed = stripControlChars(query).slice(0, MAX_FLAG_HUB_QUERY_CHARS).trim();

    const chips = Array.from(
      attachedDialog.querySelectorAll<HTMLElement>('.aw-flaghub-chip[data-flaghub-flag]'),
    );
    let visibleChipCount = 0;
    for (const chip of chips) {
      const id = chip.dataset.flaghubFlag ?? '';
      const textMatch =
        !trimmed ||
        matchedIds.has(id) ||
        (chip.textContent ?? '').toLowerCase().includes(trimmed.toLowerCase());
      if (textMatch) {
        chip.removeAttribute('data-search-hidden');
        visibleChipCount += 1;
      } else {
        chip.setAttribute('data-search-hidden', 'true');
      }
    }

    const groups = Array.from(attachedDialog.querySelectorAll<HTMLElement>('.aw-flaghub-group'));
    for (const grp of groups) {
      const hasVisible =
        grp.querySelector('.aw-flaghub-chip:not([data-search-hidden="true"])') !== null;
      if (hasVisible) {
        grp.removeAttribute('data-search-hidden');
      } else {
        grp.setAttribute('data-search-hidden', 'true');
      }
    }

    const totalCount = chips.length > 0 ? chips.length : entries.length;
    const shownCount = chips.length > 0 ? visibleChipCount : matched.length;
    const activeCount = readActiveCount();
    if (countEl) {
      const activePrefix = `${activeCount} active · `;
      countEl.textContent = trimmed
        ? `${activePrefix}${shownCount} / ${totalCount} flags`
        : `${activePrefix}${totalCount} flags`;
    }
    if (clearBtn) {
      clearBtn.hidden = trimmed.length === 0;
    }
    if (emptyEl && emptyTextEl) {
      const showEmpty = trimmed.length > 0 && shownCount === 0;
      emptyEl.hidden = !showEmpty;
      emptyTextEl.textContent = showEmpty ? `No flags match "${trimmed}".` : '';
    }
  };

  const setQuery = (next: string): void => {
    if (stopped) return;
    query = typeof next === 'string' ? next.slice(0, MAX_FLAG_HUB_QUERY_CHARS) : '';
    if (inputEl && inputEl.value !== query) {
      inputEl.value = query;
    }
    applyFilterToDom();
  };

  const onInput = () => {
    if (!stopped && inputEl) {
      query = inputEl.value.slice(0, MAX_FLAG_HUB_QUERY_CHARS);
      applyFilterToDom();
    }
  };

  const onClearClick = () => {
    setQuery('');
    inputEl?.focus?.();
  };

  const copyFlagsUrl = async (): Promise<boolean> => {
    if (stopped) return false;
    let url = '';
    if (typeof safeOpts.getShareUrl === 'function') {
      try {
        const rawUrl = safeOpts.getShareUrl();
        url = typeof rawUrl === 'string' ? rawUrl : '';
      } catch {
        url = '';
      }
    }
    if (!url) return false;
    let ok = false;
    try {
      ok =
        typeof safeOpts.copyText === 'function'
          ? Boolean(await Promise.resolve(safeOpts.copyText(url)))
          : await defaultCopyText(url, safeOpts.win, doc);
    } catch {
      ok = false;
    }
    if (!stopped && copyStatusEl) {
      const activeCount = readActiveCount();
      copyStatusEl.textContent = ok
        ? `Copied flags URL (${activeCount} active).`
        : 'Clipboard unavailable — copy URL from address bar.';
    }
    return ok;
  };

  const onCopyClick = () => {
    void copyFlagsUrl();
  };

  const onInputKeyDown = (ev: KeyboardEvent) => {
    const isEsc = ev.code === 'Escape' || ev.key === 'Escape';
    if (isEsc) {
      if (
        ev.defaultPrevented ||
        ev.repeat ||
        ev.isComposing ||
        ev.keyCode === 229 ||
        ev.altKey ||
        ev.ctrlKey ||
        ev.metaKey ||
        ev.shiftKey
      ) {
        return;
      }
      if (query.trim().length > 0) {
        ev.preventDefault();
        ev.stopPropagation();
        setQuery('');
      }
      return;
    }
    ev.stopPropagation();
  };

  const detachDom = (): void => {
    try {
      inputEl?.removeEventListener('input', onInput);
      inputEl?.removeEventListener('keydown', onInputKeyDown);
      clearBtn?.removeEventListener('click', onClearClick);
      copyBtn?.removeEventListener('click', onCopyClick);
      emptyClearBtn?.removeEventListener('click', onClearClick);
      barEl?.remove();
      emptyEl?.remove();
      if (attachedDialog && typeof attachedDialog.querySelectorAll === 'function') {
        for (const el of attachedDialog.querySelectorAll('[data-search-hidden]')) {
          el.removeAttribute('data-search-hidden');
        }
      }
    } catch {
      // Isolate DOM cleanup errors on stub documents.
    }
    barEl = null;
    inputEl = null;
    countEl = null;
    clearBtn = null;
    copyBtn = null;
    copyStatusEl = null;
    emptyEl = null;
    emptyTextEl = null;
    emptyClearBtn = null;
    attachedDialog = null;
    releaseStyle?.();
    releaseStyle = null;
  };

  const sync = (): void => {
    if (stopped || !doc || typeof doc.querySelector !== 'function') return;
    let dlg: Element | null = null;
    try {
      dlg = doc.querySelector('dialog.aw-flaghub-dialog');
    } catch {
      return;
    }
    if (!dlg) return;

    if (attachedDialog !== dlg || !barEl?.isConnected) {
      detachDom();
      if (typeof doc.createElement !== 'function') return;
      releaseStyle = acquireStyle(doc);
      attachedDialog = dlg;

      const bar = doc.createElement('div');
      bar.className = 'aw-flaghub-search';
      bar.setAttribute('role', 'search');
      bar.dataset.flaghubSearch = 'true';

      const input = doc.createElement('input');
      input.type = 'search';
      input.className = 'aw-flaghub-search-input';
      input.setAttribute('role', 'searchbox');
      input.setAttribute('aria-label', 'Filter flags by name, category, or description');
      input.placeholder = 'Search flags by name, category, or description…';
      input.value = query;
      input.addEventListener('input', onInput);
      input.addEventListener('keydown', onInputKeyDown);

      const count = doc.createElement('span');
      count.className = 'aw-flaghub-search-count';
      count.setAttribute('role', 'status');
      count.setAttribute('aria-live', 'polite');
      count.setAttribute('data-flaghub-active-summary', 'true');

      const clear = doc.createElement('button');
      clear.type = 'button';
      clear.className = 'aw-flaghub-search-clear';
      clear.dataset.action = 'clear-search';
      clear.textContent = 'Clear';
      clear.hidden = query.trim().length === 0;
      clear.addEventListener('click', onClearClick);

      const copy = doc.createElement('button');
      copy.type = 'button';
      copy.className = 'aw-flaghub-copy-url';
      copy.dataset.action = 'copy-flags-url';
      copy.textContent = 'Copy Flags URL';
      copy.addEventListener('click', onCopyClick);

      const copyStatus = doc.createElement('span');
      copyStatus.className = 'aw-flaghub-copy-status';
      copyStatus.setAttribute('role', 'status');
      copyStatus.setAttribute('aria-live', 'polite');
      copyStatus.setAttribute('data-flaghub-copy-status', 'true');

      bar.appendChild(input);
      bar.appendChild(count);
      bar.appendChild(clear);
      bar.appendChild(copy);
      bar.appendChild(copyStatus);

      const empty = doc.createElement('div');
      empty.className = 'aw-flaghub-search-empty';
      empty.setAttribute('role', 'status');
      empty.setAttribute('aria-live', 'polite');
      empty.dataset.flaghubSearchEmpty = 'true';
      empty.hidden = true;

      const emptyText = doc.createElement('span');
      const emptyClear = doc.createElement('button');
      emptyClear.type = 'button';
      emptyClear.className = 'aw-flaghub-search-clear';
      emptyClear.dataset.action = 'clear-search-empty';
      emptyClear.textContent = 'Clear filter';
      emptyClear.addEventListener('click', onClearClick);
      empty.appendChild(emptyText);
      empty.appendChild(emptyClear);

      const groupsAnchor = dlg.querySelector('.aw-flaghub-milestones, .aw-flaghub-group');
      if (groupsAnchor?.parentNode) {
        groupsAnchor.parentNode.insertBefore(bar, groupsAnchor);
        groupsAnchor.parentNode.insertBefore(empty, groupsAnchor);
      } else {
        dlg.appendChild(bar);
        dlg.appendChild(empty);
      }

      barEl = bar;
      inputEl = input;
      countEl = count;
      clearBtn = clear;
      copyBtn = copy;
      copyStatusEl = copyStatus;
      emptyEl = empty;
      emptyTextEl = emptyText;
      emptyClearBtn = emptyClear;
    }

    applyFilterToDom();
  };

  return {
    get query() {
      return query;
    },
    setQuery,
    copyFlagsUrl,
    sync,
    stop() {
      if (stopped) return;
      stopped = true;
      query = '';
      detachDom();
    },
  };
}
