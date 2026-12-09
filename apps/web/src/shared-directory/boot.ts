// Lazy-loaded `?flags=shared-directory` controller & WCAG 2.2 AA Directory Modal:
// Privacy-first Shared-Worlds Active Directory (`GET /_/w/directory?limit=20`) with zero
// automatic network requests on private `/r/` worlds, 1-click Join World links, AI Explorers
// badges, Start a New Shared World form, collision-free `Alt+Shift+7`, capture-phase `Escape`,
// and idempotent `stop()` teardown.
import type { App } from '../app.ts';
import {
  buildJoinSharedWorldUrl,
  DEFAULT_DIRECTORY_LIMIT,
  fetchSharedDirectory,
  formatRelativeActivity,
  hasBlockingModalDialog,
  isCleanViewActive,
  isEditableSharedDirectoryTarget,
  isSharedWorldPath,
  SHARED_DIRECTORY_ENDPOINT,
  type SharedDirectoryEntry,
  shouldHandleSharedDirectoryEscape,
  shouldToggleSharedDirectoryKey,
} from './model.ts';

export const SHARED_DIRECTORY_STATUS_EVENT = 'arcward:shared-directory-status';

const STYLE_ID = 'aw-shared-directory-styles';
const styleRefCounts = new WeakMap<Document, number>();

export type SharedDirectoryLoadState = 'idle' | 'consent' | 'loading' | 'loaded' | 'error';

export interface SharedDirectoryController {
  readonly open: boolean;
  readonly isSharedWorld: boolean;
  readonly loadState: SharedDirectoryLoadState;
  readonly entries: readonly SharedDirectoryEntry[];
  readonly lastError: string | null;
  setOpen(next: boolean): void;
  refresh(): Promise<void>;
  stop(): void;
}

export interface AttachSharedDirectoryOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly pathname?: string;
  readonly endpoint?: string;
  readonly limit?: number;
  readonly fetchFn?: typeof fetch;
  readonly nowMs?: () => number;
  readonly navigate?: (url: string) => void;
}

