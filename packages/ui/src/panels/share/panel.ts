// Share & personal vista bookmarks (07, #301): crisp floating pill that copies a link to the
// current place, view and time, plus a collapsible `localStorage` Saved Vistas drawer (`B`
// shortcut). Heavy Photo/Live handlers, bookmark storage/export, and extended CSS hydrate lazily
// on demand to keep cold-boot `@arcward/ui` lean (#5374).
import { formatAddress } from '@arcward/address';
import { h, uid } from '../../dom.ts';
import type { Panel, UiApi } from '../../types.ts';
import { isEditableTarget } from '../atlas/helpers.ts';
import type { BookmarkStorage } from './bookmarks.ts';
import type { HydratedBookmarksUi } from './bookmarks-ui.ts';
import {
  acquireShareStyle,
  releaseShareStyle,
  SHARE_STYLE_ID,
  upgradeShareStyle,
} from './trigger-style.ts';

export { SHARE_STYLE_ID };

const BOOKMARKS_KEY_LOCAL = 'arcward.vista-bookmarks.v1';

function resolveShareHref(origin: string, path: string): string {
  try {
    const u = new URL(path, origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return path;
    return u.href;
  } catch {
    return path;
  }
}

/** The full share URL for the current state. */
export function shareUrl(origin: string, address: Parameters<typeof formatAddress>[0]): string {
  if (!address || typeof address !== 'object' || Array.isArray(address)) return '/';
  return resolveShareHref(origin, formatAddress(address));
}

function isComposingKey(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

function releaseControlsForOverlay(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) {
      api.exitPointerLock();
    } else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // ignore pointer lock exit failures
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // ignore game input release failures
  }
}

function createSvgIcon(
  doc: Document,
  strokeWidth: string,
  paths: readonly string[],
): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', strokeWidth);
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = doc.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

function resolveStorage(explicit: BookmarkStorage | undefined): BookmarkStorage | null {
  if (explicit) return explicit;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function hasStoredBookmarks(storage: BookmarkStorage | null): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(BOOKMARKS_KEY_LOCAL);
    return typeof raw === 'string' && raw.length > 2;
  } catch {
    return false;
  }
}

