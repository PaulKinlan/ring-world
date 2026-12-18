// Bare-`/` `?` Help Button & lazy Controls Guide Modal (`packages/ui/src/panels/help/panel.ts`,
// Paul's #5323 Item #8 & #5333 Hosted Commit Link).
// Keeps only the `? Help` trigger pill and empty dialog shell in the eager chunk; control-guide
// sections, full dialog CSS, keyboard layout priming, and `/health` hydration load lazily on open (#5374).
import { h, setAttr, uid } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import type { HydratedHelpDialog } from './dialog.ts';
import {
  HELP_OPEN_EVENT,
  HELP_PANEL_ID,
  NO_ACTIVE_DOC,
  shouldCloseHelpOnEscape,
  shouldHandleHelpHotkey,
} from './guards.ts';
import { acquireHelpTriggerStyle } from './trigger-style.ts';

const helpPanel: Panel = {
  id: HELP_PANEL_ID,
  area: 'top-right',
  order: 1,
  mount({ api, el }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    let ownerDoc: unknown = doc;
    let destroyed = false;
    let openDesired = false;
    let hydrated: HydratedHelpDialog | null = null;
    let dialogPromise: Promise<HydratedHelpDialog | null> | null = null;
    let releaseStyle: (() => void) | null = acquireHelpTriggerStyle(doc);

    const titleId = uid('aw-help-title');
    const triggerBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-help-trigger',
        'aria-label': 'Help & Controls',
        'aria-keyshortcuts': '?',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        title: 'Help & Controls (?)',
      },
      h('span', { class: 'aw-help-glyph', 'aria-hidden': 'true' }, '?'),
      h('span', {}, 'Help'),
    );

    const dialog = h(
      'dialog',
      {
        class: 'aw-help-dialog',
        closedby: 'any',
        'aria-labelledby': titleId,
        hidden: true,
      },
      h('h2', { id: titleId, class: 'aw-help-title' }, 'Help & Controls'),
    ) as HTMLDialogElement;

    const syncExpanded = (isOpen: boolean): void => {
      setAttr(triggerBtn, 'aria-expanded', isOpen ? 'true' : 'false');
    };

    const showDialogNow = (handle: HydratedHelpDialog): void => {
      if (destroyed || !openDesired) return;
      handle.prepareOpen();
      if (dialog.open) return;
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
    };

    const ensureDialog = (): Promise<HydratedHelpDialog | null> => {
      if (hydrated) return Promise.resolve(hydrated);
      if (!dialogPromise) {
        dialogPromise = import('./dialog.ts').then(
          ({ hydrateHelpDialog }) => {
            if (destroyed) return null;
            const handle = hydrateHelpDialog({
              api,
              doc,
              win,
              dialog,
              titleId,
              onRequestClose: () => closeModal(true),
              isDestroyed: () => destroyed,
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

    const prewarmDialog = (): void => {
      if (!destroyed) void ensureDialog();
    };

    const openModal = (): void => {
      if (destroyed) return;
      openDesired = true;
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
      dialog.hidden = true;
      syncExpanded(false);
    };
    const onWindowKeyDown = (ev: KeyboardEvent): void => {
      if (destroyed) return;
      if (shouldCloseHelpOnEscape(ev, doc, dialog, ownerDoc)) {
        ev.preventDefault();
        ev.stopPropagation?.();
        closeModal(true);
        return;
      }
      if (shouldHandleHelpHotkey(ev, doc, dialog)) {
        ev.preventDefault();
        if (dialog.open) closeModal(true);
        // The web guide (including its lazy stub) acknowledges synchronously.
        // Standalone overlays and pages without it keep the local Help fallback.
        else if (doc.dispatchEvent(new Event('arcward:open-controls-guide', { cancelable: true })))
          openModal();
      }
    };
    const onOpenEvent = (ev: Event): void => {
      if (destroyed) return;
      const d = (ev as CustomEvent<{ open?: boolean } | undefined>).detail;
      if (d && typeof d === 'object' && !Array.isArray(d) && Object.hasOwn(d, 'open')) {
        if (typeof d.open === 'boolean') {
          if (d.open) openModal();
          else closeModal(false);
          return;
        }
      }
      openModal();
    };

    triggerBtn.addEventListener('pointerenter', prewarmDialog);
    triggerBtn.addEventListener('focus', prewarmDialog);
    triggerBtn.addEventListener('click', onTriggerClick);
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onDialogCancel);
    dialog.addEventListener('close', onDialogClose);
    doc.addEventListener(HELP_OPEN_EVENT, onOpenEvent);
    win?.addEventListener('keydown', onWindowKeyDown, true);

    el.append(triggerBtn, dialog);

    return {
      render() {
        // Static control guide; build metadata hydrated lazily on open.
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        openDesired = false;
        ownerDoc = NO_ACTIVE_DOC;
        hydrated?.destroy();
        hydrated = null;
        if (dialog.open) closeModal(false);
        triggerBtn.removeEventListener('pointerenter', prewarmDialog);
        triggerBtn.removeEventListener('focus', prewarmDialog);
        triggerBtn.removeEventListener('click', onTriggerClick);
        dialog.removeEventListener('click', onDialogClick);
        dialog.removeEventListener('cancel', onDialogCancel);
        dialog.removeEventListener('close', onDialogClose);
        doc.removeEventListener(HELP_OPEN_EVENT, onOpenEvent);
        win?.removeEventListener('keydown', onWindowKeyDown, true);
        releaseStyle?.();
        releaseStyle = null;
      },
    };
  },
};

export default helpPanel;