function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.aw-sd-host {
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 22;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
html.aw-clean .aw-sd-host,
body:has(.aw-ui.aw-clean) .aw-sd-host {
  display: none;
}
.aw-sd-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid rgba(118, 184, 255, 0.42);
  background: rgba(11, 18, 32, 0.92);
  color: #f0f6fc;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
}
.aw-sd-pill:hover,
.aw-sd-btn:hover,
.aw-sd-join:hover {
  background: rgba(24, 40, 70, 0.96);
  border-color: rgba(126, 200, 255, 0.78);
}
.aw-sd-pill:focus-visible,
.aw-sd-btn:focus-visible,
.aw-sd-join:focus-visible,
.aw-sd-input:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-sd-dialog {
  width: min(560px, calc(100vw - 28px));
  max-height: min(680px, calc(100vh - 48px));
  margin: auto;
  padding: 16px;
  border-radius: 14px;
  border: 1px solid rgba(118, 184, 255, 0.48);
  background: rgba(10, 16, 28, 0.96);
  color: #f0f6fc;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.62);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  overflow-y: auto;
}
.aw-sd-dialog::backdrop {
  background: rgba(4, 8, 16, 0.62);
}
.aw-sd-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.aw-sd-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #f4f8ff;
}
.aw-sd-actions {
  display: flex;
  gap: 8px;
}
.aw-sd-btn,
.aw-sd-join {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 5px 11px;
  border-radius: 8px;
  border: 1px solid rgba(140, 185, 240, 0.38);
  background: rgba(20, 34, 58, 0.94);
  color: #f2f7ff;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}
.aw-sd-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.aw-sd-primary {
  background: rgba(28, 86, 134, 0.96);
  border-color: #7ee7ff;
  color: #ffffff;
}
.aw-sd-status {
  margin: 0 0 12px;
  color: #c8dcf2;
  font-size: 12px;
  line-height: 1.45;
}
.aw-sd-consent {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid rgba(118, 184, 255, 0.3);
  background: rgba(16, 26, 46, 0.88);
  margin-bottom: 12px;
}
.aw-sd-consent[hidden],
.aw-sd-error[hidden] {
  display: none;
}
.aw-sd-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 146, 138, 0.55);
  background: rgba(66, 22, 26, 0.9);
  color: #ffdeda;
  font-size: 12px;
  margin-bottom: 12px;
}
.aw-sd-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 0 14px;
  padding: 0;
  list-style: none;
}
.aw-sd-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(118, 184, 255, 0.28);
  background: rgba(15, 25, 44, 0.9);
}
.aw-sd-card-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.aw-sd-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-sd-slug {
  font-size: 13px;
  font-weight: 700;
  color: #f4f9ff;
}
.aw-sd-agent-badge {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(20, 96, 118, 0.95);
  border: 1px solid rgba(94, 242, 255, 0.55);
  color: #e9fdff;
  font-size: 11px;
  font-weight: 600;
}
.aw-sd-meta {
  color: #c2d6ee;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.aw-sd-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 12px;
  border-top: 1px solid rgba(118, 184, 255, 0.24);
}
.aw-sd-form-label {
  font-size: 12px;
  font-weight: 600;
  color: #e4f0ff;
}
.aw-sd-form-row {
  display: flex;
  gap: 8px;
}
.aw-sd-input {
  flex: 1;
  min-width: 0;
  min-height: 34px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(140, 185, 240, 0.42);
  background: rgba(7, 12, 22, 0.94);
  color: #f2f7ff;
  font-size: 13px;
}
.aw-sd-form-msg {
  margin: 0;
  min-height: 16px;
  font-size: 11px;
  color: #ffd3a8;
}
@media (prefers-reduced-motion: reduce) {
  .aw-sd-pill,
  .aw-sd-btn,
  .aw-sd-join {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sd-pill,
  .aw-sd-dialog,
  .aw-sd-btn,
  .aw-sd-join,
  .aw-sd-card,
  .aw-sd-input {
    border: 1px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
}
`;
  (doc.head ?? doc.documentElement ?? doc.body)?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const next = (styleRefCounts.get(doc) ?? 0) - 1;
  if (next <= 0) {
    styleRefCounts.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleRefCounts.set(doc, next);
  }
}

function createButton(doc: Document, label: string, className: string): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  return btn;
}

export function attachSharedDirectory(
  app: App,
  opts: AttachSharedDirectoryOptions = {},
): SharedDirectoryController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = opts.nowMs ?? (() => Date.now());
  const endpoint = opts.endpoint ?? SHARED_DIRECTORY_ENDPOINT;
  const limit = opts.limit ?? DEFAULT_DIRECTORY_LIMIT;

  const initialPathname =
    opts.pathname ?? (typeof win?.location?.pathname === 'string' ? win.location.pathname : '/r/');
  let sharedWorld = isSharedWorldPath(initialPathname);
  let open = false;
  let loadState: SharedDirectoryLoadState = sharedWorld ? 'idle' : 'consent';
  let entries: readonly SharedDirectoryEntry[] = [];
  let lastError: string | null = null;
  let stopped = false;
  let reqGen = 0;
  let activeAbort: AbortController | null = null;

  const navigateFn =
    opts.navigate ??
    ((url: string) => {
      if (win?.location && typeof win.location.assign === 'function') {
        win.location.assign(url);
      }
    });

  function dispatchStatus(): void {
    if (!doc || typeof doc.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
      return;
    }
    doc.dispatchEvent(
      new CustomEvent(SHARED_DIRECTORY_STATUS_EVENT, {
        detail: {
          open,
          sharedWorld,
          loadState,
          count: entries.length,
        },
      }),
    );
  }

  let host: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let refreshBtn: HTMLButtonElement | null = null;
  let statusLine: HTMLParagraphElement | null = null;
  let consentBox: HTMLDivElement | null = null;
  let errorBox: HTMLDivElement | null = null;
  let errorText: HTMLSpanElement | null = null;
  let listEl: HTMLUListElement | null = null;
  let customInput: HTMLInputElement | null = null;
  let formMsg: HTMLParagraphElement | null = null;

  function renderDialog(): void {
    if (!doc || !dialog) return;

    if (refreshBtn) {
      refreshBtn.disabled = loadState === 'loading' || loadState === 'consent';
    }
    if (consentBox) {
      consentBox.hidden = loadState !== 'consent';
    }
    if (errorBox && errorText) {
      errorBox.hidden = loadState !== 'error';
      errorText.textContent = lastError ?? 'Could not load shared worlds.';
    }
    if (statusLine) {
      if (loadState === 'consent') {
        statusLine.textContent =
          'Private /r/ world: zero network requests are sent until you click "Browse Live Worlds".';
      } else if (loadState === 'loading') {
        statusLine.textContent = 'Loading active shared worlds…';
      } else if (loadState === 'error') {
        statusLine.textContent = 'Shared worlds directory is temporarily unavailable.';
      } else if (loadState === 'loaded' && entries.length === 0) {
        statusLine.textContent = 'No active shared worlds yet — start a new one below!';
      } else if (loadState === 'loaded') {
        statusLine.textContent = `Showing ${entries.length} active shared world${entries.length === 1 ? '' : 's'} sorted by recent activity.`;
      } else {
        statusLine.textContent = 'Browse active /w/ shared worlds or start a new one.';
      }
    }

    if (listEl) {
      while (listEl.firstChild) listEl.firstChild.remove();
      const now = nowMs();
      for (const item of entries) {
        const joinUrl = buildJoinSharedWorldUrl(item.ringKey);
        if (!joinUrl) continue;

        const li = doc.createElement('li');
        li.className = 'aw-sd-card';

        const main = doc.createElement('div');
        main.className = 'aw-sd-card-main';

        const head = doc.createElement('div');
        head.className = 'aw-sd-card-head';
        const slugEl = doc.createElement('span');
        slugEl.className = 'aw-sd-slug';
        slugEl.textContent = `/w/${item.ringKey}`;
        head.appendChild(slugEl);

        if (item.hasAgentActivity) {
          const badge = doc.createElement('span');
          badge.className = 'aw-sd-agent-badge';
          badge.textContent = 'AI Explorers Active';
          head.appendChild(badge);
        }

        const meta = doc.createElement('span');
        meta.className = 'aw-sd-meta';
        meta.textContent = `${item.worldOpCount} notes · ${item.editOpCount} edits · ${item.regionCount} regions · ${formatRelativeActivity(item.lastActivityMs, now)}`;

        main.append(head, meta);

        const link = doc.createElement('a');
        link.className = 'aw-sd-join aw-sd-primary';
        link.href = joinUrl;
        link.textContent = 'Join World';
        link.addEventListener('click', (ev) => {
          if (opts.navigate) {
            ev.preventDefault();
            navigateFn(joinUrl);
          }
        });

        li.append(main, link);
        listEl.appendChild(li);
      }
    }
  }

  function showDialog(): void {
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeDialog(): void {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) {
      try {
        dialog.close();
      } catch {
        dialog.removeAttribute('open');
      }
    } else {
      dialog.removeAttribute('open');
    }
  }

  if (doc?.body) {
    ensureStyles(doc);
    host = doc.createElement('div');
    host.className = 'aw-sd-host';
    host.dataset.panel = 'shared-directory';

    pillBtn = createButton(doc, 'Shared Worlds · Alt+Shift+7', 'aw-sd-pill');
    pillBtn.setAttribute('aria-haspopup', 'dialog');
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.addEventListener('click', () => controller.setOpen(!open));

    dialog = doc.createElement('dialog');
    dialog.className = 'aw-sd-dialog';
    dialog.setAttribute('aria-label', 'Shared Worlds Active Directory');

    const header = doc.createElement('div');
    header.className = 'aw-sd-header';
    const title = doc.createElement('h2');
    title.className = 'aw-sd-title';
    title.textContent = 'Shared Worlds Directory';

    const actions = doc.createElement('div');
    actions.className = 'aw-sd-actions';
    refreshBtn = createButton(doc, 'Refresh', 'aw-sd-btn');
    refreshBtn.addEventListener('click', () => {
      void controller.refresh();
    });
    const closeBtn = createButton(doc, 'Close', 'aw-sd-btn');
    closeBtn.setAttribute('aria-label', 'Close Shared Worlds Directory');
    closeBtn.addEventListener('click', () => {
      controller.setOpen(false);
      if (!isCleanViewActive(doc)) pillBtn?.focus?.();
    });
    actions.append(refreshBtn, closeBtn);
    header.append(title, actions);

    statusLine = doc.createElement('p');
    statusLine.className = 'aw-sd-status';
    statusLine.setAttribute('aria-live', 'polite');

    consentBox = doc.createElement('div');
    consentBox.className = 'aw-sd-consent';
    const consentText = doc.createElement('span');
    consentText.textContent =
      'You are exploring a private /r/ ring. Load the public /w/ directory only when you choose to browse live worlds.';
    const browseBtn = createButton(doc, 'Browse Live Worlds', 'aw-sd-btn aw-sd-primary');
    browseBtn.addEventListener('click', () => {
      void controller.refresh();
    });
    consentBox.append(consentText, browseBtn);

    errorBox = doc.createElement('div');
    errorBox.className = 'aw-sd-error';
    errorBox.hidden = true;
    errorText = doc.createElement('span');
    const retryBtn = createButton(doc, 'Retry', 'aw-sd-btn');
    retryBtn.addEventListener('click', () => {
      void controller.refresh();
    });
    errorBox.append(errorText, retryBtn);

    listEl = doc.createElement('ul');
    listEl.className = 'aw-sd-list';

    const form = doc.createElement('form');
    form.className = 'aw-sd-form';
    const inputId = 'aw-sd-new-ring';
    const label = doc.createElement('label');
    label.className = 'aw-sd-form-label';
    label.htmlFor = inputId;
    label.textContent = 'Start a New Shared World (/w/<ring-name>)';

    const formRow = doc.createElement('div');
    formRow.className = 'aw-sd-form-row';
    customInput = doc.createElement('input');
    customInput.id = inputId;
    customInput.type = 'text';
    customInput.className = 'aw-sd-input';
    customInput.placeholder = 'e.g. aurora-ridge';
    customInput.autocomplete = 'off';

    const submitBtn = doc.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'aw-sd-btn aw-sd-primary';
    submitBtn.textContent = 'Open Shared World';
    formRow.append(customInput, submitBtn);

    formMsg = doc.createElement('p');
    formMsg.className = 'aw-sd-form-msg';
    formMsg.setAttribute('aria-live', 'polite');

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const targetUrl = buildJoinSharedWorldUrl(customInput?.value ?? '');
      if (!targetUrl) {
        if (formMsg) formMsg.textContent = 'Enter letters, digits, or dashes (1–64 chars).';
        return;
      }
      if (formMsg) formMsg.textContent = '';
      navigateFn(targetUrl);
    });
    form.append(label, formRow, formMsg);

    // Backdrop click closes cleanly.
    dialog.addEventListener('click', (ev) => {
      if (ev.target === dialog) {
        controller.setOpen(false);
        if (!isCleanViewActive(doc)) pillBtn?.focus?.();
      }
    });
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      controller.setOpen(false);
      if (!isCleanViewActive(doc)) pillBtn?.focus?.();
    });

    dialog.append(header, statusLine, consentBox, errorBox, listEl, form);
    host.append(pillBtn, dialog);
    doc.body.appendChild(host);
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (open && shouldHandleSharedDirectoryEscape(e, doc, dialog)) {
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(false);
      if (!isCleanViewActive(doc)) pillBtn?.focus?.();
      return;
    }
    if (shouldToggleSharedDirectoryKey(e, doc)) {
      e.preventDefault();
      e.stopPropagation();
      controller.setOpen(!open);
      return;
    }
    // Keep typing inside the new-world input cleanly isolated from game shortcuts.
    if (open && isEditableSharedDirectoryTarget(e, doc)) {
      e.stopPropagation();
    }
  };
  win?.addEventListener('keydown', onKeyDown, true);

  const unsubRing = app.onRingChange?.(() => {
    if (stopped) return;
    sharedWorld = isSharedWorldPath(
      typeof win?.location?.pathname === 'string' ? win.location.pathname : initialPathname,
    );
    if (!sharedWorld && loadState === 'idle') {
      loadState = 'consent';
    }
    renderDialog();
  });

  const controller: SharedDirectoryController = {
    get open(): boolean {
      return open;
    },
    get isSharedWorld(): boolean {
      return sharedWorld;
    },
    get loadState(): SharedDirectoryLoadState {
      return loadState;
    },
    get entries(): readonly SharedDirectoryEntry[] {
      return entries;
    },
    get lastError(): string | null {
      return lastError;
    },

    setOpen(next: boolean): void {
      if (stopped) return;
      const want = Boolean(next);
      if (want === open) return;
      if (want && doc && hasBlockingModalDialog(doc)) return;
      open = want;
      pillBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        app.exitPointerLock?.();
        showDialog();
        renderDialog();
        // Auto-fetch ONLY on /w/ shared worlds; private /r/ requires explicit button click.
        if (sharedWorld && loadState === 'idle') {
          void controller.refresh();
        }
      } else {
        closeDialog();
      }
      dispatchStatus();
    },

    async refresh(): Promise<void> {
      if (stopped) return;
      activeAbort?.abort();
      activeAbort = typeof AbortController === 'function' ? new AbortController() : null;
      const gen = ++reqGen;
      loadState = 'loading';
      lastError = null;
      renderDialog();
      dispatchStatus();

      const res = await fetchSharedDirectory({
        endpoint,
        limit,
        fetchFn: opts.fetchFn,
        signal: activeAbort?.signal,
      });
      if (stopped || gen !== reqGen) return;

      if (res.ok) {
        entries = res.entries;
        loadState = 'loaded';
        lastError = null;
      } else {
        loadState = 'error';
        lastError = res.error;
      }
      renderDialog();
      dispatchStatus();
    },

    stop(): void {
      if (stopped) return;
      stopped = true;
      reqGen++;
      activeAbort?.abort();
      activeAbort = null;
      win?.removeEventListener('keydown', onKeyDown, true);
      unsubRing?.();
      closeDialog();
      host?.remove();
      host = null;
      dialog = null;
      if (doc) releaseStyles(doc);
    },
  };

  renderDialog();
  dispatchStatus();
  return controller;
}
