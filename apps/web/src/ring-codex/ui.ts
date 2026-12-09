// Safe-DOM 4-tab Ringworld Field Codex drawer & search UI (createElement/textContent only, #5106 compliant).
import { CODEX_TABS, type CodexEntry, type CodexTabId, RING_CODEX_TOGGLE_KEY } from './codex.ts';

const STYLE_CSS = `
.aw-codex-root {
  position: fixed;
  right: 1rem;
  bottom: 1rem;
  z-index: 9;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
  pointer-events: none;
  display: grid;
  justify-items: end;
  gap: 0.45rem;
}
html.aw-clean .aw-codex-root,
.aw-clean .aw-codex-root,
body:has(.aw-ui.aw-clean) .aw-codex-root {
  display: none;
}
.aw-codex-chip,
.aw-codex-drawer {
  pointer-events: auto;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.92);
  border-radius: 10px;
}
.aw-codex-chip {
  padding: 0.4rem 0.7rem;
}
.aw-codex-drawer {
  width: min(31rem, calc(100vw - 2rem));
  max-height: min(72vh, 34rem);
  overflow: auto;
  padding: 0.8rem 0.95rem;
  display: grid;
  gap: 0.55rem;
}
.aw-codex-chip[hidden],
.aw-codex-drawer[hidden] {
  display: none;
}
.aw-codex-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.aw-codex-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
}
.aw-codex-status {
  font-size: 0.78rem;
  color: #c9d4e0;
  font-variant-numeric: tabular-nums;
}
.aw-codex-search {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 0.35rem 0.55rem;
}
.aw-codex-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.aw-codex-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 0.25rem 0.5rem;
  cursor: pointer;
  text-decoration: none;
}
.aw-codex-btn[aria-pressed='true'] {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-codex-btn:focus-visible,
.aw-codex-search:focus-visible {
  outline: 2px solid #f2b33d;
  outline-offset: 2px;
}
.aw-codex-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.45rem;
}
.aw-codex-card {
  padding: 0.55rem 0.65rem;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  display: grid;
  gap: 0.35rem;
}
.aw-codex-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.5rem;
}
.aw-codex-card-title {
  margin: 0;
  font-size: 0.88rem;
  font-weight: 600;
}
.aw-codex-card-sub {
  font-size: 0.76rem;
  color: #b7c4d3;
}
.aw-codex-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.2rem 0.65rem;
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
}
.aw-codex-body {
  margin: 0;
  font-size: 0.8rem;
  color: #dce4ed;
}
@media (prefers-reduced-motion: reduce) {
  .aw-codex-root,
  .aw-codex-btn,
  .aw-codex-search {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-codex-chip,
  .aw-codex-drawer,
  .aw-codex-card {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-codex-btn,
  .aw-codex-search {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-codex-btn[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-codex-btn:focus-visible,
  .aw-codex-search:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

export interface CodexUiViewModel {
  readonly open: boolean;
  readonly ringName: string;
  readonly activeTab: CodexTabId | 'all';
  readonly query: string;
  readonly entries: readonly CodexEntry[];
  readonly bookmarks: ReadonlySet<string>;
}

export interface CodexUiCallbacks {
  onToggleOpen(): void;
  onSelectTab(tab: CodexTabId | 'all'): void;
  onSearch(query: string): void;
  onToggleBookmark(id: string): void;
}

export interface CodexUi {
  sync(vm: CodexUiViewModel): void;
  dispose(): void;
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Mounts the safe-DOM 4-tab Field Codex launcher chip & drawer (createElement/textContent only). */
export function createCodexUi(doc: Document, cb: CodexUiCallbacks): CodexUi {
  const styleEl = doc.createElement('style');
  styleEl.textContent = STYLE_CSS;
  doc.head?.appendChild(styleEl);

  const root = makeEl(doc, 'div', {
    class: 'aw-codex-root',
    'data-ring-codex': 'root',
  });
  const onRootKeyDown = (ev: KeyboardEvent): void => {
    // Pass Escape and Alt+Shift+K toggle through; block Space/Enter/WASD from firing game movement.
    if (ev.code === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) return;
    if (
      ev.altKey &&
      ev.shiftKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      ev.code === RING_CODEX_TOGGLE_KEY
    ) {
      return;
    }
    ev.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const chip = makeEl(doc, 'div', { class: 'aw-codex-chip' });
  const openBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-codex-btn', 'aria-expanded': 'false' },
    'Codex (Alt+Shift+K)',
  );
  openBtn.addEventListener('click', () => cb.onToggleOpen());
  chip.append(openBtn);

  const drawer = makeEl(doc, 'section', {
    class: 'aw-codex-drawer',
    role: 'region',
    'aria-label': 'Ringworld Field Codex',
  });
  drawer.hidden = true;

  const header = makeEl(doc, 'div', { class: 'aw-codex-header' });
  const titleEl = makeEl(doc, 'h2', { class: 'aw-codex-title' }, 'Field Codex');
  const statusEl = makeEl(
    doc,
    'span',
    { class: 'aw-codex-status', role: 'status', 'aria-live': 'polite' },
    '0 entries',
  );
  const closeBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-codex-btn', 'aria-expanded': 'true' },
    'Close',
  );
  closeBtn.addEventListener('click', () => cb.onToggleOpen());
  header.append(titleEl, statusEl, closeBtn);

  const searchInput = makeEl(doc, 'input', {
    type: 'search',
    class: 'aw-codex-search',
    'aria-label': 'Search codex entries',
    placeholder: 'Search physics, craft, ecology, or landmarks...',
  }) as HTMLInputElement;
  searchInput.addEventListener('input', () => cb.onSearch(searchInput.value));

  const tabsRow = makeEl(doc, 'div', { class: 'aw-codex-tabs' });
  const tabButtons = new Map<CodexTabId | 'all', HTMLButtonElement>();
  const allBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-codex-btn', 'aria-pressed': 'false' },
    'All',
  );
  allBtn.addEventListener('click', () => cb.onSelectTab('all'));
  tabButtons.set('all', allBtn);
  tabsRow.append(allBtn);

  for (const tab of CODEX_TABS) {
    const btn = makeEl(
      doc,
      'button',
      { type: 'button', class: 'aw-codex-btn', 'aria-pressed': 'false' },
      tab.label,
    );
    btn.addEventListener('click', () => cb.onSelectTab(tab.id));
    tabButtons.set(tab.id, btn);
    tabsRow.append(btn);
  }

  const listEl = makeEl(doc, 'ul', { class: 'aw-codex-list' });
  drawer.append(header, searchInput, tabsRow, listEl);
  root.append(chip, drawer);
  doc.body?.appendChild(root);

  let disposed = false;

  return {
    sync(vm: CodexUiViewModel): void {
      if (disposed) return;
      chip.hidden = vm.open;
      drawer.hidden = !vm.open;
      openBtn.setAttribute('aria-expanded', vm.open ? 'true' : 'false');
      titleEl.textContent = `Field Codex · ${vm.ringName}`;
      statusEl.textContent = `${vm.entries.length} ${vm.entries.length === 1 ? 'entry' : 'entries'}`;
      if (searchInput.value !== vm.query) {
        searchInput.value = vm.query;
      }

      for (const [id, btn] of tabButtons) {
        btn.setAttribute('aria-pressed', vm.activeTab === id ? 'true' : 'false');
      }

      if (!vm.open) return;

      const cards: HTMLLIElement[] = [];
      for (const entry of vm.entries) {
        const li = makeEl(doc, 'li', { class: 'aw-codex-card' });
        const head = makeEl(doc, 'div', { class: 'aw-codex-card-head' });
        const headingWrap = makeEl(doc, 'div', {});
        const h3 = makeEl(doc, 'h3', { class: 'aw-codex-card-title' }, entry.title);
        const sub = makeEl(doc, 'div', { class: 'aw-codex-card-sub' }, entry.subtitle);
        headingWrap.append(h3, sub);

        const actions = makeEl(doc, 'div', { class: 'aw-codex-tabs' });
        const bookmarked = vm.bookmarks.has(entry.id);
        const starBtn = makeEl(
          doc,
          'button',
          {
            type: 'button',
            class: 'aw-codex-btn',
            'aria-pressed': bookmarked ? 'true' : 'false',
          },
          bookmarked ? 'Saved' : 'Save',
        );
        starBtn.addEventListener('click', () => cb.onToggleBookmark(entry.id));
        actions.append(starBtn);

        if (entry.linkPath) {
          const linkEl = makeEl(doc, 'a', { href: entry.linkPath, class: 'aw-codex-btn' }, 'Visit');
          actions.append(linkEl);
        }

        head.append(headingWrap, actions);

        const metricsEl = makeEl(doc, 'div', { class: 'aw-codex-metrics' });
        for (const m of entry.metrics) {
          metricsEl.append(makeEl(doc, 'span', {}, `${m.label}: ${m.value}`));
        }

        const bodyEl = makeEl(doc, 'p', { class: 'aw-codex-body' }, entry.body);
        li.append(head, metricsEl, bodyEl);
        cards.push(li);
      }
      listEl.replaceChildren(...cards);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        root.removeEventListener('keydown', onRootKeyDown);
      } catch {
        // Ignore listener removal errors.
      }
      try {
        root.remove();
      } catch {
        // Ignore DOM removal errors.
      }
      try {
        styleEl.remove();
      } catch {
        // Ignore style removal errors.
      }
    },
  };
}
