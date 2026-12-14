// Safe-DOM before/after wipe comparator modal for Photo Mode "Then and Now" (#5984).
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero continuous second renderer, touch + keyboard +
// reduced-motion + forced-colors accessible, with eager image & listener teardown on exit.

import { formatPostcardClock } from '../postcard/compose.ts';
import { PHOTO_COMPARE_BASE_CSS } from './hud-css.ts';
import type { ComparisonSessionResult } from './then-and-now.ts';

export const PHOTO_COMPARE_STYLE_ID = 'aw-photo-compare-style';

const PHOTO_COMPARE_CLEAN_VIEW_CSS = `
html.aw-clean:not(.aw-photo-hide-hud) .aw-tan-backdrop,
body.aw-clean .aw-tan-backdrop,
.aw-clean:not(.aw-photo-hide-hud) .aw-tan-backdrop,
html:not(.aw-photo-hide-hud):has(.aw-ui.aw-clean) .aw-tan-backdrop {
  display: none;
}
`;

export const PHOTO_COMPARE_CSS = `${PHOTO_COMPARE_BASE_CSS}\n${PHOTO_COMPARE_CLEAN_VIEW_CSS}`;

export interface PhotoCompareUiCallbacks {
  onDelete(id: string): void;
  onClose(): void;
}

export interface PhotoCompareUiHandle {
  readonly open: boolean;
  readonly wipePct: number;
  show(session: ComparisonSessionResult): void;
  setWipePct(pct: number): void;
  toggleThenNow(): number;
  close(): void;
  dispose(): void;
}

const compareStyleRefs = new WeakMap<Document, { el: HTMLStyleElement; refs: number }>();

