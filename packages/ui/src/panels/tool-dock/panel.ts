// Dormant 1-button / `/` Command & Tool Dock panel (`?flags=ui-tool-dock`).
// Starts hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `TOOL_DOCK_EVENT`. Dialog UI, search filtering, and
// full stylesheet hydrate lazily on first open (#5374).
import { h, setAttr, uid } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import type { HydratedToolDockDialog } from './dialog.ts';
import { acquireToolDockStyle, releaseToolDockStyle } from './trigger-style.ts';
import {
  normalizeToolDockDetail,
  TOOL_DOCK_EVENT,
  TOOL_DOCK_PANEL_ID,
  TOOL_DOCK_READY_EVENT,
  TOOL_DOCK_STYLE_ID,
  type ToolDockItem,
} from './types.ts';

export { TOOL_DOCK_PANEL_ID, TOOL_DOCK_STYLE_ID };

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
    let openDesired = false;
    let items: readonly ToolDockItem[] = [];

    let openBtn: HTMLButtonElement | null = null;
    let dialog: HTMLDialogElement | null = null;
    let titleId = '';
    let returnFocusEl: HTMLElement | null = null;
    let hydrated: HydratedToolDockDialog | null = null;
    let dialogPromise: Promise<HydratedToolDockDialog | null> | null = null;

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
      if (need) acquireToolDockStyle(doc);
      else releaseToolDockStyle(doc);
    };

    const finishClosedDialog = () => {
      // dialog.close() also queues a native close event. Do not reclaim focus
      // from a tool that opened between the synchronous close and that event.
      if (!openDesired && !returnFocusEl) return;
      openDesired = false;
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

    const ensureDialog = (): Promise<HydratedToolDockDialog | null> => {
      if (hydrated) return Promise.resolve(hydrated);
      const targetDialog = dialog;
      if (!targetDialog) return Promise.resolve(null);
      if (!dialogPromise) {
        dialogPromise = import('./dialog.ts').then(
          ({ hydrateToolDockDialog }) => {
            if (destroyed || !active || dialog !== targetDialog) return null;
            const handle = hydrateToolDockDialog({
              api,
              doc,
              dialog: targetDialog,
              titleId,
              getOpenBtn: () => openBtn,
              getItems: () => items,
              isActive: () => active,
              isClean,
              isDestroyed: () => destroyed,
              onClosed: finishClosedDialog,
            });
            hydrated = handle;
            return handle;
          },
          () => {
            dialogPromise = null;
            return null;
          },
        );
      }
      return dialogPromise;
    };

    const openDialog = () => {
      if (destroyed || !active || !dialog || dialog.open || isClean()) return;
      const prev = doc.activeElement as HTMLElement | null;
      returnFocusEl = prev && prev !== doc.body ? prev : openBtn;
      openDesired = true;
      if (hydrated) {
        hydrated.open();
        return;
      }
      void ensureDialog().then((handle) => {
        if (handle && !destroyed && active && openDesired && !dialog?.open && !isClean()) {
          handle.open();
        }
      });
    };

    const closeDialog = () => {
      openDesired = false;
      if (!dialog) return;
      if (hydrated) {
        hydrated.close();
        return;
      }
      finishClosedDialog();
    };

    const ensureDom = () => {
      if (openBtn && dialog) return;
      const dialogId = uid('tool-dock-dialog');
      titleId = uid('tool-dock-title');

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
      openBtn.addEventListener('pointerenter', () => {
        if (!destroyed && active) void ensureDialog();
      });
      openBtn.addEventListener('focus', () => {
        if (!destroyed && active) void ensureDialog();
      });
      openBtn.addEventListener('click', () => {
        if (!destroyed) openDialog();
      });

      dialog = h('dialog', {
        id: dialogId,
        class: 'aw-tooldock-dialog',
        closedby: 'any',
        'aria-label': 'Command & Tool Dock',
      }) as HTMLDialogElement;

      el.replaceChildren(openBtn, dialog);
    };

    const teardownDom = () => {
      closeDialog();
      hydrated = null;
      dialogPromise = null;
      openBtn = null;
      dialog = null;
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
      hydrated?.renderList();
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
