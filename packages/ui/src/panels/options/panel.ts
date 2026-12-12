// Bare-`/` `⚙` Options & Settings Button with lazy modal hydration (`packages/ui/src/panels/options/panel.ts`,
// Paul's #5323 Item #4, cold-boot diet #5374).
// Keeps only the `⚙ Options` pill and empty `<dialog class="aw-opt-dialog">` shell in the eager chunk;
// dialog sections, controls, and full stylesheet hydrate lazily on open (or when persisted prefs exist).
import { handleDialogTabTrap } from '../../dialog-motion.ts';
import { h, setAttr, uid } from '../../dom.ts';
import type { Panel, UiState } from '../../types.ts';
import type { HydratedOptionsDialog } from './dialog.ts';
import {
  OPTIONS_NO_ACTIVE_DOC,
  OPTIONS_OPEN_EVENT,
  OPTIONS_PANEL_ID,
  OPTIONS_PERF_HUD_EVENT,
  OPTIONS_STORAGE_KEY,
  type OptionsPerfHudEventDetail,
  shouldCloseOptionsOnEscape,
  shouldHandleOptionsHotkey,
} from './guards.ts';
import { acquireOptionsTriggerStyle } from './trigger-style.ts';

function resolveStorage(
  apiStorage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  win: Window | null,
): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (apiStorage) return apiStorage;
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

