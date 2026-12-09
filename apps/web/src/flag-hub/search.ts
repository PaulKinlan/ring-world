// Live search & filter enhancer for the Flag Hub modal (`apps/web/src/flag-hub/search.ts`, #3598).
// Pure zero-`innerHTML`, WCAG 2.2 AA, `#5106`-clean DOM enhancement injected cleanly into
// `dialog.aw-flaghub-dialog` without touching `packages/ui/`.
import type { FlagHubEntry } from '@arcward/ui';

export const FLAG_HUB_SEARCH_STYLE_ID = 'aw-flag-hub-search-style';

const styleRefCounts = new WeakMap<Document, number>();

export const FLAG_HUB_SEARCH_CSS = `
dialog.aw-flaghub-dialog .aw-flaghub-search {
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
  flex: 1 1 14rem;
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
dialog.aw-flaghub-dialog button.aw-flaghub-search-clear[hidden],
dialog.aw-flaghub-dialog .aw-flaghub-search-empty[hidden],
dialog.aw-flaghub-dialog .aw-flaghub-chip[data-search-hidden="true"],
dialog.aw-flaghub-dialog .aw-flaghub-group[data-search-hidden="true"] {
  display: none;
}
dialog.aw-flaghub-dialog .aw-flaghub-search-empty {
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
}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-flaghub-dialog .aw-flaghub-search-input,
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear {
    transition: none;
  }
}
@media (forced-colors: active) {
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
  dialog.aw-flaghub-dialog .aw-flaghub-search-count {
    color: CanvasText;
  }
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  dialog.aw-flaghub-dialog .aw-flaghub-search-input:focus-visible,
  dialog.aw-flaghub-dialog button.aw-flaghub-search-clear:focus-visible {
    outline: 2px solid Highlight;
    border-color: Highlight;
  }
}
`;

/** Pure case-insensitive substring filter matching flag id, label, milestone category, and description. */
export function filterFlagHubEntries(
  entries: readonly FlagHubEntry[],
  rawQuery: string,
): FlagHubEntry[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [...entries];
  return entries.filter((entry) => {
    const haystack =
      `${entry.id} ${entry.label} ${entry.milestone} ${entry.description}`.toLowerCase();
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

export interface FlagHubSearchEnhancer {
  readonly query: string;
  setQuery(q: string): void;
  sync(): void;
  stop(): void;
}

/**
 * Enhances an already-mounted `dialog.aw-flaghub-dialog` with an accessible live `role="searchbox"`
 * filter bar, match counter, Clear button, and empty-state banner. Safe no-op on stub documents.
 */
export function attachFlagHubSearchEnhancer(
  doc: Document | undefined,
  getEntries: () => readonly FlagHubEntry[],
): FlagHubSearchEnhancer {
  let stopped = false;
  let query = '';
  let releaseStyle: (() => void) | null = null;
  let barEl: HTMLElement | null = null;
  let inputEl: HTMLInputElement | null = null;
  let countEl: HTMLElement | null = null;
  let clearBtn: HTMLButtonElement | null = null;
  let emptyEl: HTMLElement | null = null;
  let emptyTextEl: HTMLElement | null = null;
  let emptyClearBtn: HTMLButtonElement | null = null;
  let attachedDialog: Element | null = null;

  const applyFilterToDom = (): void => {
    if (!attachedDialog || typeof attachedDialog.querySelectorAll !== 'function') return;
    const entries = getEntries();
    const matched = filterFlagHubEntries(entries, query);
    const matchedIds = new Set(matched.map((e) => e.id));
    const trimmed = query.trim();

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
    if (countEl) {
      countEl.textContent = trimmed ? `${shownCount} / ${totalCount} flags` : `${totalCount} flags`;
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
    query = typeof next === 'string' ? next : '';
    if (inputEl && inputEl.value !== query) {
      inputEl.value = query;
    }
    applyFilterToDom();
  };

  const onInput = () => {
    if (!stopped && inputEl) {
      query = inputEl.value;
      applyFilterToDom();
    }
  };

  const onClearClick = () => {
    setQuery('');
    inputEl?.focus?.();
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
      count.setAttribute('aria-live', 'polite');

      const clear = doc.createElement('button');
      clear.type = 'button';
      clear.className = 'aw-flaghub-search-clear';
      clear.dataset.action = 'clear-search';
      clear.textContent = 'Clear';
      clear.hidden = query.trim().length === 0;
      clear.addEventListener('click', onClearClick);

      bar.appendChild(input);
      bar.appendChild(count);
      bar.appendChild(clear);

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
    sync,
    stop() {
      if (stopped) return;
      stopped = true;
      query = '';
      detachDom();
    },
  };
}
