// Share & personal vista bookmarks (07, #301): crisp floating pill that copies a link to the
// current place, view and time, plus a collapsible `localStorage` Saved Vistas drawer (`B`
// shortcut) for jumping back across rings or exporting a Markdown / JSON comparison list.
import { formatAddress } from '@arcward/address';
import { h, setText, uid } from '../../dom.ts';
import type { Panel, UiApi } from '../../types.ts';
import { isEditableTarget } from '../atlas/helpers.ts';
import {
  type BookmarkStorage,
  createBookmark,
  formatBookmarksJson,
  formatBookmarksMarkdown,
  loadBookmarks,
  removeBookmark,
  saveBookmarks,
  upsertBookmark,
  type VistaBookmark,
} from './bookmarks.ts';

/** The full share URL for the current state. */
export function shareUrl(origin: string, address: Parameters<typeof formatAddress>[0]): string {
  return new URL(formatAddress(address), origin).href;
}

export const SHARE_STYLE_ID = 'aw-share-style';

export const SHARE_CSS = `
.aw-panel.aw-p-share[hidden],
html.aw-clean .aw-panel.aw-p-share,
body.aw-clean .aw-panel.aw-p-share,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-share,
.aw-ui.aw-clean .aw-panel.aw-p-share {
  display: none;
}
.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) {
  padding: 0.65em 0.8em;
  border-radius: var(--aw-radius);
}
.aw-p-share .aw-share-bar {
  display: inline-flex;
  align-items: center;
}
.aw-p-share .aw-share-sep {
  width: 1px;
  height: 1.1em;
  background: var(--aw-line);
  flex: none;
}
.aw-panel.aw-p-share:has(.aw-link:not([hidden])) .aw-share-sep,
.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-sep {
  display: none;
}
.aw-panel.aw-p-share:has(.aw-link:not([hidden])) .aw-share-bar,
.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-bar {
  gap: 0.4em;
}
.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn {
  padding: 0.25em 0.65em;
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  background: var(--aw-control-bg);
}
.aw-p-share .aw-bm-drawer {
  margin-top: 0.55em;
  padding-top: 0.5em;
  border-top: 1px solid var(--aw-line);
  width: min(21em, calc(100dvw - 44px));
  max-width: 100%;
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 0.4em;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-p-share .aw-bm-drawer,
:where(body:has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-p-share .aw-bm-drawer,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-p-share .aw-bm-drawer,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-p-share .aw-bm-drawer {
  max-height: calc(100dvh - 328px);
}
.aw-p-share .aw-bm-drawer[hidden] { display: none; }
.aw-p-share .aw-bm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4em;
}
.aw-p-share .aw-bm-title {
  font-size: 0.82em;
  font-weight: 650;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-p-share .aw-bm-export {
  display: inline-flex;
  gap: 0.3em;
}
.aw-p-share .aw-bm-form {
  display: flex;
  gap: 0.35em;
}
.aw-p-share .aw-bm-note {
  flex: 1;
  min-width: 0;
  font: inherit;
  color: var(--aw-text);
  background: rgb(0 0 0 / 0.45);
  border: 1px solid var(--aw-control-line);
  border-radius: var(--aw-control-radius);
  padding: 0.25em 0.5em;
}
.aw-p-share .aw-bm-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 190px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 0.24em;
}
.aw-p-share .aw-bm-item {
  display: flex;
  align-items: center;
  gap: 0.25em;
}
.aw-p-share .aw-bm-jump {
  flex: 1;
  min-width: 0;
  text-align: left;
  padding: 0.26em 0.48em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-p-share .aw-bm-del {
  flex: none;
  min-width: 26px;
  padding: 0.2em 0.45em;
}
.aw-p-share .aw-bm-empty {
  margin: 0;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-p-share button:focus-visible,
.aw-p-share input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-share,
  .aw-p-share * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])),
  .aw-p-share .aw-bm-drawer {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-share button,
  .aw-p-share button:hover:not(:disabled),
  .aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn,
  .aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-share .aw-bm-toggle[aria-expanded="true"],
  .aw-p-share .aw-bm-toggle[aria-expanded="true"]:hover:not(:disabled),
  .aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn.aw-bm-toggle[aria-expanded="true"] {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-share button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-share input.aw-link,
  .aw-p-share input.aw-bm-note {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-p-share input.aw-link::placeholder,
  .aw-p-share input.aw-bm-note::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-p-share button:focus-visible,
  .aw-p-share input:focus-visible {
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
  if (!host || doc.getElementById(SHARE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = SHARE_STYLE_ID;
  style.textContent = SHARE_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(SHARE_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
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

function shareIcon(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of [
    'M8 10V2.5',
    'M5 5.2 8 2.2l3 3',
    'M3.5 9.5v3a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-3',
  ]) {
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

const panel: Panel = {
  id: 'share',
  area: 'top-right',
  order: 0,
  mount({ api, state, el, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const getLocation = () => win?.location ?? globalThis.location;
    const storage = resolveStorage(api.storage);
    let bookmarks: VistaBookmark[] = loadBookmarks(storage);
    let destroyed = false;
    let styleAcquired = true;
    acquireStyle(doc);

    // Keep Share as the first <button> inside `.aw-p-share`.
    const button = h(
      'button',
      { type: 'button', class: 'aw-share-btn', title: 'Copy a link to this place and time' },
      shareIcon(doc),
      h('span', {}, 'Share'),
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
      if (destroyed || e.key !== 'Escape') return;
      e.preventDefault();
      field.hidden = true;
      button.focus();
    });

    const copyMdBtn = h(
      'button',
      { type: 'button', class: 'aw-bm-md', title: 'Copy saved vistas as Markdown links' },
      'MD',
    );
    const copyJsonBtn = h(
      'button',
      { type: 'button', class: 'aw-bm-json', title: 'Copy saved vistas as JSON' },
      'JSON',
    );
    const noteInput = h('input', {
      type: 'text',
      class: 'aw-bm-note',
      placeholder: 'Optional label…',
      'aria-label': 'Bookmark label',
    });
    const saveBtn = h(
      'button',
      { type: 'button', class: 'aw-bm-save', title: 'Save current vista (B)' },
      'Save',
    );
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

    const syncBookmarksUi = () => {
      const n = bookmarks.length;
      const activeEl = doc.activeElement;
      const activeDelIdx =
        activeEl && listEl.contains(activeEl as Node)
          ? [...listEl.querySelectorAll<HTMLButtonElement>('.aw-bm-del')].indexOf(
              activeEl as HTMLButtonElement,
            )
          : -1;
      setText(bmToggleLabel, n > 0 ? `Saved (${n})` : 'Saved');
      copyMdBtn.disabled = n === 0;
      copyJsonBtn.disabled = n === 0;
      emptyMsg.hidden = n > 0;
      listEl.replaceChildren();
      for (const bm of bookmarks) {
        const jumpBtn = h(
          'button',
          {
            type: 'button',
            class: 'aw-bm-jump',
            title: `Jump to ${bm.label} (${bm.path})`,
          },
          bm.label,
        );
        jumpBtn.addEventListener('click', () => {
          if (destroyed) return;
          if (api.navigate) api.navigate(bm.path);
          else getLocation().assign(bm.path);
        });
        const delBtn = h(
          'button',
          {
            type: 'button',
            class: 'aw-bm-del',
            'aria-label': `Remove bookmark ${bm.label}`,
            title: 'Remove bookmark',
          },
          '×',
        );
        delBtn.addEventListener('click', () => {
          if (destroyed) return;
          bookmarks = removeBookmark(bookmarks, bm.id);
          saveBookmarks(storage, bookmarks);
          syncBookmarksUi();
          toast('Bookmark removed');
        });
        listEl.append(h('li', { class: 'aw-bm-item' }, jumpBtn, delBtn));
      }
      if (activeDelIdx >= 0 && !drawer.hidden) {
        const nextDels = [...listEl.querySelectorAll<HTMLButtonElement>('.aw-bm-del')];
        const nextFocus = nextDels[Math.min(activeDelIdx, nextDels.length - 1)];
        if (nextFocus) nextFocus.focus();
        else noteInput.focus();
      }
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
      const entry = createBookmark(state, customLabel);
      bookmarks = upsertBookmark(bookmarks, entry);
      saveBookmarks(storage, bookmarks);
      noteInput.value = '';
      syncBookmarksUi();
      toast(`Saved ${entry.label}`);
    };

    bmToggle.addEventListener('click', () => {
      if (destroyed) return;
      setDrawerOpen(Boolean(drawer.hidden));
    });
    saveBtn.addEventListener('click', () => {
      if (destroyed) return;
      saveCurrentVista(noteInput.value);
    });
    noteInput.addEventListener('keydown', (e) => {
      if (destroyed) return;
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
      if (destroyed || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setDrawerOpen(false);
    });

    const copyExport = async (kind: 'md' | 'json') => {
      if (destroyed || bookmarks.length === 0) return;
      const origin = api.origin ?? getLocation().origin;
      const text =
        kind === 'md'
          ? formatBookmarksMarkdown(origin, bookmarks)
          : formatBookmarksJson(origin, bookmarks);
      try {
        await (api.copyText ? api.copyText(text) : navigator.clipboard.writeText(text));
        if (destroyed) return;
        toast(`Copied ${bookmarks.length} ${kind === 'md' ? 'Markdown' : 'JSON'} vistas`);
      } catch {
        if (destroyed) return;
        toast('Clipboard permission denied');
      }
    };
    copyMdBtn.addEventListener('click', () => {
      void copyExport('md');
    });
    copyJsonBtn.addEventListener('click', () => {
      void copyExport('json');
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (destroyed || e.defaultPrevented) return;
      if (e.code !== 'KeyB' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isEditableTarget(e.target) || isEditableTarget(doc.activeElement)) return;
      if (
        doc.querySelector('dialog[open]') ||
        el.closest('.aw-ui.aw-clean') ||
        doc.documentElement.classList.contains('aw-clean')
      ) {
        return;
      }
      // Yield KeyB to ?flags=signal-cairns when the signal cairns panel or flag is active (#974).
      if (
        state.address.flags.includes('signal-cairns') ||
        doc.querySelector('[data-panel="cairns"]:not([hidden])')
      ) {
        return;
      }
      e.preventDefault();
      saveCurrentVista();
    };
    doc.addEventListener('keydown', onKeyDown);

    el.append(bar, field, drawer);
    syncBookmarksUi();

    button.addEventListener('click', async () => {
      if (destroyed) return;
      const url = shareUrl(api.origin ?? getLocation().origin, state.address);
      try {
        await (api.copyText ? api.copyText(url) : navigator.clipboard.writeText(url));
        if (destroyed) return;
        toast('Link copied');
        field.hidden = true;
      } catch {
        if (destroyed) return;
        // No clipboard permission: release pointer lock/held keys before focusing fallback link.
        releaseControlsForOverlay(api, doc);
        field.value = url;
        field.hidden = false;
        field.focus();
        field.select();
        toast('Copy the link from the box');
      }
    });
    return {
      destroy() {
        if (destroyed) return;
        destroyed = true;
        returnDrawerFocusEl = null;
        doc.removeEventListener('keydown', onKeyDown);
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