const optionsPanel: Panel = {
  id: OPTIONS_PANEL_ID,
  area: 'top-right',
  order: 2,
  mount({ api, state, el, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const storage = resolveStorage(api.storage, win);
    let ownerDoc: unknown = doc;
    let destroyed = false;
    let openDesired = false;
    let pendingFocus: string | undefined;
    let hydrated: HydratedOptionsDialog | null = null;
    let dialogPromise: Promise<HydratedOptionsDialog | null> | null = null;
    const pendingChanged = new Set<keyof UiState>();
    let releaseStyle: (() => void) | null = acquireOptionsTriggerStyle(doc);

    let hasPersistedOptions = false;
    if (storage) {
      try {
        hasPersistedOptions = Boolean(storage.getItem(OPTIONS_STORAGE_KEY));
      } catch {
        hasPersistedOptions = false;
      }
    }

    const titleId = uid('aw-opt-title');
    const triggerBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-opt-trigger',
        'aria-label': 'Options & Settings',
        'aria-keyshortcuts': ',',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        title: 'Options & Settings (,)',
      },
      h('span', { class: 'aw-opt-glyph', 'aria-hidden': 'true' }, '\u2699'),
      h('span', {}, 'Options'),
    );

    const dialog = h('dialog', {
      class: 'aw-opt-dialog',
      closedby: 'any',
      'aria-labelledby': titleId,
      hidden: true,
    }) as HTMLDialogElement;

    const syncExpanded = (isOpen: boolean): void => {
      setAttr(triggerBtn, 'aria-expanded', isOpen ? 'true' : 'false');
    };

    const showDialogNow = (handle: HydratedOptionsDialog): void => {
      if (destroyed || !openDesired) return;
      if (!dialog.open) {
        api.exitPointerLock?.();
        api.releaseGameInput?.();
        dialog.hidden = false;
        try {
          if (typeof dialog.showModal === 'function') dialog.showModal();
          else dialog.setAttribute('open', '');
        } catch {
          dialog.setAttribute('open', '');
        }
        syncExpanded(true);
      }
      handle.prepareOpen();
      if (pendingFocus === 'quality' && dialog.open) {
        pendingFocus = undefined;
        handle.showQualityRow();
      }
    };

    const ensureDialog = (): Promise<HydratedOptionsDialog | null> => {
      if (hydrated) return Promise.resolve(hydrated);
      if (!dialogPromise) {
        dialogPromise = import('./dialog.ts').then(
          ({ hydrateOptionsDialog }) => {
            if (destroyed) return null;
            const handle = hydrateOptionsDialog({
              api,
              state,
              el,
              doc,
              win,
              dialog,
              titleId,
              storage,
              hasPersistedOptions,
              toast,
              onRequestClose: () => closeModal(true),
              isDestroyed: () => destroyed,
            });
            hydrated = handle;
            if (pendingChanged.size > 0) {
              handle.render(pendingChanged);
              pendingChanged.clear();
            }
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

    const prewarmDialog = (): void => {
      if (!destroyed) void ensureDialog();
    };

    const openModal = (focusTarget?: string): void => {
      if (destroyed) return;
      openDesired = true;
      if (focusTarget !== undefined) pendingFocus = focusTarget;
      if (hydrated) {
        showDialogNow(hydrated);
        return;
      }
      void ensureDialog().then((handle) => {
        if (handle) showDialogNow(handle);
      });
    };

    const closeModal = (restoreFocus = false): void => {
      openDesired = false;
      pendingFocus = undefined;
      hydrated?.onClosed();
      if (!dialog.open) {
        dialog.hidden = true;
        return;
      }
      try {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      } catch {
        dialog.removeAttribute('open');
      }
      dialog.hidden = true;
      syncExpanded(false);
      if (restoreFocus && !destroyed) {
        try {
          triggerBtn.focus();
        } catch {
          // Ignore focus errors in detached documents.
        }
      }
    };

    const onTriggerClick = (): void => {
      if (dialog.open) closeModal(false);
      else openModal();
    };
    const onDialogClick = (ev: MouseEvent): void => {
      if (ev.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (
        ev.clientX < rect.left ||
        ev.clientX > rect.right ||
        ev.clientY < rect.top ||
        ev.clientY > rect.bottom
      ) {
        closeModal(true);
      }
    };
    const onDialogCancel = (ev: Event): void => {
      ev.preventDefault();
      closeModal(true);
    };
    const onDialogClose = (): void => {
      openDesired = false;
      pendingFocus = undefined;
      hydrated?.onClosed();
      dialog.hidden = true;
      syncExpanded(false);
    };
    const onWindowKeyDown = (ev: KeyboardEvent): void => {
      if (destroyed) return;
      if (shouldCloseOptionsOnEscape(ev, doc, dialog, ownerDoc)) {
        ev.preventDefault();
        ev.stopPropagation?.();
        closeModal(true);
        return;
      }
      if (shouldHandleOptionsHotkey(ev, doc, dialog)) {
        ev.preventDefault();
        if (dialog.open) closeModal(true);
        else openModal();
      }
    };
    const onDialogKeyDown = (ev: KeyboardEvent): void => {
      if (destroyed || ev.isComposing || ev.keyCode === 229) return;
      handleDialogTabTrap(ev, dialog);
    };
    const onOpenEvent = (ev: Event): void => {
      if (destroyed) return;
      const d = (ev as CustomEvent<{ open?: boolean; focus?: string } | undefined>).detail;
      if (d && typeof d.open === 'boolean') {
        if (d.open) openModal(d.focus);
        else closeModal(false);
      } else {
        openModal(d?.focus);
      }
    };
    const onEarlyPerfHudEvent = (ev: Event): void => {
      if (destroyed || hydrated) return;
      const detail = (ev as CustomEvent<Partial<OptionsPerfHudEventDetail> | null>).detail;
      if (!detail || typeof detail !== 'object' || typeof detail.active !== 'boolean') return;
      if (detail.active && detail.source === 'flag') {
        void ensureDialog().then((handle) => handle?.handlePerfHudEvent(detail));
      }
    };

    triggerBtn.addEventListener('pointerenter', prewarmDialog);
    triggerBtn.addEventListener('focus', prewarmDialog);
    triggerBtn.addEventListener('click', onTriggerClick);
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onDialogCancel);
    dialog.addEventListener('close', onDialogClose);
    dialog.addEventListener('keydown', onDialogKeyDown);
    doc.addEventListener(OPTIONS_OPEN_EVENT, onOpenEvent);
    doc.addEventListener(OPTIONS_PERF_HUD_EVENT, onEarlyPerfHudEvent);
    win?.addEventListener('keydown', onWindowKeyDown, true);

    el.append(triggerBtn, dialog);
    if (hasPersistedOptions) void ensureDialog();

    return {
      render(changed) {
        if (destroyed) return;
        if (hydrated) {
          hydrated.render(changed);
          return;
        }
        if (changed.size > 0) {
          for (const key of changed) pendingChanged.add(key);
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        openDesired = false;
        ownerDoc = OPTIONS_NO_ACTIVE_DOC;
        pendingChanged.clear();
        hydrated?.destroy();
        hydrated = null;
        if (dialog.open) closeModal(false);
        triggerBtn.removeEventListener('pointerenter', prewarmDialog);
        triggerBtn.removeEventListener('focus', prewarmDialog);
        triggerBtn.removeEventListener('click', onTriggerClick);
        dialog.removeEventListener('click', onDialogClick);
        dialog.removeEventListener('cancel', onDialogCancel);
        dialog.removeEventListener('close', onDialogClose);
        dialog.removeEventListener('keydown', onDialogKeyDown);
        doc.removeEventListener(OPTIONS_OPEN_EVENT, onOpenEvent);
        doc.removeEventListener(OPTIONS_PERF_HUD_EVENT, onEarlyPerfHudEvent);
        win?.removeEventListener('keydown', onWindowKeyDown, true);
        releaseStyle?.();
        releaseStyle = null;
      },
    };
  },
};

export default optionsPanel;
