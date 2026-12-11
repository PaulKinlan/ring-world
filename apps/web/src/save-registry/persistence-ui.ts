// Options dialog storage persistence status + prompt trigger and postcard save listener (#4858).
// Observes `dialog.aw-opt-dialog` (both `@arcward/ui` Options `.aw-opt-grid` and
// `#aw-options-drawer-dialog`) so it stays decoupled from options-drawer and world-file.
import {
  checkStoragePersistence,
  getStoragePersistenceSnapshot,
  requestPersistentStorage,
  requestPersistentStorageOnce,
  type StoragePersistenceController,
  type StoragePersistenceSnapshot,
  subscribeStoragePersistence,
} from './persistence.ts';

export const OPTIONS_DIALOG_SELECTOR = 'dialog.aw-opt-dialog';
export const STORAGE_PERSISTENCE_SECTION_ATTR = 'data-opt-section';
export const STORAGE_PERSISTENCE_SECTION_VALUE = 'storage-persistence';
export const STORAGE_PERSISTENCE_STYLE_ID = 'aw-storage-persistence-style';

export const STORAGE_PERSISTENCE_CSS = `
section[data-opt-section="storage-persistence"] .aw-storage-persistence-copy {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: #cbd5e1;
}
section[data-opt-section="storage-persistence"] .aw-storage-persistence-copy[data-tone="good"] {
  color: #a7f3c0;
}
section[data-opt-section="storage-persistence"] .aw-storage-persistence-copy[data-tone="warn"] {
  color: #fde68a;
}
section[data-opt-section="storage-persistence"] .aw-storage-persistence-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
@media (forced-colors: active) {
  section[data-opt-section="storage-persistence"] .aw-storage-persistence-copy,
  section[data-opt-section="storage-persistence"] .aw-storage-persistence-copy[data-tone="good"],
  section[data-opt-section="storage-persistence"] .aw-storage-persistence-copy[data-tone="warn"] {
    color: CanvasText;
  }
  section[data-opt-section="storage-persistence"] .aw-opt-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const STYLE_REFS = new WeakMap<Document, { style: HTMLStyleElement; refs: number }>();

function acquirePersistenceStyle(doc: Document): () => void {
  const existingEntry = STYLE_REFS.get(doc);
  if (existingEntry) {
    existingEntry.refs += 1;
    return () => releasePersistenceStyle(doc);
  }
  const existing = doc.getElementById?.(STORAGE_PERSISTENCE_STYLE_ID) as HTMLStyleElement | null;
  const style = existing ?? doc.createElement('style');
  if (!existing) {
    style.id = STORAGE_PERSISTENCE_STYLE_ID;
    style.textContent = STORAGE_PERSISTENCE_CSS;
    doc.head?.appendChild(style);
  }
  STYLE_REFS.set(doc, { style, refs: 1 });
  return () => releasePersistenceStyle(doc);
}

function releasePersistenceStyle(doc: Document): void {
  const entry = STYLE_REFS.get(doc);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs <= 0) {
    STYLE_REFS.delete(doc);
    entry.style.remove?.();
  }
}

export interface StoragePersistenceViewState {
  readonly statusText: string;
  readonly tone: 'plain' | 'good' | 'warn';
  readonly showAskButton: boolean;
}

export function formatStoragePersistenceView(
  snapshot: StoragePersistenceSnapshot,
): StoragePersistenceViewState {
  if (snapshot.status === 'granted') {
    return {
      statusText: 'Protected: your browser agreed not to evict local saves.',
      tone: 'good',
      showAskButton: false,
    };
  }
  if (snapshot.status === 'denied') {
    return {
      statusText:
        'Not protected yet: browser kept local saves evictable. You can ask again or export a world file.',
      tone: 'warn',
      showAskButton: true,
    };
  }
  if (snapshot.status === 'unsupported') {
    return {
      statusText: 'Persistent storage requests are not supported in this browser.',
      tone: 'plain',
      showAskButton: false,
    };
  }
  if (snapshot.status === 'not-persisted') {
    return {
      statusText:
        'Standard browser storage: saves are kept locally, though idle data can still be cleared under space pressure.',
      tone: 'plain',
      showAskButton: true,
    };
  }
  return {
    statusText: 'Checking browser storage protection…',
    tone: 'plain',
    showAskButton: false,
  };
}

export interface StoragePersistenceSectionOptions {
  readonly doc?: Document;
  readonly host: HTMLElement;
  readonly insertBefore?: Node | null;
  readonly controller?: StoragePersistenceController;
}

export interface StoragePersistenceSectionHandle {
  readonly section: HTMLElement;
  sync(snapshot?: StoragePersistenceSnapshot): void;
  stop(): void;
}

export function mountStoragePersistenceSection(
  opts: StoragePersistenceSectionOptions,
): StoragePersistenceSectionHandle {
  const doc = opts.doc ?? opts.host.ownerDocument;
  const ctrl = opts.controller;
  const getSnap = () => (ctrl ? ctrl.getSnapshot() : getStoragePersistenceSnapshot());
  const runCheck = () => (ctrl ? ctrl.check() : checkStoragePersistence());
  const runRequest = () =>
    ctrl ? ctrl.request('options', 'manual') : requestPersistentStorage('options');
  const subscribe = (fn: (s: StoragePersistenceSnapshot) => void) =>
    ctrl ? ctrl.subscribe(fn) : subscribeStoragePersistence(fn);

  const releaseStyle = doc ? acquirePersistenceStyle(doc) : () => {};

  const section = doc.createElement('section');
  section.className = 'aw-opt-section aw-opt-section-wide';
  section.setAttribute(STORAGE_PERSISTENCE_SECTION_ATTR, STORAGE_PERSISTENCE_SECTION_VALUE);

  const title = doc.createElement('h3');
  title.className = 'aw-opt-section-title';
  title.textContent = 'Browser Storage';

  const statusEl = doc.createElement('p');
  statusEl.className = 'aw-opt-hint aw-storage-persistence-copy';
  statusEl.setAttribute('data-storage-persistence-status', '');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const askBtn = doc.createElement('button');
  askBtn.type = 'button';
  askBtn.className = 'aw-opt-btn';
  askBtn.setAttribute('data-storage-persistence-ask', '');
  askBtn.textContent = 'Ask browser to keep saves';

  const actions = doc.createElement('div');
  actions.className = 'aw-opt-row aw-storage-persistence-actions';
  actions.appendChild(askBtn);

  section.append(title, statusEl, actions);

  if (opts.insertBefore && opts.insertBefore.parentNode === opts.host) {
    opts.host.insertBefore(section, opts.insertBefore);
  } else {
    opts.host.appendChild(section);
  }

  let busy = false;
  let stopped = false;

  const sync = (snap: StoragePersistenceSnapshot = getSnap()): void => {
    if (stopped) return;
    const view = formatStoragePersistenceView(snap);
    statusEl.textContent = view.statusText;
    statusEl.dataset.tone = view.tone;
    askBtn.hidden = !view.showAskButton;
    actions.hidden = !view.showAskButton;
    askBtn.disabled = busy;
    askBtn.textContent = busy ? 'Asking browser…' : 'Ask browser to keep saves';
  };

  const onAskClick = (): void => {
    if (stopped || busy) return;
    busy = true;
    sync();
    void runRequest().finally(() => {
      busy = false;
      sync();
    });
  };
  askBtn.addEventListener('click', onAskClick);

  const unsubscribe = subscribe((next) => {
    sync(next);
  });

  sync();
  void runCheck();

  return {
    section,
    sync,
    stop() {
      if (stopped) return;
      stopped = true;
      askBtn.removeEventListener('click', onAskClick);
      unsubscribe();
      section.remove?.();
      releaseStyle();
    },
  };
}

export interface StoragePersistenceOptionsBootOptions {
  readonly doc?: Document;
  readonly win?: Window | EventTarget | null;
  readonly controller?: StoragePersistenceController;
}

/**
 * Attaches the Browser Storage persistence status + ask control inside any Options dialog
 * (`dialog.aw-opt-dialog`) present now or added later, and listens for postcard capture
 * events (`arcward:postcard`) so first postcard capture triggers persistence once too.
 */
export function attachStoragePersistenceOptions(
  opts: StoragePersistenceOptionsBootOptions = {},
): () => void {
  const doc = opts.doc ?? (typeof document === 'undefined' ? null : document);
  const win = opts.win === undefined ? (typeof window === 'undefined' ? null : window) : opts.win;
  const ctrl = opts.controller;
  const runCheck = () => (ctrl ? ctrl.check() : checkStoragePersistence());
  const runOnce = (reason: 'postcard') =>
    ctrl ? ctrl.requestOnce(reason) : requestPersistentStorageOnce(reason);

  const mounted = new WeakMap<Element, StoragePersistenceSectionHandle>();
  const handles = new Set<StoragePersistenceSectionHandle>();
  const dialogObservers = new Set<MutationObserver>();
  let bodyObserver: MutationObserver | undefined;
  let stopped = false;

  const tryMountDialog = (dialog: Element): void => {
    if (stopped || mounted.has(dialog)) return;
    const existing = dialog.querySelector?.(
      `[${STORAGE_PERSISTENCE_SECTION_ATTR}="${STORAGE_PERSISTENCE_SECTION_VALUE}"]`,
    );
    if (existing) return;
    const grid = dialog.querySelector?.('.aw-opt-grid') as HTMLElement | null;
    const statusFooter = dialog.querySelector?.(':scope > .aw-opt-status') ?? null;
    const host = grid ?? (dialog as HTMLElement);
    const handle = mountStoragePersistenceSection({
      doc: doc ?? undefined,
      host,
      insertBefore: grid ? null : statusFooter,
      controller: ctrl,
    });
    mounted.set(dialog, handle);
    handles.add(handle);

    if (typeof MutationObserver === 'function') {
      const openObs = new MutationObserver(() => {
        if (!stopped && (dialog as HTMLDialogElement).open) {
          void runCheck();
        }
      });
      openObs.observe(dialog, { attributes: true, attributeFilter: ['open'] });
      dialogObservers.add(openObs);
    }
  };

  const scanDialogs = (): void => {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    const dialogs = doc.querySelectorAll(OPTIONS_DIALOG_SELECTOR);
    for (const d of dialogs) {
      tryMountDialog(d);
    }
  };

  scanDialogs();

  if (doc?.body && typeof MutationObserver === 'function') {
    bodyObserver = new MutationObserver(() => {
      scanDialogs();
    });
    bodyObserver.observe(doc.body, { childList: true, subtree: true });
  }

  const onPostcardCaptured = (): void => {
    if (stopped) return;
    void runOnce('postcard');
  };
  try {
    win?.addEventListener?.('arcward:postcard', onPostcardCaptured);
  } catch {
    // Isolate partial window mocks cleanly.
  }

  return () => {
    if (stopped) return;
    stopped = true;
    bodyObserver?.disconnect();
    bodyObserver = undefined;
    for (const obs of dialogObservers) {
      obs.disconnect();
    }
    dialogObservers.clear();
    try {
      win?.removeEventListener?.('arcward:postcard', onPostcardCaptured);
    } catch {
      // Ignore cleanup errors on stub window objects.
    }
    for (const h of handles) {
      h.stop();
    }
    handles.clear();
  };
}
