// Lazy Saved Vistas bookmark list, storage, and Markdown/JSON export hydration for `panels/share` (#301, #5374).
import { h, setText } from '../../dom.ts';
import type { UiApi, UiState } from '../../types.ts';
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
import { SHARE_CSS } from './css.ts';
import { upgradeShareStyle } from './trigger-style.ts';

interface BookmarksUiOpts {
  readonly api: UiApi;
  readonly state: UiState;
  readonly doc: Document;
  readonly storage: BookmarkStorage | null;
  readonly getOrigin: () => string;
  readonly getLocation: () => Location | undefined;
  readonly safeToast: (msg: string) => void;
  readonly isDestroyed: () => boolean;
  readonly drawer: HTMLElement;
  readonly bmToggleLabel: HTMLElement;
  readonly copyMdBtn: HTMLButtonElement;
  readonly copyJsonBtn: HTMLButtonElement;
  readonly noteInput: HTMLInputElement;
  readonly emptyMsg: HTMLElement;
  readonly listEl: HTMLElement;
}

export interface HydratedBookmarksUi {
  saveCurrentVista(customLabel?: string): void;
  copyExport(kind: 'md' | 'json'): Promise<void>;
  sync(): void;
}

/** Hydrates bookmark storage, list rendering, and Markdown/JSON export lazily on first use. */
export function hydrateBookmarksUi(opts: BookmarksUiOpts): HydratedBookmarksUi {
  const {
    api,
    state,
    doc,
    storage,
    getOrigin,
    getLocation,
    safeToast,
    isDestroyed,
    drawer,
    bmToggleLabel,
    copyMdBtn,
    copyJsonBtn,
    noteInput,
    emptyMsg,
    listEl,
  } = opts;
  upgradeShareStyle(doc, SHARE_CSS);
  let bookmarks: VistaBookmark[] = loadBookmarks(storage);

  const sync = () => {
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
        if (isDestroyed()) return;
        try {
          if (api.navigate) api.navigate(bm.path);
          else getLocation()?.assign(bm.path);
        } catch {
          // ignore navigation host failures
        }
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
        if (isDestroyed()) return;
        bookmarks = removeBookmark(bookmarks, bm.id);
        saveBookmarks(storage, bookmarks);
        sync();
        safeToast('Bookmark removed');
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

  const saveCurrentVista = (customLabel?: string) => {
    if (isDestroyed()) return;
    const entry = createBookmark(state, customLabel);
    bookmarks = upsertBookmark(bookmarks, entry);
    saveBookmarks(storage, bookmarks);
    noteInput.value = '';
    sync();
    safeToast(`Saved ${entry.label}`);
  };

  const copyExport = async (kind: 'md' | 'json') => {
    if (isDestroyed() || bookmarks.length === 0) return;
    const origin = getOrigin();
    const text =
      kind === 'md'
        ? formatBookmarksMarkdown(origin, bookmarks)
        : formatBookmarksJson(origin, bookmarks);
    try {
      await (api.copyText ? api.copyText(text) : navigator.clipboard.writeText(text));
      if (isDestroyed()) return;
      safeToast(`Copied ${bookmarks.length} ${kind === 'md' ? 'Markdown' : 'JSON'} vistas`);
    } catch {
      if (isDestroyed()) return;
      safeToast('Clipboard permission denied');
    }
  };

  sync();
  return { saveCurrentVista, copyExport, sync };
}
