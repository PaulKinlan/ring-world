// Runtime HUD & Bookmark Warp Launcher for `?flags=ring-atlas`:
// - Featured Worlds Gallery (Ringworld, O'Neill Option A & B, Rama, Living Explore, Shared /w/)
// - Personal Waypoint Bookmarks (`localStorage` `arcward.atlas.v1`, cross-tab sync, Copy URL,
//   Delete, validated JSON Export/Import, bounded to 50 entries)
// - Accessible WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant `<dialog>` toggled
//   via collision-free `Alt+Shift+Z`, capture-phase `Escape`, Clean View safe, idempotent `stop()`.
import { absS } from '@arcward/core';
import type { App } from '../app.ts';
import {
  type AtlasPathKind,
  type BookmarkImportResult,
  buildBookmarkShareUrl,
  buildFeaturedWorlds,
  detectAtlasPathKind,
  exportBookmarksJson,
  importBookmarksJson,
  isSafeRelativeAtlasUrl,
  RING_ATLAS_MAX_BOOKMARKS,
  RING_ATLAS_STATUS_EVENT,
  RING_ATLAS_STORAGE_KEY,
  RING_ATLAS_TOGGLE_KEY,
  type RingAtlasBookmark,
  type RingAtlasStatus,
  readStoredBookmarks,
  sanitizeBookmark,
  sanitizeRingSlug,
  shouldToggleRingAtlas,
  writeStoredBookmarks,
} from './types.ts';

const STYLE_ATTR = 'data-aw-ring-atlas-style';

const ATLAS_CSS = `
.aw-atlas-trigger {
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 14;
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: rgba(12, 18, 26, 0.9);
  color: #f8fafc;
  padding: 6px 12px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  min-height: 32px;
}
.aw-atlas-trigger:hover {
  background: rgba(20, 30, 44, 0.96);
  border-color: rgba(186, 230, 253, 0.7);
}
.aw-clean .aw-atlas-trigger,
body:has(.aw-ui.aw-clean) .aw-atlas-trigger {
  display: none;
}
.aw-atlas-trigger:focus-visible,
.aw-atlas-btn:focus-visible,
.aw-atlas-input:focus-visible,
.aw-atlas-textarea:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-atlas-dialog {
  width: min(640px, calc(100vw - 28px));
  max-height: calc(100vh - 48px);
  overflow-y: auto;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #0c121a;
  color: #f1f5f9;
  padding: 16px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
}
.aw-atlas-dialog::backdrop {
  background: rgba(2, 6, 14, 0.68);
}
.aw-atlas-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.aw-atlas-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-atlas-section {
  margin-top: 14px;
}
.aw-atlas-section-title {
  margin: 0 0 8px 0;
  font-size: 13px;
  font-weight: 700;
  color: #e2e8f0;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.aw-atlas-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 8px;
}
.aw-atlas-card {
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.88);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-atlas-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.aw-atlas-card-title {
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-atlas-badge {
  font-size: 11px;
  font-weight: 600;
  color: #bae6fd;
  background: rgba(14, 116, 144, 0.45);
  border: 1px solid rgba(125, 211, 252, 0.45);
  border-radius: 999px;
  padding: 2px 7px;
  white-space: nowrap;
}
.aw-atlas-desc {
  margin: 0;
  font-size: 12px;
  color: #cbd5e1;
  line-height: 1.4;
}
.aw-atlas-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-atlas-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  background: #1e293b;
  color: #f8fafc;
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  min-height: 30px;
}
.aw-atlas-btn:hover {
  background: #334155;
}
.aw-atlas-btn-primary {
  background: #0369a1;
  border-color: #7dd3fc;
}
.aw-atlas-btn-primary:hover {
  background: #0284c7;
}
.aw-atlas-input,
.aw-atlas-textarea {
  background: #0f172a;
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 12px;
  font-family: inherit;
}
.aw-atlas-input {
  flex: 1 1 180px;
  min-height: 30px;
}
.aw-atlas-textarea {
  width: 100%;
  min-height: 64px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  box-sizing: border-box;
}
.aw-atlas-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
}
.aw-atlas-item {
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.72);
  padding: 8px 10px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-atlas-item-meta {
  font-size: 12px;
  color: #cbd5e1;
}
.aw-atlas-status {
  margin-top: 8px;
  min-height: 16px;
  font-size: 12px;
  color: #fde68a;
}
@media (prefers-reduced-motion: reduce) {
  .aw-atlas-trigger,
  .aw-atlas-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-atlas-trigger,
  .aw-atlas-dialog,
  .aw-atlas-card,
  .aw-atlas-btn {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
  }
}
`;

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseStyle(doc);
  }
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = ATLAS_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return () => releaseStyle(doc);
}

function releaseStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already-detached style nodes.
    }
  }
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const Ev = typeof CustomEvent === 'function' ? CustomEvent : null;
    doc.dispatchEvent(Ev ? new Ev(type, { detail }) : ({ type, detail } as unknown as Event));
  } catch {
    // Isolate synthetic document dispatch failures.
  }
}

export interface RingAtlasController {
  readonly open: boolean;
  setOpen(open: boolean): void;
  toggleOpen(): boolean;
  getBookmarks(): RingAtlasBookmark[];
  saveCurrentBookmark(label?: string): RingAtlasBookmark | null;
  deleteBookmark(id: string): boolean;
  exportJson(): string;
  importJson(rawJson: string): BookmarkImportResult;
  status(): RingAtlasStatus;
  stop(): void;
}

export interface AttachRingAtlasOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly pathname?: string;
  readonly origin?: string;
  readonly now?: () => number;
  readonly navigate?: (url: string) => void;
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly mountHud?: boolean;
}

/**
 * Attaches the Arcward World Atlas & Bookmark Warp Launcher (`?flags=ring-atlas`) to `app`.
 */
export function attachRingAtlas(app: App, opts: AttachRingAtlasOptions = {}): RingAtlasController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  const resolvePathname = (): string =>
    typeof opts.pathname === 'string'
      ? opts.pathname
      : typeof win?.location?.pathname === 'string'
        ? win.location.pathname
        : '/r/';

  const resolveOrigin = (): string => {
    if (typeof opts.origin === 'string') return opts.origin;
    try {
      const o = win?.location?.origin;
      return typeof o === 'string' && o !== 'null' ? o : '';
    } catch {
      return '';
    }
  };

  const navigate = (url: string): void => {
    if (!isSafeRelativeAtlasUrl(url)) return;
    if (typeof opts.navigate === 'function') {
      opts.navigate(url);
      return;
    }
    try {
      if (win?.location) win.location.assign(url);
    } catch {
      // Ignore synthetic location navigation errors.
    }
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      if (typeof opts.copyText === 'function') {
        await opts.copyText(text);
        return true;
      }
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.clipboard?.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Clipboard may be blocked in headless or unprivileged contexts.
    }
    return false;
  };

  let stopped = false;
  let dialogOpen = false;
  let ringKey = sanitizeRingSlug(app.spec?.name, 'amber-hollow');
  let pathKind: AtlasPathKind = detectAtlasPathKind(resolvePathname());
  let bookmarks: RingAtlasBookmark[] = readStoredBookmarks(opts.storage);
  let seq = 1;

  let triggerBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let featuredGridEl: HTMLDivElement | null = null;
  let bookmarkListEl: HTMLDivElement | null = null;
  let labelInputEl: HTMLInputElement | null = null;
  let jsonAreaEl: HTMLTextAreaElement | null = null;
  let statusLineEl: HTMLDivElement | null = null;
  let releaseStyle: (() => void) | null = null;

  const getStatus = (): RingAtlasStatus => ({
    active: !stopped,
    open: dialogOpen && !stopped,
    ringKey,
    pathKind,
    bookmarkCount: bookmarks.length,
  });

  const emitStatus = (): void => {
    if (stopped) return;
    dispatchDocEvent(doc, RING_ATLAS_STATUS_EVENT, getStatus());
  };

  const setNotice = (msg: string): void => {
    if (statusLineEl) statusLineEl.textContent = msg;
  };

  const renderFeatured = (): void => {
    if (!doc || !featuredGridEl) return;
    featuredGridEl.replaceChildren();
    const worlds = buildFeaturedWorlds(ringKey);
    for (const w of worlds) {
      const card = doc.createElement('div');
      card.className = 'aw-atlas-card';

      const head = doc.createElement('div');
      head.className = 'aw-atlas-card-head';
      const name = doc.createElement('span');
      name.className = 'aw-atlas-card-title';
      name.textContent = w.title;
      const badge = doc.createElement('span');
      badge.className = 'aw-atlas-badge';
      badge.textContent = w.badge;
      head.appendChild(name);
      head.appendChild(badge);

      const desc = doc.createElement('p');
      desc.className = 'aw-atlas-desc';
      desc.textContent = w.description;

      const actions = doc.createElement('div');
      actions.className = 'aw-atlas-row';
      const launchBtn = doc.createElement('button');
      launchBtn.type = 'button';
      launchBtn.className = 'aw-atlas-btn aw-atlas-btn-primary';
      launchBtn.textContent = 'Launch';
      launchBtn.addEventListener('click', () => {
        navigate(w.url);
      });
      const copyBtn = doc.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'aw-atlas-btn';
      copyBtn.textContent = 'Copy Link';
      copyBtn.addEventListener('click', () => {
        const origin = resolveOrigin();
        const full = origin ? `${origin}${w.url}` : w.url;
        void copyText(full).then((ok) => {
          setNotice(ok ? `Copied link for ${w.title}.` : full);
        });
      });
      actions.appendChild(launchBtn);
      actions.appendChild(copyBtn);

      card.appendChild(head);
      card.appendChild(desc);
      card.appendChild(actions);
      featuredGridEl.appendChild(card);
    }
  };

  const renderBookmarks = (): void => {
    if (triggerBtn) {
      triggerBtn.textContent = `Atlas · ${bookmarks.length} (Alt+Shift+Z)`;
    }
    if (!doc || !bookmarkListEl) return;
    bookmarkListEl.replaceChildren();
    if (bookmarks.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'aw-atlas-item-meta';
      empty.textContent = 'No personal bookmarks yet. Save your current ring view above.';
      bookmarkListEl.appendChild(empty);
      return;
    }

    for (const bm of bookmarks) {
      const row = doc.createElement('div');
      row.className = 'aw-atlas-item';

      const info = doc.createElement('div');
      const title = doc.createElement('div');
      title.className = 'aw-atlas-card-title';
      title.textContent = bm.label;
      const meta = doc.createElement('div');
      meta.className = 'aw-atlas-item-meta';
      meta.textContent = `${bm.pathKind}/${bm.ringKey} · s ${Math.round(bm.s)}m · u ${Math.round(bm.u)}m · h ${Math.round(bm.h)}m`;
      info.appendChild(title);
      info.appendChild(meta);

      const btns = doc.createElement('div');
      btns.className = 'aw-atlas-row';

      const warpBtn = doc.createElement('button');
      warpBtn.type = 'button';
      warpBtn.className = 'aw-atlas-btn aw-atlas-btn-primary';
      warpBtn.textContent = 'Warp';
      warpBtn.addEventListener('click', () => {
        navigate(buildBookmarkShareUrl(bm));
      });

      const copyBtn = doc.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'aw-atlas-btn';
      copyBtn.textContent = 'Copy URL';
      copyBtn.addEventListener('click', () => {
        const shareUrl = buildBookmarkShareUrl(bm, resolveOrigin());
        void copyText(shareUrl).then((ok) => {
          setNotice(ok ? `Copied share URL for "${bm.label}".` : shareUrl);
        });
      });

      const delBtn = doc.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'aw-atlas-btn';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => {
        deleteBookmark(bm.id);
      });

      btns.appendChild(warpBtn);
      btns.appendChild(copyBtn);
      btns.appendChild(delBtn);

      row.appendChild(info);
      row.appendChild(btns);
      bookmarkListEl.appendChild(row);
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const want = Boolean(next);
    if (want === dialogOpen) return;
    dialogOpen = want;
    if (triggerBtn) triggerBtn.setAttribute('aria-expanded', String(dialogOpen));
    if (dialogEl) {
      if (dialogOpen) {
        safeCall(() => app.exitPointerLock?.());
        try {
          if (typeof dialogEl.showModal === 'function' && !dialogEl.open) {
            dialogEl.showModal();
          } else {
            dialogEl.setAttribute('open', '');
          }
        } catch {
          dialogEl.setAttribute('open', '');
        }
      } else {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) {
            dialogEl.close();
          } else {
            dialogEl.removeAttribute('open');
          }
        } catch {
          dialogEl.removeAttribute('open');
        }
        triggerBtn?.focus?.();
      }
    }
    emitStatus();
  };

  const toggleOpen = (): boolean => {
    setOpen(!dialogOpen);
    return dialogOpen;
  };

  const saveCurrentBookmark = (label?: string): RingAtlasBookmark | null => {
    if (stopped) return null;
    const live = app.readLiveView?.();
    const pos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const look = live?.look ?? [0, 0];
    const clean = sanitizeBookmark({
      id: `bm-${now().toString(36)}-${seq++}`,
      ringKey,
      pathKind,
      s: absS(pos),
      u: pos.u,
      h: pos.h,
      yaw: look[0],
      pitch: look[1],
      label: label ?? labelInputEl?.value ?? '',
      createdAt: now(),
    });
    if (!clean) return null;
    bookmarks = [clean, ...bookmarks].slice(0, RING_ATLAS_MAX_BOOKMARKS);
    writeStoredBookmarks(bookmarks, opts.storage);
    if (labelInputEl) labelInputEl.value = '';
    renderBookmarks();
    setNotice(`Saved bookmark "${clean.label}".`);
    emitStatus();
    return clean;
  };

  const deleteBookmark = (id: string): boolean => {
    if (stopped) return false;
    const prevLen = bookmarks.length;
    bookmarks = bookmarks.filter((b) => b.id !== id);
    if (bookmarks.length === prevLen) return false;
    writeStoredBookmarks(bookmarks, opts.storage);
    renderBookmarks();
    setNotice('Bookmark removed.');
    emitStatus();
    return true;
  };

  const exportJson = (): string => exportBookmarksJson(bookmarks);

  const importJson = (rawJson: string): BookmarkImportResult => {
    const res = importBookmarksJson(rawJson, bookmarks);
    if (res.ok) {
      bookmarks = res.bookmarks;
      writeStoredBookmarks(bookmarks, opts.storage);
      renderBookmarks();
      setNotice(`Imported ${res.added} bookmark${res.added === 1 ? '' : 's'}.`);
      emitStatus();
    } else {
      setNotice(res.error);
    }
    return res;
  };

  const onDialogKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.code === 'Escape') {
      keyEv.preventDefault?.();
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
    if (ev.target === dialogEl && dialogOpen) {
      setOpen(false);
    }
  };

  const onDialogCancel = (ev: Event): void => {
    ev.preventDefault?.();
    setOpen(false);
  };

  const onDialogClose = (): void => {
    if (stopped || !dialogOpen) return;
    dialogOpen = false;
    if (triggerBtn) triggerBtn.setAttribute('aria-expanded', 'false');
    safeCall(() => triggerBtn?.focus?.());
    emitStatus();
  };

  const shouldMountHud =
    opts.mountHud !== false && doc !== null && typeof doc.createElement === 'function';
  if (shouldMountHud && doc) {
    releaseStyle = acquireStyle(doc);

    triggerBtn = doc.createElement('button');
    triggerBtn.type = 'button';
    triggerBtn.className = 'aw-atlas-trigger';
    triggerBtn.setAttribute('data-panel', 'ring-atlas');
    triggerBtn.setAttribute('aria-haspopup', 'dialog');
    triggerBtn.setAttribute('aria-expanded', 'false');
    triggerBtn.addEventListener('click', () => {
      toggleOpen();
    });

    dialogEl = doc.createElement('dialog');
    dialogEl.className = 'aw-atlas-dialog';
    dialogEl.setAttribute('aria-label', 'Arcward World Atlas');

    const head = doc.createElement('div');
    head.className = 'aw-atlas-head';
    const title = doc.createElement('h2');
    title.className = 'aw-atlas-title';
    title.textContent = 'Arcward World Atlas & Bookmarks';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-atlas-btn';
    closeBtn.textContent = 'Close';
    closeBtn.setAttribute('aria-label', 'Close Arcward World Atlas');
    closeBtn.addEventListener('click', () => setOpen(false));
    head.appendChild(title);
    head.appendChild(closeBtn);

    const featSec = doc.createElement('section');
    featSec.className = 'aw-atlas-section';
    const featTitle = doc.createElement('h3');
    featTitle.className = 'aw-atlas-section-title';
    featTitle.textContent = 'Featured Worlds';
    featuredGridEl = doc.createElement('div');
    featuredGridEl.className = 'aw-atlas-grid';
    featSec.appendChild(featTitle);
    featSec.appendChild(featuredGridEl);

    const bmSec = doc.createElement('section');
    bmSec.className = 'aw-atlas-section';
    const bmTitle = doc.createElement('h3');
    bmTitle.className = 'aw-atlas-section-title';
    bmTitle.textContent = `Personal Bookmarks (max ${RING_ATLAS_MAX_BOOKMARKS})`;

    const saveRow = doc.createElement('div');
    saveRow.className = 'aw-atlas-row';
    labelInputEl = doc.createElement('input');
    labelInputEl.type = 'text';
    labelInputEl.className = 'aw-atlas-input';
    labelInputEl.placeholder = 'Bookmark label (e.g. Dawn Overlook)';
    labelInputEl.setAttribute('aria-label', 'Bookmark label');
    const saveBtn = doc.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'aw-atlas-btn aw-atlas-btn-primary';
    saveBtn.textContent = 'Save Current View';
    saveBtn.addEventListener('click', () => {
      saveCurrentBookmark();
    });
    saveRow.appendChild(labelInputEl);
    saveRow.appendChild(saveBtn);

    bookmarkListEl = doc.createElement('div');
    bookmarkListEl.className = 'aw-atlas-list';

    const ioSec = doc.createElement('section');
    ioSec.className = 'aw-atlas-section';
    const ioTitle = doc.createElement('h3');
    ioTitle.className = 'aw-atlas-section-title';
    ioTitle.textContent = 'Export / Import JSON';
    jsonAreaEl = doc.createElement('textarea');
    jsonAreaEl.className = 'aw-atlas-textarea';
    jsonAreaEl.setAttribute('aria-label', 'Bookmarks JSON');
    jsonAreaEl.placeholder = 'Exported JSON appears here, or paste JSON to import...';

    const ioBtns = doc.createElement('div');
    ioBtns.className = 'aw-atlas-row';
    const expBtn = doc.createElement('button');
    expBtn.type = 'button';
    expBtn.className = 'aw-atlas-btn';
    expBtn.textContent = 'Export JSON';
    expBtn.addEventListener('click', () => {
      const payload = exportJson();
      if (jsonAreaEl) jsonAreaEl.value = payload;
      void copyText(payload).then((ok) => {
        setNotice(ok ? 'Exported & copied bookmarks JSON.' : 'Exported bookmarks JSON below.');
      });
    });
    const impBtn = doc.createElement('button');
    impBtn.type = 'button';
    impBtn.className = 'aw-atlas-btn';
    impBtn.textContent = 'Import JSON';
    impBtn.addEventListener('click', () => {
      importJson(jsonAreaEl?.value ?? '');
    });
    ioBtns.appendChild(expBtn);
    ioBtns.appendChild(impBtn);
    ioSec.appendChild(ioTitle);
    ioSec.appendChild(jsonAreaEl);
    ioSec.appendChild(ioBtns);

    statusLineEl = doc.createElement('div');
    statusLineEl.className = 'aw-atlas-status';
    statusLineEl.setAttribute('aria-live', 'polite');

    bmSec.appendChild(bmTitle);
    bmSec.appendChild(saveRow);
    bmSec.appendChild(bookmarkListEl);

    dialogEl.appendChild(head);
    dialogEl.appendChild(featSec);
    dialogEl.appendChild(bmSec);
    dialogEl.appendChild(ioSec);
    dialogEl.appendChild(statusLineEl);

    dialogEl.addEventListener('keydown', onDialogKeyDown);
    dialogEl.addEventListener('click', onDialogClick);
    dialogEl.addEventListener('cancel', onDialogCancel);
    dialogEl.addEventListener('close', onDialogClose);

    const mountTarget = doc.body ?? doc.documentElement;
    mountTarget?.appendChild(triggerBtn);
    mountTarget?.appendChild(dialogEl);
    renderFeatured();
    renderBookmarks();
  }

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if (keyEv.code === 'Escape' && dialogOpen) {
      keyEv.preventDefault?.();
      setOpen(false);
      return;
    }
    if (!shouldToggleRingAtlas(keyEv, doc, dialogEl)) return;
    keyEv.preventDefault?.();
    toggleOpen();
  };
  // Capture phase ensures Escape closes the dialog before packages/input/capture.ts intercepts it.
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const onStorage = (ev: Event): void => {
    if (stopped) return;
    const se = ev as StorageEvent;
    if (se.key !== null && se.key !== RING_ATLAS_STORAGE_KEY) return;
    bookmarks = readStoredBookmarks(opts.storage);
    renderBookmarks();
    emitStatus();
  };
  win?.addEventListener?.('storage', onStorage);

  const offRing = app.onRingChange?.((next) => {
    if (stopped) return;
    ringKey = sanitizeRingSlug(next.spec?.name, ringKey);
    pathKind = detectAtlasPathKind(resolvePathname());
    renderFeatured();
    emitStatus();
  });

  emitStatus();

  return {
    get open(): boolean {
      return dialogOpen && !stopped;
    },
    setOpen,
    toggleOpen,
    getBookmarks: () => [...bookmarks],
    saveCurrentBookmark,
    deleteBookmark,
    exportJson,
    importJson,
    status: getStatus,
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (dialogOpen && dialogEl) {
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) dialogEl.close();
          else dialogEl.removeAttribute('open');
        } catch {
          // Ignore close errors during teardown.
        }
      }
      dialogOpen = false;
      safeCall(offRing);
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => win?.removeEventListener?.('storage', onStorage));
      safeCall(() => dialogEl?.removeEventListener?.('keydown', onDialogKeyDown));
      safeCall(() => dialogEl?.removeEventListener?.('click', onDialogClick));
      safeCall(() => dialogEl?.removeEventListener?.('cancel', onDialogCancel));
      safeCall(() => dialogEl?.removeEventListener?.('close', onDialogClose));
      safeCall(() => triggerBtn?.remove?.());
      safeCall(() => dialogEl?.remove?.());
      triggerBtn = null;
      dialogEl = null;
      featuredGridEl = null;
      bookmarkListEl = null;
      labelInputEl = null;
      jsonAreaEl = null;
      statusLineEl = null;
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
