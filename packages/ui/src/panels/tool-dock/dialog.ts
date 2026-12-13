// Lazy modal dialog hydration, filtering, keyboard navigation, and action dispatch for `panels/tool-dock` (#5374).
import { handleDialogTabTrap } from '../../dialog-motion.ts';
import { h, setAttr, setText } from '../../dom.ts';
import { formatShortcut } from '../../key-labels.ts';
import type { UiApi } from '../../types.ts';
import { TOOL_DOCK_CSS } from './css.ts';
import { upgradeToolDockStyle } from './trigger-style.ts';
import {
  filterToolDockItems,
  TOOL_DOCK_ACTION_EVENT,
  TOOL_DOCK_CATEGORIES,
  type ToolDockActionDetail,
  type ToolDockItem,
} from './types.ts';

interface ToolDockDialogOpts {
  readonly api: UiApi;
  readonly doc: Document;
  readonly dialog: HTMLDialogElement;
  readonly titleId: string;
  readonly getOpenBtn: () => HTMLButtonElement | null;
  readonly getItems: () => readonly ToolDockItem[];
  readonly isActive: () => boolean;
  readonly isClean: () => boolean;
  readonly isDestroyed: () => boolean;
  readonly onClosed: () => void;
}

export interface HydratedToolDockDialog {
  renderList(): void;
  open(): void;
  close(): void;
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

/** Hydrates the modal Command & Tool Dock dialog DOM, filtering, tab trap, and action events. */
export function hydrateToolDockDialog(opts: ToolDockDialogOpts): HydratedToolDockDialog {
  const {
    api,
    doc,
    dialog,
    titleId,
    getOpenBtn,
    getItems,
    isActive,
    isClean,
    isDestroyed,
    onClosed,
  } = opts;
  upgradeToolDockStyle(doc, TOOL_DOCK_CSS);

  const rows: { item: ToolDockItem; button: HTMLButtonElement }[] = [];
  let selectedIndex = 0;
  let closingDialog = false;

  const close = () => {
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
    onClosed();
  };

  const invokeItem = (item: ToolDockItem) => {
    close();
    const detail: ToolDockActionDetail = {
      id: item.id,
      ...(item.flag ? { flag: item.flag } : {}),
      active: item.active,
    };
    try {
      doc.dispatchEvent(new CustomEvent<ToolDockActionDetail>(TOOL_DOCK_ACTION_EVENT, { detail }));
    } catch {
      // ignore event dispatch failures on detached documents
    }
  };

  const closeBtn = h(
    'button',
    { type: 'button', class: 'aw-tooldock-close', 'aria-label': 'Close Command & Tool Dock' },
    'Close',
  ) as HTMLButtonElement;
  closeBtn.addEventListener('click', () => {
    if (!isDestroyed()) close();
  });

  const searchInput = h('input', {
    type: 'search',
    class: 'aw-tooldock-search',
    placeholder: 'Filter tools & actions…',
    'aria-label': 'Filter tools and actions',
    autocomplete: 'off',
  }) as HTMLInputElement;

  const listEl = h('div', { class: 'aw-tooldock-list' }) as HTMLDivElement;

  // Keep the native buttons tabbable. Arrow navigation leaves focus in the search
  // field, so announce the action Enter will invoke without moving focus.
  const emptyMessage = 'No matching tools or actions.';
  const status = h('span', { class: 'aw-sr-only', role: 'status' });
  const position = h('span', { class: 'aw-tooldock-position', 'aria-hidden': 'true' });
  const updatePosition = () => {
    const row = rows[selectedIndex];
    setText(position, row ? `${selectedIndex + 1} / ${rows.length}` : '');
    setText(
      status,
      row ? `${row.item.label}, ${selectedIndex + 1} of ${rows.length}` : emptyMessage,
    );
  };

  const renderList = () => {
    const focusedToolId =
      dialog.open && doc.activeElement instanceof HTMLElement && listEl.contains(doc.activeElement)
        ? doc.activeElement.getAttribute('data-tool-id')
        : null;
    const filtered = filterToolDockItems(getItems(), searchInput.value);
    rows.length = 0;
    if (filtered.length === 0) {
      selectedIndex = 0;
      updatePosition();
      listEl.replaceChildren(h('p', { class: 'aw-tooldock-empty' }, emptyMessage));
      return;
    }
    selectedIndex = Math.min(selectedIndex, filtered.length - 1);
    const frag = doc.createDocumentFragment();
    let focusedBtn: HTMLButtonElement | null = null;
    for (const grp of TOOL_DOCK_CATEGORIES) {
      const groupItems = filtered.filter((item) => item.category === grp.id);
      if (groupItems.length === 0) continue;
      const group = h(
        'div',
        { class: 'aw-tooldock-group', role: 'group', 'aria-label': grp.label },
        h('h3', { class: 'aw-tooldock-group-title' }, grp.label),
      );
      for (const item of groupItems) {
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
            'data-selected': rows.length === selectedIndex ? 'true' : 'false',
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
          if (!isDestroyed()) invokeItem(item);
        });
        rows.push({ item, button: btn });
        if (focusedToolId && item.id === focusedToolId) focusedBtn = btn;
        group.append(btn);
      }
      frag.append(group);
    }
    listEl.replaceChildren(frag);
    updatePosition();
    if (focusedBtn && dialog.open) {
      focusedBtn.focus();
    }
  };

  searchInput.addEventListener('input', () => {
    selectedIndex = 0;
    listEl.scrollTop = 0;
    renderList();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (isDestroyed() || e.isComposing || e.keyCode === 229) return;
    const current = rows[selectedIndex];
    if (!current) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      selectedIndex = (selectedIndex + step + rows.length) % rows.length;
      const next = rows[selectedIndex];
      if (!next) return;
      // Resolve scroll geometry before changing styles or the position readout.
      if (selectedIndex === 0) listEl.scrollTop = 0;
      else next.button.scrollIntoView({ block: 'nearest' });
      setAttr(current.button, 'data-selected', 'false');
      setAttr(next.button, 'data-selected', 'true');
      updatePosition();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      invokeItem(current.item);
    }
  });

  dialog.replaceChildren(
    h(
      'div',
      { class: 'aw-tooldock-head' },
      h('h2', { id: titleId, class: 'aw-tooldock-title' }, 'Command & Tool Dock'),
      position,
      closeBtn,
    ),
    searchInput,
    status,
    listEl,
  );
  dialog.removeAttribute('aria-label');
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.addEventListener('cancel', (e) => {
    if (isDestroyed()) return;
    e.preventDefault();
    close();
  });
  dialog.addEventListener?.('close', () => {
    if (!closingDialog && !isDestroyed()) onClosed();
  });
  dialog.addEventListener(
    'keydown',
    (e) => {
      if (isDestroyed() || e.isComposing || e.keyCode === 229) return;
      if ((e.code === 'Escape' || e.key === 'Escape') && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      handleDialogTabTrap(e, dialog);
    },
    { capture: true },
  );
  dialog.addEventListener('click', (e) => {
    if (isDestroyed() || e.target !== dialog) return;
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
      e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) close();
  });

  const open = () => {
    if (isDestroyed() || !isActive() || dialog.open || isClean()) return;
    upgradeToolDockStyle(doc, TOOL_DOCK_CSS);
    releaseForDialog(api, doc);
    searchInput.value = '';
    selectedIndex = 0;
    renderList();
    try {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else setAttr(dialog, 'open', '');
    } catch {
      setAttr(dialog, 'open', '');
    }
    listEl.scrollTop = 0;
    const openBtn = getOpenBtn();
    if (openBtn) setAttr(openBtn, 'aria-expanded', 'true');
    try {
      searchInput.focus();
    } catch {
      // ignore focus failures on detached inputs
    }
  };

  renderList();
  return { renderList, open, close };
}
