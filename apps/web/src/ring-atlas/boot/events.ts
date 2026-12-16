// Dialog, keyboard, custom-event, and cross-tab storage bindings for `?flags=ring-atlas` (`#6926`).
import {
  isAtlasCleanView,
  RING_ATLAS_STORAGE_KEY,
  RING_ATLAS_TOGGLE_KEY,
  shouldCloseRingAtlasOnEscape,
  shouldToggleRingAtlas,
} from '../types.ts';
import type { AtlasDomRefs } from './types.ts';
import { safeCall } from './utils.ts';

interface BindAtlasEventsParams {
  readonly doc: Document | null;
  readonly win: Window | null;
  readonly storageOption: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
  readonly getRefs: () => AtlasDomRefs;
  readonly isStopped: () => boolean;
  readonly isOpen: () => boolean;
  readonly setOpen: (open: boolean) => void;
  readonly toggleOpen: () => boolean;
  readonly onExternalClose: () => void;
  readonly onStorageSync: () => void;
}

/**
 * Registers capture-phase keyboard, dialog, custom-event, and storage listeners and returns a
 * single idempotent teardown callback.
 */
export function bindAtlasEvents(params: BindAtlasEventsParams): () => void {
  const {
    doc,
    win,
    storageOption,
    getRefs,
    isStopped,
    isOpen,
    setOpen,
    toggleOpen,
    onExternalClose,
    onStorageSync,
  } = params;

  const onDialogKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    const refs = getRefs();
    if (keyEv.code === 'Escape' || keyEv.key === 'Escape') {
      if (!shouldCloseRingAtlasOnEscape(keyEv, doc, refs.dialogEl)) return;
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      setOpen(false);
      return;
    }
    const isToggle =
      keyEv.code === RING_ATLAS_TOGGLE_KEY &&
      Boolean(keyEv.altKey) &&
      Boolean(keyEv.shiftKey) &&
      !keyEv.ctrlKey &&
      !keyEv.metaKey;
    if (isToggle) return;
    keyEv.stopPropagation?.();
  };

  const onDialogClick = (ev: Event): void => {
    const refs = getRefs();
    if (ev.target === refs.dialogEl && isOpen()) {
      setOpen(false);
    }
  };

  const onDialogCancel = (ev: Event): void => {
    ev.preventDefault?.();
    setOpen(false);
  };

  const onDialogClose = (): void => {
    const refs = getRefs();
    if (isStopped() || !isOpen() || refs.dialogEl?.open) return;
    onExternalClose();
    if (refs.triggerBtn) refs.triggerBtn.setAttribute('aria-expanded', 'false');
    if (!isAtlasCleanView(doc) && refs.triggerBtn && refs.triggerBtn.isConnected !== false) {
      safeCall(() => refs.triggerBtn?.focus?.());
    }
  };

  const onWindowKeyDown = (ev: Event): void => {
    if (isStopped()) return;
    const keyEv = ev as KeyboardEvent;
    const refs = getRefs();
    if ((keyEv.code === 'Escape' || keyEv.key === 'Escape') && isOpen()) {
      if (!shouldCloseRingAtlasOnEscape(keyEv, doc, refs.dialogEl)) return;
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      setOpen(false);
      return;
    }
    if (!shouldToggleRingAtlas(keyEv, doc, refs.dialogEl)) return;
    keyEv.preventDefault?.();
    toggleOpen();
  };

  const onOpenAtlas = (ev: Event): void => {
    if (isStopped()) return;
    ev.preventDefault?.();
    toggleOpen();
  };

  const onStorage = (ev: Event): void => {
    if (isStopped()) return;
    const se = ev as StorageEvent;
    let targetStorage = storageOption;
    if (targetStorage === undefined) {
      try {
        targetStorage = win?.localStorage ?? null;
      } catch {
        targetStorage = null;
      }
    }
    if (se.storageArea != null && targetStorage != null && se.storageArea !== targetStorage) return;
    if (se.key !== null && se.key !== RING_ATLAS_STORAGE_KEY) return;
    onStorageSync();
  };

  const dialogEl = getRefs().dialogEl;
  dialogEl?.addEventListener('keydown', onDialogKeyDown);
  dialogEl?.addEventListener('click', onDialogClick);
  dialogEl?.addEventListener('cancel', onDialogCancel);
  dialogEl?.addEventListener('close', onDialogClose);

  // Capture phase ensures Escape closes the dialog before packages/input/capture.ts intercepts it.
  safeCall(() => win?.addEventListener?.('keydown', onWindowKeyDown, true));
  safeCall(() => doc?.addEventListener?.('arcward:open-ring-atlas', onOpenAtlas));
  safeCall(() => win?.addEventListener?.('storage', onStorage));

  return () => {
    safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
    safeCall(() => doc?.removeEventListener?.('arcward:open-ring-atlas', onOpenAtlas));
    safeCall(() => win?.removeEventListener?.('storage', onStorage));
    safeCall(() => dialogEl?.removeEventListener?.('keydown', onDialogKeyDown));
    safeCall(() => dialogEl?.removeEventListener?.('click', onDialogClick));
    safeCall(() => dialogEl?.removeEventListener?.('cancel', onDialogCancel));
    safeCall(() => dialogEl?.removeEventListener?.('close', onDialogClose));
  };
}
