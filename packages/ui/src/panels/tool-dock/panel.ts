// Dormant 1-button / `/` Command & Tool Dock panel (`?flags=ui-tool-dock`).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `TOOL_DOCK_EVENT`. Zero `style.ts` edits; zero `innerHTML`.
import { handleDialogTabTrap, progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, uid } from '../../dom.ts';
import { formatShortcut } from '../../key-labels.ts';
import type { Panel, UiApi } from '../../types.ts';
import {
  filterToolDockItems,
  normalizeToolDockDetail,
  TOOL_DOCK_ACTION_EVENT,
  TOOL_DOCK_CATEGORIES,
  TOOL_DOCK_EVENT,
  TOOL_DOCK_READY_EVENT,
  type ToolDockActionDetail,
  type ToolDockItem,
} from './types.ts';

export const TOOL_DOCK_PANEL_ID = 'tool-dock';
export const TOOL_DOCK_STYLE_ID = 'aw-tool-dock-style';

export const TOOL_DOCK_CSS = `
.aw-panel.aw-p-tool-dock {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-tool-dock[hidden],
html.aw-clean .aw-panel.aw-p-tool-dock,
body.aw-clean .aw-panel.aw-p-tool-dock,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-tool-dock,
.aw-ui.aw-clean .aw-panel.aw-p-tool-dock,
.aw-clean .aw-panel.aw-p-tool-dock,
html.aw-clean dialog.aw-tooldock-dialog,
body.aw-clean dialog.aw-tooldock-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-tooldock-dialog,
.aw-ui.aw-clean dialog.aw-tooldock-dialog,
.aw-clean dialog.aw-tooldock-dialog {
  display: none;
}
.aw-ui button.aw-tooldock-open,
button.aw-tooldock-open {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: 32px;
  padding: 0.36em 0.78em;
  border-radius: 999px;
  border: 1px solid #93e5ff;
  background: #101726;
  color: #f4f7fc;
  font-size: 0.85em;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-tooldock-open:hover:not(:disabled),
button.aw-tooldock-open:hover:not(:disabled) {
  background: #1a253a;
  border-color: #c2f0ff;
}
dialog.aw-tooldock-dialog {
  box-sizing: border-box;
  width: min(36rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 36px);
  margin: auto;
  padding: 0.95rem 1.1rem;
  border-radius: 0.85em;
  border: 1px solid #75b4de;
  background: #0d1320;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.72);
  overflow-y: auto;
  overscroll-behavior: contain;
  font-size: calc(0.86rem * clamp(0.75, var(--aw-scale, 1), 2));
}
/* dialog.aw-tooldock-dialog opens via showModal() in the top layer with max-height: calc(100dvh - 36px),
   so it must not shrink by 196-328px for underlying canvas-layer toasts, captions, or banner pills. */
dialog.aw-tooldock-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-tooldock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.65rem;
}
.aw-tooldock-title {
  margin: 0;
  font-size: 1.06em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-tooldock-search {
  box-sizing: border-box;
  width: 100%;
  min-height: 36px;
  margin-bottom: 0.75rem;
  padding: 0.45rem 0.7rem;
  border-radius: 0.5em;
  border: 1px solid #486285;
  background: #090e18;
  color: #f4f7fc;
  font-size: 0.94em;
}
.aw-tooldock-search::placeholder {
  color: #9db0cb;
}
.aw-tooldock-list {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}
.aw-tooldock-group {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}
.aw-tooldock-group-title {
  margin: 0;
  font-size: 0.76em;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #a9bed9;
}
.aw-ui button.aw-tooldock-item,
button.aw-tooldock-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.45rem 0.65rem;
  width: 100%;
  min-height: 44px;
  padding: 0.45rem 0.65rem;
  text-align: start;
  border-radius: 0.5em;
  border: 1px solid rgb(255 255 255 / 0.12);
  background: #141c2c;
  color: #f4f7fc;
  cursor: pointer;
}
.aw-ui button.aw-tooldock-item:hover:not(:disabled),
button.aw-tooldock-item:hover:not(:disabled),
.aw-ui button.aw-tooldock-item[data-selected="true"],
button.aw-tooldock-item[data-selected="true"] {
  background: #1d2a42;
  border-color: #93e5ff;
}
.aw-tooldock-item-main {
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  min-width: 0;
  flex: 1 1 13rem;
}
.aw-tooldock-item-label {
  font-weight: 600;
  color: #f4f7fc;
  overflow-wrap: anywhere;
}
.aw-tooldock-item-desc {
  font-size: 0.82em;
  color: #c2d2e8;
  overflow-wrap: anywhere;
}
.aw-tooldock-item-meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  max-width: 100%;
  flex: 0 0 auto;
}
.aw-tooldock-badge {
  padding: 0.14em 0.52em;
  border-radius: 999px;
  font-size: 0.76em;
  font-weight: 600;
  background: #1d2a42;
  color: #c7e8ff;
  border: 1px solid #4d7ea8;
}
.aw-tooldock-badge[data-active="true"] {
  background: #ffc872;
  color: #0a0d14;
  border-color: #ffc872;
}
.aw-tooldock-empty {
  margin: 0.5rem 0;
  padding: 0.9rem;
  text-align: center;
  color: #c2d2e8;
  border: 1px dashed #486285;
  border-radius: 0.5em;
}
.aw-ui button.aw-tooldock-open:focus-visible,
.aw-ui button.aw-tooldock-item:focus-visible,
.aw-tooldock-dialog button:focus-visible,
.aw-tooldock-search:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (max-width: 520px) {
  dialog.aw-tooldock-dialog {
    width: calc(100dvw - 16px);
    padding: 0.75rem 0.85rem;
  }
  .aw-ui button.aw-tooldock-item,
  button.aw-tooldock-item {
    align-items: flex-start;
  }
  .aw-tooldock-item-meta {
    width: 100%;
    justify-content: flex-end;
  }
}
@media (pointer: coarse) {
  .aw-ui button.aw-tooldock-open,
  button.aw-tooldock-open,
  .aw-ui button.aw-tooldock-close,
  button.aw-tooldock-close,
  .aw-tooldock-search {
    min-width: 44px;
    min-height: 44px;
  }
  dialog.aw-tooldock-dialog {
    width: min(36rem, calc(100dvw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
    max-height: calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  }
}
${progressiveDialogCss('dialog.aw-tooldock-dialog', [
  { selector: '.aw-ui button.aw-tooldock-item, button.aw-tooldock-item', intrinsicHeightPx: 52 },
])}
@media (prefers-reduced-motion: reduce) {
  .aw-p-tool-dock,
  .aw-p-tool-dock *,
  dialog.aw-tooldock-dialog,
  dialog.aw-tooldock-dialog * {
    transition: none;
    animation: none;
    scale: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  dialog.aw-tooldock-dialog,
  .aw-tooldock-empty {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid CanvasText;
  }
  .aw-ui button.aw-tooldock-open,
  .aw-ui button.aw-tooldock-open:hover:not(:disabled),
  button.aw-tooldock-open,
  button.aw-tooldock-open:hover:not(:disabled),
  .aw-ui button.aw-tooldock-item,
  .aw-ui button.aw-tooldock-item:hover:not(:disabled),
  button.aw-tooldock-item,
  button.aw-tooldock-item:hover:not(:disabled),
  .aw-tooldock-dialog button,
  .aw-tooldock-dialog button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-tooldock-item[data-selected="true"],
  .aw-ui button.aw-tooldock-item[data-selected="true"]:hover:not(:disabled),
  button.aw-tooldock-item[data-selected="true"],
  button.aw-tooldock-item[data-selected="true"]:hover:not(:disabled),
  .aw-tooldock-badge[data-active="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-tooldock-badge {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-tooldock-item-label,
  .aw-tooldock-item-desc {
    color: inherit;
  }
  .aw-ui button.aw-tooldock-open:disabled,
  button.aw-tooldock-open:disabled,
  .aw-ui button.aw-tooldock-item:disabled,
  button.aw-tooldock-item:disabled,
  .aw-tooldock-dialog button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-tooldock-search {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-tooldock-search::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-tooldock-open:focus-visible,
  .aw-ui button.aw-tooldock-item:focus-visible,
  .aw-tooldock-dialog button:focus-visible,
  .aw-tooldock-search:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(TOOL_DOCK_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = TOOL_DOCK_STYLE_ID;
  style.textContent = TOOL_DOCK_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(TOOL_DOCK_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    type?: string;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const ce = el.getAttribute?.('contenteditable')?.toLowerCase();
  if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  const role = el.getAttribute?.('role')?.toLowerCase();
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return (
      type !== 'button' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'range' &&
      type !== 'file' &&
      type !== 'color' &&
      type !== 'image'
    );
  }
  return false;
}

function releaseForDialog(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) api.exitPointerLock();
    else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // Ignore pointer-lock exit errors.
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // Ignore releaseGameInput errors.
  }
}

const panel: Panel = {
  id: TOOL_DOCK_PANEL_ID,
  area: 'top-right',
  order: 4,
  mount({ api, el }) {
    el.hidden = true;
    const doc = el.ownerDocument;
    let destroyed = false;
    let active = false;
    let styleAcquired = false;
    let items: readonly ToolDockItem[] = [];
    let renderedItems: ToolDockItem[] = [];
    let selectedIndex = 0;

    let openBtn: HTMLButtonElement | null = null;
    let dialog: HTMLDialogElement | null = null;
    let searchInput: HTMLInputElement | null = null;
    let listEl: HTMLDivElement | null = null;
    let returnFocusEl: HTMLElement | null = null;

    const hasOpenModal = (): boolean => {
      try {
        return (
          typeof doc.querySelector === 'function' &&
          doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null
        );
      } catch {
        return false;
      }
    };

    const isClean = (): boolean => {
      try {
        return Boolean(
          el.closest?.('.aw-ui.aw-clean') ||
            el.closest?.('.aw-clean') ||
            doc.documentElement?.classList?.contains('aw-clean') ||
            doc.body?.classList?.contains('aw-clean'),
        );
      } catch {
        return false;
      }
    };

    const setStyleActive = (need: boolean) => {
      if (need === styleAcquired) return;
      styleAcquired = need;
      if (need) acquireStyle(doc);
      else releaseStyle(doc);
    };

    let closingDialog = false;
    const finishClosedDialog = () => {
      if (openBtn) setAttr(openBtn, 'aria-expanded', 'false');
      const target = returnFocusEl?.isConnected ? returnFocusEl : openBtn;
      returnFocusEl = null;
      if (!destroyed && target?.isConnected && typeof target.focus === 'function') {
        try {
          target.focus();
        } catch {
          // ignore focus restoration failures
        }
      }
    };

    const closeDialog = () => {
      if (!dialog) return;
      closingDialog = true;
      try {
        if (dialog.open) {
          try {
            if (typeof dialog.close === 'function') dialog.close();
            else dialog.removeAttribute('open');
          } catch {
            dialog.removeAttribute('open');
          }
        }
      } finally {
        closingDialog = false;
      }
      finishClosedDialog();
    };

    const invokeItem = (item: ToolDockItem) => {
      closeDialog();
      const detail: ToolDockActionDetail = {
        id: item.id,
        ...(item.flag ? { flag: item.flag } : {}),
        active: item.active,
      };
      try {
        doc.dispatchEvent(
          new CustomEvent<ToolDockActionDetail>(TOOL_DOCK_ACTION_EVENT, { detail }),
        );
      } catch {
        // ignore event dispatch failures on detached documents
      }
    };

    const renderList = (scrollSelected = false) => {
      if (!listEl) return;
      const focusedToolId =
        dialog?.open &&
        doc.activeElement instanceof HTMLElement &&
        listEl.contains(doc.activeElement)
          ? doc.activeElement.getAttribute('data-tool-id')
          : null;
      const query = searchInput?.value ?? '';
      const filtered = filterToolDockItems(items, query);
      if (filtered.length === 0) {
        renderedItems = [];
        selectedIndex = 0;
        listEl.replaceChildren(
          h('p', { class: 'aw-tooldock-empty' }, 'No matching tools or actions.'),
        );
        return;
      }
      const ordered: ToolDockItem[] = [];
      const groups: Array<{ label: string; items: ToolDockItem[] }> = [];
      for (const cat of TOOL_DOCK_CATEGORIES) {
        const groupItems = filtered.filter((item) => item.category === cat.id);
        if (groupItems.length === 0) continue;
        groups.push({ label: cat.label, items: groupItems });
        for (const item of groupItems) ordered.push(item);
      }
      renderedItems = ordered;
      selectedIndex = Math.max(0, Math.min(selectedIndex, renderedItems.length - 1));
      const frag = doc.createDocumentFragment();
      let selectedBtn: HTMLButtonElement | null = null;
      let focusedBtn: HTMLButtonElement | null = null;
      let flatIdx = 0;
      for (const grp of groups) {
        const group = h(
          'div',
          { class: 'aw-tooldock-group', role: 'group', 'aria-label': grp.label },
          h('h3', { class: 'aw-tooldock-group-title' }, grp.label),
        );
        for (const item of grp.items) {
          const idx = flatIdx++;
          const metaChildren: Node[] = [];
          if (item.shortcut) {
            metaChildren.push(
              h(
                'kbd',
                { 'aria-hidden': 'true' },
                formatShortcut(item.shortcut, { nav: doc.defaultView?.navigator }),
              ),
            );
          }
          metaChildren.push(
            h(
              'span',
              { class: 'aw-tooldock-badge', 'data-active': item.active ? 'true' : 'false' },
              item.badge ?? (item.active ? 'Open' : 'Enable'),
            ),
          );
          const btn = h(
            'button',
            {
              type: 'button',
              class: 'aw-tooldock-item',
              'data-tool-id': item.id,
              'data-selected': idx === selectedIndex ? 'true' : 'false',
            },
            h(
              'span',
              { class: 'aw-tooldock-item-main' },
              h('span', { class: 'aw-tooldock-item-label' }, item.label),
              h('span', { class: 'aw-tooldock-item-desc' }, item.description),
            ),
            h('span', { class: 'aw-tooldock-item-meta' }, ...metaChildren),
          ) as HTMLButtonElement;
          btn.addEventListener('click', () => {
            if (!destroyed) invokeItem(item);
          });
          if (idx === selectedIndex) selectedBtn = btn;
          if (focusedToolId && item.id === focusedToolId) focusedBtn = btn;
          group.append(btn);
        }
        frag.append(group);
      }
      listEl.replaceChildren(frag);
      if (focusedBtn && dialog?.open) {
        focusedBtn.focus();
      }
      if (scrollSelected && selectedBtn && typeof selectedBtn.scrollIntoView === 'function') {
        selectedBtn.scrollIntoView({ block: 'nearest' });
      }
    };

    const openDialog = () => {
      if (destroyed || !active || !dialog || dialog.open || isClean()) return;
      const prev = doc.activeElement as HTMLElement | null;
      returnFocusEl = prev && prev !== doc.body ? prev : openBtn;
      releaseForDialog(api, doc);
      if (searchInput) searchInput.value = '';
      selectedIndex = 0;
      renderList();
      try {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else setAttr(dialog, 'open', '');
      } catch {
        setAttr(dialog, 'open', '');
      }
      if (openBtn) setAttr(openBtn, 'aria-expanded', 'true');
      try {
        searchInput?.focus();
      } catch {
        // ignore focus failures on detached inputs
      }
    };

    const ensureDom = () => {
      if (openBtn && dialog) return;
      const dialogId = uid('tool-dock-dialog');
      const titleId = uid('tool-dock-title');

      openBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-tooldock-open',
          'aria-haspopup': 'dialog',
          'aria-controls': dialogId,
          'aria-expanded': 'false',
          'aria-keyshortcuts': '/',
          title: 'Open Command & Tool Dock (/)',
        },
        'Tools',
        h('kbd', { 'aria-hidden': 'true' }, '/'),
      ) as HTMLButtonElement;
      openBtn.addEventListener('click', () => {
        if (!destroyed) openDialog();
      });

      const closeBtn = h(
        'button',
        { type: 'button', 'aria-label': 'Close Command & Tool Dock' },
        'Close',
      ) as HTMLButtonElement;
      closeBtn.addEventListener('click', () => {
        if (!destroyed) closeDialog();
      });

      searchInput = h('input', {
        type: 'search',
        class: 'aw-tooldock-search',
        placeholder: 'Filter tools & actions…',
        'aria-label': 'Filter tools and actions',
        autocomplete: 'off',
      }) as HTMLInputElement;
      searchInput.addEventListener('input', () => {
        selectedIndex = 0;
        renderList();
      });
      searchInput.addEventListener('keydown', (e) => {
        if (destroyed || e.isComposing || e.keyCode === 229) return;
        if (e.key === 'ArrowDown' && renderedItems.length > 0) {
          e.preventDefault();
          selectedIndex = (selectedIndex + 1) % renderedItems.length;
          renderList(true);
        } else if (e.key === 'ArrowUp' && renderedItems.length > 0) {
          e.preventDefault();
          selectedIndex = (selectedIndex - 1 + renderedItems.length) % renderedItems.length;
          renderList(true);
        } else if (e.key === 'Enter' && renderedItems.length > 0) {
          e.preventDefault();
          const chosen = renderedItems[selectedIndex] ?? renderedItems[0];
          if (chosen) invokeItem(chosen);
        }
      });

      listEl = h('div', { class: 'aw-tooldock-list' }) as HTMLDivElement;

      dialog = h(
        'dialog',
        {
          id: dialogId,
          class: 'aw-tooldock-dialog',
          closedby: 'any',
          'aria-labelledby': titleId,
        },
        h(
          'div',
          { class: 'aw-tooldock-head' },
          h('h2', { id: titleId, class: 'aw-tooldock-title' }, 'Command & Tool Dock'),
          closeBtn,
        ),
        searchInput,
        listEl,
      ) as HTMLDialogElement;
      dialog.addEventListener('cancel', (e) => {
        if (destroyed) return;
        e.preventDefault();
        closeDialog();
      });
      dialog.addEventListener?.('close', () => {
        if (!closingDialog && !destroyed) finishClosedDialog();
      });
      dialog.addEventListener(
        'keydown',
        (e) => {
          if (!dialog || destroyed || e.isComposing || e.keyCode === 229) return;
          if ((e.code === 'Escape' || e.key === 'Escape') && !e.defaultPrevented) {
            e.preventDefault();
            e.stopPropagation();
            closeDialog();
            return;
          }
          handleDialogTabTrap(e, dialog);
        },
        { capture: true },
      );
      dialog.addEventListener('click', (e) => {
        if (destroyed || !dialog || e.target !== dialog) return;
        if (typeof dialog.getBoundingClientRect !== 'function') return;
        const r = dialog.getBoundingClientRect();
        if (
          !Number.isFinite(r.left) ||
          !Number.isFinite(r.right) ||
          !Number.isFinite(r.top) ||
          !Number.isFinite(r.bottom)
        ) {
          return;
        }
        const inside =
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom;
        if (!inside) closeDialog();
      });

      el.replaceChildren(openBtn, dialog);
    };

    const teardownDom = () => {
      closeDialog();
      openBtn = null;
      dialog = null;
      searchInput = null;
      listEl = null;
      el.replaceChildren();
      el.hidden = true;
      setStyleActive(false);
    };

    const onDockEvent = (ev: Event) => {
      if (destroyed) return;
      const detail = normalizeToolDockDetail((ev as CustomEvent<unknown>).detail);
      active = detail.active;
      items = detail.items;
      if (!active) {
        teardownDom();
        return;
      }
      setStyleActive(true);
      ensureDom();
      el.hidden = false;
      renderList();
      if (detail.open === true) openDialog();
      else if (detail.open === false) closeDialog();
    };

    const onDocKeyDown = (e: KeyboardEvent) => {
      if (
        destroyed ||
        !active ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      if (e.code !== 'Slash' && e.key !== '/') return;
      let composed: EventTarget | undefined;
      try {
        composed = typeof e.composedPath === 'function' ? e.composedPath()[0] : undefined;
      } catch {
        composed = undefined;
      }
      if (
        isEditableTarget(e.target) ||
        isEditableTarget(composed) ||
        isEditableTarget(doc.activeElement)
      ) {
        return;
      }
      if (hasOpenModal() || isClean()) return;
      e.preventDefault();
      openDialog();
    };

    try {
      doc.addEventListener(TOOL_DOCK_EVENT, onDockEvent);
      doc.addEventListener('keydown', onDocKeyDown);
      doc.dispatchEvent(new CustomEvent(TOOL_DOCK_READY_EVENT));
    } catch {
      // ignore detached document listener/dispatch failures
    }

    return {
      destroy() {
        if (destroyed) return;
        destroyed = true;
        try {
          doc.removeEventListener(TOOL_DOCK_EVENT, onDockEvent);
          doc.removeEventListener('keydown', onDocKeyDown);
        } catch {
          // ignore teardown errors on detached documents
        }
        teardownDom();
      },
    };
  },
};

export default panel;