function acquireCompareStyle(doc: Document): () => void {
  let entry = compareStyleRefs.get(doc);
  if (entry) {
    entry.refs += 1;
  } else {
    const existing =
      typeof doc.getElementById === 'function'
        ? (doc.getElementById(PHOTO_COMPARE_STYLE_ID) as HTMLStyleElement | null)
        : null;
    const styleEl = existing ?? doc.createElement('style');
    if (!existing) {
      if (typeof styleEl.setAttribute === 'function') {
        styleEl.setAttribute('id', PHOTO_COMPARE_STYLE_ID);
      } else {
        (styleEl as { id?: string }).id = PHOTO_COMPARE_STYLE_ID;
      }
      styleEl.textContent = PHOTO_COMPARE_CSS;
      doc.head?.appendChild(styleEl);
    }
    entry = { el: styleEl, refs: 1 };
    compareStyleRefs.set(doc, entry);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = compareStyleRefs.get(doc);
    if (!cur) return;
    cur.refs -= 1;
    if (cur.refs <= 0) {
      compareStyleRefs.delete(doc);
      try {
        cur.el.remove();
      } catch {
        // Ignore style removal errors.
      }
    }
  };
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof node.setAttribute === 'function') node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createPhotoCompareUi(
  doc: Document,
  cb: PhotoCompareUiCallbacks,
): PhotoCompareUiHandle {
  const releaseStyle = acquireCompareStyle(doc);
  let open = false;
  let disposed = false;
  let wipePct = 50;
  let canWipe = false;
  let currentId = '';
  let activeRestore: (() => void) | undefined;
  let dragging = false;

  const backdrop = el(doc, 'div', {
    class: 'aw-tan-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': 'Then and Now viewpoint comparison',
    'data-photo-compare': 'backdrop',
  });
  backdrop.hidden = true;

  const dialog = el(doc, 'div', { class: 'aw-tan-dialog' });
  const head = el(doc, 'div', { class: 'aw-tan-head' });
  const titleEl = el(doc, 'h2', { class: 'aw-tan-title' }, 'Then & Now');
  const metaEl = el(doc, 'span', { class: 'aw-tan-meta' }, '');
  head.append(titleEl, metaEl);

  const noticeEl = el(doc, 'p', {
    class: 'aw-tan-notice',
    role: 'status',
    'aria-live': 'polite',
  });
  noticeEl.hidden = true;

  const stage = el(doc, 'div', { class: 'aw-tan-stage', 'data-photo-compare-stage': '1' });
  const nowImg = el(doc, 'img', {
    class: 'aw-tan-img aw-tan-img--now',
    alt: 'Current view at saved viewpoint',
    'data-compare-layer': 'now',
  }) as HTMLImageElement;
  nowImg.hidden = true;

  const thenImg = el(doc, 'img', {
    class: 'aw-tan-img aw-tan-img--then',
    alt: 'Saved original photograph',
    'data-compare-layer': 'then',
  }) as HTMLImageElement;
  thenImg.hidden = true;

  const thenTag = el(doc, 'span', { class: 'aw-tan-tag aw-tan-tag--then' }, 'Then');
  const nowTag = el(doc, 'span', { class: 'aw-tan-tag aw-tan-tag--now' }, 'Now');
  thenTag.hidden = true;
  nowTag.hidden = true;

  const divider = el(doc, 'div', {
    class: 'aw-tan-divider',
    role: 'slider',
    tabindex: '0',
    'aria-label': 'Comparison divider position',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '50',
    'aria-valuetext': '50% Then, 50% Now',
    'data-compare-divider': '1',
  });
  const handle = el(doc, 'span', { class: 'aw-tan-handle', 'aria-hidden': 'true' }, '50%');
  divider.append(handle);
  divider.hidden = true;

  stage.append(nowImg, thenImg, thenTag, nowTag, divider);

  const controls = el(doc, 'div', { class: 'aw-tan-controls' });
  const leftBtns = el(doc, 'div', { class: 'aw-tan-btn-group' });
  const rightBtns = el(doc, 'div', { class: 'aw-tan-btn-group' });

  const toggleBtn = el(
    doc,
    'button',
    { type: 'button', class: 'aw-tan-btn aw-tan-btn--primary', 'data-compare-toggle': '1' },
    'Show Then (100%)',
  ) as HTMLButtonElement;
  const splitBtn = el(
    doc,
    'button',
    { type: 'button', class: 'aw-tan-btn', 'data-compare-split': '1' },
    '50 / 50 Split',
  ) as HTMLButtonElement;
  leftBtns.append(toggleBtn, splitBtn);

  const deleteBtn = el(
    doc,
    'button',
    { type: 'button', class: 'aw-tan-btn aw-tan-btn--danger', 'data-compare-delete': '1' },
    'Delete',
  ) as HTMLButtonElement;
  const closeBtn = el(
    doc,
    'button',
    { type: 'button', class: 'aw-tan-btn', 'data-compare-close': '1' },
    'Close (Esc)',
  ) as HTMLButtonElement;
  rightBtns.append(deleteBtn, closeBtn);
  controls.append(leftBtns, rightBtns);

  dialog.append(head, noticeEl, stage, controls);
  backdrop.append(dialog);
  doc.body?.appendChild(backdrop);

  const applyWipe = (rawPct: number): number => {
    const pct = Math.max(0, Math.min(100, Math.round(rawPct)));
    wipePct = pct;
    divider.style.left = `${pct}%`;
    handle.textContent = `${pct}%`;
    thenImg.style.clipPath = canWipe ? `inset(0 ${100 - pct}% 0 0)` : 'none';
    if (typeof divider.setAttribute === 'function') {
      divider.setAttribute('aria-valuenow', String(pct));
      divider.setAttribute('aria-valuetext', `${pct}% Then, ${100 - pct}% Now`);
    }
    toggleBtn.textContent = pct >= 50 ? 'Show Now (0%)' : 'Show Then (100%)';
    return pct;
  };

  const toggleThenNow = (): number => {
    if (!canWipe) return wipePct;
    return applyWipe(wipePct >= 50 ? 0 : 100);
  };

  const updatePointerX = (clientX: number): void => {
    if (!canWipe || !Number.isFinite(clientX)) return;
    const rect =
      typeof stage.getBoundingClientRect === 'function'
        ? stage.getBoundingClientRect()
        : { left: 0, width: 100 };
    const width = rect.width > 0 ? rect.width : 100;
    const pct = ((clientX - rect.left) / width) * 100;
    applyWipe(pct);
  };

  const close = (): void => {
    if (!open && !activeRestore) return;
    open = false;
    dragging = false;
    backdrop.hidden = true;
    noticeEl.hidden = true;
    thenImg.src = '';
    nowImg.src = '';
    thenImg.hidden = true;
    nowImg.hidden = true;
    const restore = activeRestore;
    activeRestore = undefined;
    try {
      restore?.();
    } finally {
      cb.onClose();
    }
  };

  const onPointerDown = (e: Event): void => {
    if (!open || !canWipe) return;
    const pe = e as PointerEvent;
    dragging = true;
    if (typeof pe.pointerId === 'number') {
      try {
        (stage as { setPointerCapture?: (id: number) => void }).setPointerCapture?.(pe.pointerId);
      } catch {
        // Ignore synthetic pointer ids in unit tests.
      }
    }
    updatePointerX(pe.clientX);
  };
  const onPointerMove = (e: Event): void => {
    if (!open || !canWipe || !dragging) return;
    updatePointerX((e as PointerEvent).clientX);
  };
  const onPointerUp = (): void => {
    dragging = false;
  };
  const onTouchStart = (e: Event): void => {
    if (!open || !canWipe) return;
    const te = e as TouchEvent;
    const x = te.touches?.[0]?.clientX;
    if (typeof x === 'number') {
      dragging = true;
      updatePointerX(x);
    }
  };
  const onTouchMove = (e: Event): void => {
    if (!open || !canWipe || !dragging) return;
    const te = e as TouchEvent;
    const x = te.touches?.[0]?.clientX;
    if (typeof x === 'number') updatePointerX(x);
  };

  const onDividerKeyDown = (e: Event): void => {
    if (!open) return;
    const ke = e as KeyboardEvent;
    if (ke.code === 'Escape') {
      ke.preventDefault?.();
      ke.stopPropagation?.();
      close();
      return;
    }
    if (!canWipe) return;
    const step = ke.shiftKey ? 1 : 5;
    if (ke.code === 'ArrowLeft') {
      ke.preventDefault?.();
      applyWipe(wipePct - step);
    } else if (ke.code === 'ArrowRight') {
      ke.preventDefault?.();
      applyWipe(wipePct + step);
    } else if (ke.code === 'Home') {
      ke.preventDefault?.();
      applyWipe(0);
    } else if (ke.code === 'End') {
      ke.preventDefault?.();
      applyWipe(100);
    } else if (ke.code === 'Space' || ke.code === 'KeyT') {
      ke.preventDefault?.();
      toggleThenNow();
    }
  };

  const onBackdropClick = (e: Event): void => {
    if (e.target === backdrop) close();
  };
  const onDialogKeyDown = (e: Event): void => {
    if (!open) return;
    const ke = e as KeyboardEvent;
    if (ke.code === 'Escape') {
      ke.preventDefault?.();
      ke.stopPropagation?.();
      close();
      return;
    }
    ke.stopPropagation?.();
  };

  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  stage.addEventListener('touchstart', onTouchStart);
  stage.addEventListener('touchmove', onTouchMove);
  stage.addEventListener('touchend', onPointerUp);
  divider.addEventListener('keydown', onDividerKeyDown);
  backdrop.addEventListener('click', onBackdropClick);
  dialog.addEventListener('keydown', onDialogKeyDown);
  toggleBtn.addEventListener('click', () => toggleThenNow());
  splitBtn.addEventListener('click', () => {
    if (canWipe) applyWipe(50);
  });
  deleteBtn.addEventListener('click', () => {
    const id = currentId;
    close();
    if (id) cb.onDelete(id);
  });
  closeBtn.addEventListener('click', () => close());

  return {
    get open() {
      return open;
    },
    get wipePct() {
      return wipePct;
    },
    show(session: ComparisonSessionResult): void {
      if (disposed) return;
      open = true;
      currentId = session.saved.id;
      activeRestore = session.restoreCamera;
      canWipe = session.status === 'compared' && Boolean(session.afterUrl);

      titleEl.textContent = `Then & Now · ${session.saved.label}`;
      const thenClock = formatPostcardClock(session.saved.dayFraction) || 'saved';
      const kb = Math.max(1, Math.round(session.saved.imageBytes / 1024));
      const driftNote = session.drift ? ` · ${session.drift.posDriftM.toFixed(2)} m drift` : '';
      metaEl.textContent = `${session.saved.ringName} · ${thenClock} · ${session.saved.width}×${session.saved.height} · ${kb} KiB${driftNote}`;

      stage.style.aspectRatio = `${Math.max(1, session.stageWidth)} / ${Math.max(1, session.stageHeight)}`;

      if (canWipe && session.afterUrl) {
        noticeEl.hidden = true;
        noticeEl.textContent = '';
        nowImg.src = session.afterUrl;
        nowImg.hidden = false;
        thenImg.src = session.beforeUrl;
        thenImg.hidden = false;
        thenTag.hidden = false;
        nowTag.hidden = false;
        divider.hidden = false;
        toggleBtn.disabled = false;
        splitBtn.disabled = false;
        applyWipe(50);
      } else {
        noticeEl.textContent = session.message;
        noticeEl.hidden = false;
        nowImg.src = '';
        nowImg.hidden = true;
        thenImg.hidden = !session.beforeUrl;
        thenImg.src = session.beforeUrl || '';
        thenTag.hidden = !session.beforeUrl;
        nowTag.hidden = true;
        divider.hidden = true;
        toggleBtn.disabled = true;
        splitBtn.disabled = true;
        applyWipe(100);
      }

      backdrop.hidden = false;
    },
    setWipePct: applyWipe,
    toggleThenNow,
    close,
    dispose(): void {
      if (disposed) return;
      if (open) close();
      disposed = true;
      stage.removeEventListener('pointerdown', onPointerDown);
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('pointerup', onPointerUp);
      stage.removeEventListener('pointercancel', onPointerUp);
      stage.removeEventListener('touchstart', onTouchStart);
      stage.removeEventListener('touchmove', onTouchMove);
      stage.removeEventListener('touchend', onPointerUp);
      divider.removeEventListener('keydown', onDividerKeyDown);
      backdrop.removeEventListener('click', onBackdropClick);
      dialog.removeEventListener('keydown', onDialogKeyDown);
      try {
        backdrop.remove();
      } catch {
        // Ignore removal errors.
      }
      releaseStyle();
    },
  };
}