const panel: Panel = {
  id: 'share',
  area: 'top-right',
  order: 0,
  mount({ api, state, el, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const getLocation = (): Location | undefined => {
      try {
        return win?.location ?? globalThis.location;
      } catch {
        return undefined;
      }
    };
    const getOrigin = (): string => api.origin ?? getLocation()?.origin ?? '';
    const safeToast = (msg: string) => {
      try {
        toast(msg);
      } catch {
        // ignore toast callback failures
      }
    };
    const storage = resolveStorage(api.storage);
    let destroyed = false;
    let styleAcquired = true;
    acquireShareStyle(doc);

    // Keep Share as the first <button> inside `.aw-p-share`.
    const button = h(
      'button',
      { type: 'button', class: 'aw-share-btn', title: 'Copy a link to this place and time' },
      createSvgIcon(doc, '1.6', [
        'M8 10V2.5',
        'M5 5.2 8 2.2l3 3',
        'M3.5 9.5v3a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-3',
      ]),
      h('span', {}, 'Share'),
    );

    const photoBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-share-btn aw-share-photo',
        'aria-label': 'Capture screenshot and share',
        title: 'Capture a PNG screenshot and share',
      },
      createSvgIcon(doc, '1.5', [
        'M2.5 5.2h2l1.1-1.7h4.8l1.1 1.7h2a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z',
        'M8 11.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8Z',
      ]),
      h('span', { class: 'aw-share-compact-label' }, 'Photo'),
    );

    const liveBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-share-btn aw-share-live',
        'aria-label': 'Share live multiplayer location',
        'aria-pressed': state?.address?.shared ? 'true' : 'false',
        title: 'Activate live /w/ world and share your exact location',
      },
      createSvgIcon(doc, '1.5', [
        'M8 9.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4Z',
        'M5.1 10.9a4.1 4.1 0 0 1 0-5.8',
        'M10.9 5.1a4.1 4.1 0 0 1 0 5.8',
        'M3 13a7.1 7.1 0 0 1 0-10',
        'M13 3a7.1 7.1 0 0 1 0 10',
      ]),
      h('span', { class: 'aw-share-compact-label' }, 'Live'),
    );

    const drawerId = uid('saved-vistas');
    const bmToggleLabel = h('span', {}, 'Saved');
    const bmToggle = h(
      'button',
      {
        type: 'button',
        class: 'aw-share-btn aw-bm-toggle',
        'aria-expanded': 'false',
        'aria-controls': drawerId,
        'aria-keyshortcuts': 'b',
        title: 'Saved vista bookmarks (press B to save current view)',
      },
      bmToggleLabel,
    );

    const bar = h(
      'div',
      { class: 'aw-share-bar' },
      button,
      h('span', { class: 'aw-share-sep' }),
      photoBtn,
      h('span', { class: 'aw-share-sep' }),
      liveBtn,
      h('span', { class: 'aw-share-sep' }),
      bmToggle,
    );

    // Keep the Share link fallback input as the first <input> inside `.aw-p-share`.
    const field = h('input', {
      type: 'text',
      readonly: true,
      class: 'aw-link',
      'aria-label': 'Link to this place and time',
      hidden: true,
    });
    field.addEventListener('blur', () => {
      if (!destroyed) field.hidden = true;
    });
    field.addEventListener('keydown', (e) => {
      if (destroyed || isComposingKey(e) || e.key !== 'Escape') return;
      e.preventDefault();
      field.hidden = true;
      button.focus();
    });

    const copyMdBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-bm-md',
        disabled: true,
        title: 'Copy saved vistas as Markdown links',
      },
      'MD',
    ) as HTMLButtonElement;
    const copyJsonBtn = h(
      'button',
      { type: 'button', class: 'aw-bm-json', disabled: true, title: 'Copy saved vistas as JSON' },
      'JSON',
    ) as HTMLButtonElement;
    const noteInput = h('input', {
      type: 'text',
      class: 'aw-bm-note',
      placeholder: 'Optional label…',
      'aria-label': 'Bookmark label',
    }) as HTMLInputElement;
    const saveBtn = h(
      'button',
      { type: 'button', class: 'aw-bm-save', title: 'Save current vista (B)' },
      'Save',
    ) as HTMLButtonElement;
    const listEl = h('ul', { class: 'aw-bm-list', 'aria-label': 'Saved vistas' });
    const emptyMsg = h(
      'p',
      { class: 'aw-bm-empty' },
      'Press B or Save to bookmark vistas across rings.',
    );

    const drawer = h(
      'div',
      {
        id: drawerId,
        role: 'region',
        'aria-label': 'Saved vistas',
        class: 'aw-bm-drawer',
        hidden: true,
      },
      h(
        'div',
        { class: 'aw-bm-head' },
        h('span', { class: 'aw-bm-title' }, 'Saved vistas'),
        h('div', { class: 'aw-bm-export' }, copyMdBtn, copyJsonBtn),
      ),
      h('div', { class: 'aw-bm-form' }, noteInput, saveBtn),
      emptyMsg,
      listEl,
    );

    let bookmarksUi: HydratedBookmarksUi | null = null;
    let bookmarksPromise: Promise<HydratedBookmarksUi | null> | null = null;
    const ensureBookmarks = (): Promise<HydratedBookmarksUi | null> => {
      if (bookmarksUi) return Promise.resolve(bookmarksUi);
      if (!bookmarksPromise) {
        bookmarksPromise = import('./bookmarks-ui.ts').then(
          ({ hydrateBookmarksUi }) => {
            if (destroyed) return null;
            bookmarksUi = hydrateBookmarksUi({
              api,
              state,
              doc,
              storage,
              getOrigin,
              getLocation,
              safeToast,
              isDestroyed: () => destroyed,
              drawer,
              bmToggleLabel,
              copyMdBtn,
              copyJsonBtn,
              noteInput,
              emptyMsg,
              listEl,
            });
            return bookmarksUi;
          },
          () => {
            bookmarksPromise = null;
            return null;
          },
        );
      }
      return bookmarksPromise;
    };

    let returnDrawerFocusEl: HTMLElement | null = null;
    const canFocus = (node: HTMLElement | null): node is HTMLElement =>
      Boolean(node?.isConnected && typeof node.focus === 'function' && !el.hidden);

    const setDrawerOpen = (open: boolean) => {
      if (destroyed) return;
      const active = doc.activeElement as HTMLElement | null;
      const hadFocusInside = Boolean(active && drawer.contains(active));
      const wasHidden = drawer.hidden;
      if (open && wasHidden) {
        returnDrawerFocusEl =
          active && typeof active.focus === 'function' && active !== doc.body ? active : bmToggle;
        releaseControlsForOverlay(api, doc);
        void ensureBookmarks();
      }
      drawer.hidden = !open;
      bmToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (!open && hadFocusInside) {
        const target = canFocus(returnDrawerFocusEl) ? returnDrawerFocusEl : bmToggle;
        returnDrawerFocusEl = null;
        if (canFocus(target)) target.focus();
      } else if (!open) {
        returnDrawerFocusEl = null;
      }
    };

    const saveCurrentVista = (customLabel?: string) => {
      if (destroyed) return;
      if (bookmarksUi) {
        bookmarksUi.saveCurrentVista(customLabel);
        return;
      }
      void ensureBookmarks().then((ui) => {
        if (ui && !destroyed) ui.saveCurrentVista(customLabel);
      });
    };

    bmToggle.addEventListener('pointerenter', () => {
      if (!destroyed) void ensureBookmarks();
    });
    bmToggle.addEventListener('focus', () => {
      if (!destroyed) void ensureBookmarks();
    });
    bmToggle.addEventListener('click', () => {
      if (destroyed) return;
      setDrawerOpen(Boolean(drawer.hidden));
    });
    saveBtn.addEventListener('click', () => {
      if (destroyed) return;
      saveCurrentVista(noteInput.value);
    });
    noteInput.addEventListener('keydown', (e) => {
      if (destroyed || isComposingKey(e)) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        saveCurrentVista(noteInput.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDrawerOpen(false);
      }
    });
    drawer.addEventListener('keydown', (e) => {
      if (destroyed || isComposingKey(e) || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setDrawerOpen(false);
    });
    copyMdBtn.addEventListener('click', () => {
      if (destroyed) return;
      void ensureBookmarks().then((ui) => ui?.copyExport('md'));
    });
    copyJsonBtn.addEventListener('click', () => {
      if (destroyed) return;
      void ensureBookmarks().then((ui) => ui?.copyExport('json'));
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (destroyed || e.defaultPrevented || isComposingKey(e)) return;
      if (e.code !== 'KeyB' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isEditableTarget(e.target) || isEditableTarget(doc.activeElement)) return;
      if (
        doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') ||
        el.closest('.aw-clean') ||
        doc.documentElement.classList.contains('aw-clean') ||
        doc.body?.classList?.contains('aw-clean')
      ) {
        return;
      }
      // Yield KeyB to ?flags=signal-cairns when the signal cairns panel or flag is active (#974).
      const activeFlags = Array.isArray(state?.address?.flags) ? state.address.flags : [];
      if (
        activeFlags.includes('signal-cairns') ||
        doc.querySelector('[data-panel="cairns"]:not([hidden])')
      ) {
        return;
      }
      e.preventDefault();
      saveCurrentVista();
    };
    doc.addEventListener('keydown', onKeyDown);

    el.append(bar, field, drawer);
    if (hasStoredBookmarks(storage)) void ensureBookmarks();

    const showFallbackLink = (url: string, msg: string) => {
      releaseControlsForOverlay(api, doc);
      field.value = url;
      field.hidden = false;
      try {
        field.focus();
        field.select();
      } catch {
        // ignore focus/selection failures on detached inputs
      }
      safeToast(msg);
    };

    button.addEventListener('click', async () => {
      if (destroyed) return;
      const url = shareUrl(getOrigin(), state.address);
      try {
        await (api.copyText ? api.copyText(url) : navigator.clipboard.writeText(url));
        if (destroyed) return;
        safeToast('Link copied');
        field.hidden = true;
      } catch {
        if (destroyed) return;
        showFallbackLink(url, 'Copy the link from the box');
      }
    });

    let actionsPromise: Promise<typeof import('./actions.ts') | null> | null = null;
    const ensureActions = () => {
      if (!actionsPromise) {
        actionsPromise = import('./actions.ts').catch(() => {
          actionsPromise = null;
          return null;
        });
      }
      return actionsPromise;
    };
    const actionCtx = () => ({
      api,
      state,
      doc,
      win,
      field,
      getOrigin,
      safeToast,
      showFallbackLink,
      isDestroyed: () => destroyed,
    });

    let photoBusy = false;
    photoBtn.addEventListener('pointerenter', () => {
      if (!destroyed) void ensureActions();
    });
    photoBtn.addEventListener('click', async () => {
      if (destroyed || photoBusy) return;
      photoBusy = true;
      photoBtn.disabled = true;
      photoBtn.setAttribute('aria-busy', 'true');
      try {
        const mod = await ensureActions();
        if (mod && !destroyed) await mod.runPhotoShare(actionCtx());
      } finally {
        photoBusy = false;
        if (!destroyed) {
          photoBtn.disabled = false;
          photoBtn.removeAttribute('aria-busy');
        }
      }
    });

    let liveBusy = false;
    liveBtn.addEventListener('pointerenter', () => {
      if (!destroyed) void ensureActions();
    });
    liveBtn.addEventListener('click', async () => {
      if (destroyed || liveBusy) return;
      liveBusy = true;
      liveBtn.disabled = true;
      liveBtn.setAttribute('aria-busy', 'true');
      try {
        const mod = await ensureActions();
        if (mod && !destroyed) await mod.runLiveShare(actionCtx(), liveBtn);
      } finally {
        liveBusy = false;
        if (!destroyed) {
          liveBtn.disabled = false;
          liveBtn.removeAttribute('aria-busy');
        }
      }
    });

    return {
      render(changed) {
        if (destroyed) return;
        if (!changed || changed.size === 0 || changed.has('address')) {
          if (state?.address?.shared) {
            liveBtn.setAttribute('aria-pressed', 'true');
          }
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        returnDrawerFocusEl = null;
        try {
          doc.removeEventListener('keydown', onKeyDown);
        } catch {
          // ignore listener removal failures on detached documents
        }
        if (styleAcquired) {
          styleAcquired = false;
          releaseShareStyle(doc);
        }
      },
    };
  },
};

export { upgradeShareStyle };
export default panel;
