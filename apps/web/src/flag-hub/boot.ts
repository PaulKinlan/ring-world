// Lazy-loaded `?flags=flag-hub` Milestone Flag Explorer controller (docs/tasks/web-flag-hub-flag.md, #1413).
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  buildWebEntries,
  WEB_FLAG_HUB_CONTROLS,
  WEB_FLAG_HUB_ENTRIES,
  WEB_FLAG_HUB_PRESETS,
} from './presets.ts';
import { attachFlagHubSearchEnhancer } from './search.ts';
import {
  FLAG_HUB_APPLY_EVENT,
  FLAG_HUB_EVENT,
  FLAG_HUB_FLAG,
  FLAG_HUB_READY_EVENT,
  type FlagHubApplyDetail,
  type FlagHubDetail,
  type FlagHubItem,
} from './types.ts';
import { buildFlagHubUrl, sanitizeFlagList } from './url.ts';

export interface FlagCatalogEntry {
  readonly name: string;
  readonly task: string;
  readonly turnsOn: string;
}

export interface FlagHubController {
  readonly open: boolean;
  setOpen(open: boolean): void;
  refresh(): FlagHubDetail;
  applyFlags(flags: readonly string[], keepHub?: boolean): string;
  getActiveFlagsUrl(): string;
  stop(): void;
}

export interface AttachFlagHubOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly availableFlags?: readonly FlagCatalogEntry[];
  readonly entries?: FlagHubDetail['entries'];
  readonly presets?: FlagHubDetail['presets'];
  readonly controls?: FlagHubDetail['controls'];
  readonly copyText?: (text: string) => boolean | Promise<boolean>;
  readonly navigate?: (url: string) => void;
}

export const MAX_FLAG_HUB_CATALOG_ENTRIES = 256;

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown, navigation, and telemetry callbacks so one error never skips cleanup.
  }
}

const NO_ACTIVE_DOC = { activeElement: null } as unknown as Document;

/** True when Clean View is active via `html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, or `.aw-clean`. */
export function isFlagHubCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (isCleanViewActive(doc)) return true;
  if (doc.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector failures on minimal stubs.
    }
  }
  return false;
}

function isEditableTargetIsolated(
  ev: KeyboardEvent,
  doc: Document,
  ownDialog: Element | null = null,
): boolean {
  let composedFirst: EventTarget | null = null;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path) && path.length > 0) {
        composedFirst = (path[0] as EventTarget | undefined) ?? null;
      }
    } catch {
      composedFirst = null;
    }
  }
  if (
    isEditableKeyTarget(ev.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(composedFirst, NO_ACTIVE_DOC)
  ) {
    return true;
  }
  const active = doc.activeElement;
  if (!active) return false;
  if (ownDialog && typeof ownDialog.contains === 'function') {
    try {
      if (!ownDialog.contains(active as Node)) return false;
    } catch {
      // Ignore stub Node errors.
    }
  }
  return isEditableKeyTarget(active, NO_ACTIVE_DOC);
}

/** Guards `Shift+F` against unshifted `KeyF` (Fly mode), IME, modifiers, inputs, Shadow DOM, dialogs, and `.aw-clean`. */
export function shouldIgnoreFlagHubHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyF') return true;
  if (isEditableTargetIsolated(e, doc, null)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (isFlagHubCleanViewActive(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui[hidden]') != null) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  return false;
}

function queryFlagHubDialog(doc: Document | undefined): Element | null {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  try {
    return doc.querySelector('dialog.aw-flaghub-dialog');
  } catch {
    return null;
  }
}

function isFlagHubDialogOpen(doc: Document | undefined, fallbackOpen: boolean): boolean {
  const dlg = queryFlagHubDialog(doc);
  if (!dlg) return fallbackOpen;
  try {
    const asDialog = dlg as HTMLDialogElement;
    if (typeof asDialog.open === 'boolean' && asDialog.open) return true;
    if (typeof dlg.hasAttribute === 'function' && dlg.hasAttribute('open')) return true;
    return false;
  } catch {
    return fallbackOpen;
  }
}

function hasHigherOpenModal(doc: Document, ownDialog: Element | null): boolean {
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('dialog[open]:not(.aw-flaghub-dialog)') != null) {
        return true;
      }
    } catch {
      // Ignore selector failures on minimal stubs.
    }
  }
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = doc.querySelectorAll('[aria-modal="true"]:not([hidden])');
      for (let i = 0; i < modals.length; i++) {
        const el = modals[i];
        if (!el) continue;
        if (ownDialog && (el === ownDialog || ownDialog.contains?.(el))) continue;
        return true;
      }
      return false;
    } catch {
      // Fall back to querySelector below.
    }
  }
  if (typeof doc.querySelector === 'function') {
    try {
      const modal = doc.querySelector('[aria-modal="true"]:not([hidden])');
      if (modal && (!ownDialog || modal !== ownDialog)) {
        return true;
      }
    } catch {
      // Ignore selector failures on minimal stubs.
    }
  }
  return false;
}

function isSearchInputElement(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  try {
    const raw = node as {
      readonly nodeType?: unknown;
      readonly parentElement?: unknown;
      readonly classList?: { contains?(token: string): boolean } | null;
    };
    const el =
      raw.nodeType === 3 && raw.parentElement && typeof raw.parentElement === 'object'
        ? (raw.parentElement as {
            readonly classList?: { contains?(token: string): boolean } | null;
          })
        : raw;
    return (
      typeof el.classList?.contains === 'function' &&
      el.classList.contains('aw-flaghub-search-input')
    );
  } catch {
    return false;
  }
}

function isFlagHubSearchInputTarget(ev: KeyboardEvent, doc: Document): boolean {
  try {
    if (isSearchInputElement(ev.target)) return true;
    if (typeof ev.composedPath === 'function') {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isSearchInputElement(path[i])) return true;
        }
      }
    }
    if (isSearchInputElement(doc.activeElement)) return true;
  } catch {
    // Ignore throwing event/document stubs.
  }
  return false;
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, type: string, detail: unknown): void {
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(type, { detail }));
    } else {
      doc.dispatchEvent({ type, detail } as unknown as Event);
    }
  } catch {
    // Isolate DOM listener throws from controller state transitions and teardown.
  }
}

function sanitizeCatalog(
  raw: readonly FlagCatalogEntry[] | undefined,
): readonly FlagCatalogEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: FlagCatalogEntry[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_FLAG_HUB_CATALOG_ENTRIES; i++) {
    const entry = raw[i];
    if (
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      Object.hasOwn(entry, 'name') &&
      Object.hasOwn(entry, 'task') &&
      Object.hasOwn(entry, 'turnsOn') &&
      typeof entry.name === 'string' &&
      typeof entry.task === 'string' &&
      typeof entry.turnsOn === 'string'
    ) {
      out.push({
        name: entry.name,
        task: stripControlChars(entry.task),
        turnsOn: stripControlChars(entry.turnsOn),
      });
    }
  }
  return out;
}

/** Attaches the `?flags=flag-hub` runtime bridge cleanly to `app`. */
export function attachFlagHub(app: App, opts: AttachFlagHubOptions = {}): FlagHubController {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let catalog: readonly FlagCatalogEntry[] = sanitizeCatalog(safeOpts.availableFlags);

  let stopped = false;
  let open = false;
  let observedDialog: Element | null = null;
  let latestEntries = safeOpts.entries ?? WEB_FLAG_HUB_ENTRIES;
  let latestActiveCount = 0;
  let latestUrlPreview = '';

  const buildShareableFlagsUrl = (): string => {
    const rel = latestUrlPreview || '/';
    const rawOrigin = win?.location?.origin;
    const origin =
      typeof rawOrigin === 'string' && /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(rawOrigin.trim())
        ? rawOrigin.trim().replace(/\/+$/, '')
        : '';
    return origin && rel.startsWith('/') && !rel.startsWith('//') ? `${origin}${rel}` : rel;
  };

  const searchEnhancer = attachFlagHubSearchEnhancer(doc, () => latestEntries ?? [], {
    getActiveCount: () => latestActiveCount,
    getShareUrl: buildShareableFlagsUrl,
    copyText: safeOpts.copyText,
    win,
  });

  const onDialogClose = (): void => {
    if (stopped) return;
    open = false;
  };

  function syncDialogCloseListener(): void {
    const dlg = queryFlagHubDialog(doc);
    if (dlg === observedDialog) return;
    if (observedDialog && typeof observedDialog.removeEventListener === 'function') {
      safeCall(() => observedDialog?.removeEventListener('close', onDialogClose));
    }
    observedDialog = dlg;
    if (observedDialog && typeof observedDialog.addEventListener === 'function') {
      safeCall(() => observedDialog?.addEventListener('close', onDialogClose));
    }
  }

  if (safeOpts.availableFlags === undefined) {
    void import('../skeleton/flags.ts').then(
      ({ allFlags }) => {
        if (stopped) return;
        try {
          const loaded = allFlags();
          if (Array.isArray(loaded)) {
            catalog = loaded.map((f) => ({ name: f.name, task: f.task, turnsOn: f.turnsOn }));
          }
          refresh();
        } catch {
          // Catalog load failure safely leaves empty list fallback.
        }
      },
      () => {
        // Catalog load failure safely leaves empty list fallback.
      },
    );
  }

  function currentActiveFlags(): string[] {
    let fromSearch: string[] = [];
    const search = win?.location?.search;
    if (typeof search === 'string' && search.length > 0) {
      try {
        fromSearch = Array.from(parseFlags(search));
      } catch {
        fromSearch = [];
      }
    }
    const fromApp = app && Array.isArray(app.flags) ? app.flags : [];
    return sanitizeFlagList([...fromSearch, ...fromApp]);
  }

  function buildDetail(): FlagHubDetail {
    const activeFlags = currentActiveFlags();
    const activeSet = new Set(activeFlags);
    const availableFlags: FlagHubItem[] = catalog.map((f) => ({
      name: f.name,
      task: f.task,
      turnsOn: f.turnsOn,
      active: activeSet.has(f.name),
    }));
    const urlPreview = buildFlagHubUrl(
      app,
      activeFlags,
      win?.location
        ? {
            pathname: win.location.pathname ?? '/',
            search: win.location.search ?? '',
            hash: win.location.hash ?? '',
          }
        : undefined,
    );
    const entries =
      safeOpts.entries ?? (catalog.length > 0 ? buildWebEntries(catalog) : WEB_FLAG_HUB_ENTRIES);
    latestEntries = entries;
    latestActiveCount = activeFlags.length;
    latestUrlPreview = urlPreview;
    return {
      active: true,
      visible: open,
      activeFlags,
      availableFlags,
      entries,
      presets: safeOpts.presets ?? WEB_FLAG_HUB_PRESETS,
      controls: safeOpts.controls ?? WEB_FLAG_HUB_CONTROLS,
      urlPreview,
    };
  }

  function refresh(): FlagHubDetail {
    const detail = buildDetail();
    if (doc) emitEvent(doc, FLAG_HUB_EVENT, detail);
    syncDialogCloseListener();
    searchEnhancer.sync();
    return detail;
  }

  function applyFlags(rawFlags: readonly string[], keepHub = true): string {
    const sanitized = sanitizeFlagList(rawFlags);
    const next = keepHub ? [...sanitized, FLAG_HUB_FLAG] : sanitized;
    const url = buildFlagHubUrl(
      app,
      next,
      win?.location
        ? {
            pathname: win.location.pathname ?? '/',
            search: win.location.search ?? '',
            hash: win.location.hash ?? '',
          }
        : undefined,
    );
    safeCall(() => obs.event('flag-hub.apply', { count: sanitizeFlagList(next).length }));
    if (typeof safeOpts.navigate === 'function') {
      safeCall(() => safeOpts.navigate?.(url));
    } else if (
      win?.location &&
      'assign' in win.location &&
      typeof win.location.assign === 'function'
    ) {
      safeCall(() => win.location.assign(url));
    }
    return url;
  }

  function setOpen(next: boolean): void {
    if (stopped) return;
    open = Boolean(next);
    if (open) safeCall(() => obs.event('flag-hub.open', {}));
    refresh();
  }

  const onReady = (): void => {
    if (!stopped) refresh();
  };

  const onApply = (ev: Event): void => {
    if (stopped || !ev) return;
    const detail = (ev as CustomEvent<FlagHubApplyDetail>).detail;
    if (
      !detail ||
      typeof detail !== 'object' ||
      Array.isArray(detail) ||
      !Object.hasOwn(detail, 'flags') ||
      !Array.isArray(detail.flags)
    ) {
      return;
    }
    const keepHub =
      Object.hasOwn(detail, 'keepHub') && typeof detail.keepHub === 'boolean'
        ? detail.keepHub
        : true;
    applyFlags(detail.flags, keepHub);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || !ev) return;
    syncDialogCloseListener();
    const currentlyOpen = isFlagHubDialogOpen(doc, open);
    if (!currentlyOpen && open) {
      open = false;
    }

    const isEscape = ev.code === 'Escape' || ev.key === 'Escape';
    if (currentlyOpen && isEscape) {
      if (
        ev.defaultPrevented ||
        ev.repeat ||
        ev.isComposing ||
        ev.keyCode === 229 ||
        ev.altKey ||
        ev.ctrlKey ||
        ev.metaKey ||
        ev.shiftKey
      ) {
        return;
      }
      if (isFlagHubCleanViewActive(doc)) return;
      if (hasHigherOpenModal(doc, observedDialog)) return;

      const isSearchTarget = isFlagHubSearchInputTarget(ev, doc);
      if (isSearchTarget) {
        if (searchEnhancer.query.trim().length > 0) {
          ev.preventDefault();
          searchEnhancer.setQuery('');
          return;
        }
        ev.preventDefault();
        setOpen(false);
        return;
      }

      if (isEditableTargetIsolated(ev, doc, observedDialog)) return;
      ev.preventDefault();
      setOpen(false);
      return;
    }
    if (shouldIgnoreFlagHubHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!currentlyOpen);
  };

  safeCall(() => doc?.addEventListener(FLAG_HUB_READY_EVENT, onReady as EventListener));
  safeCall(() => doc?.addEventListener(FLAG_HUB_APPLY_EVENT, onApply as EventListener));
  safeCall(() => win?.addEventListener('keydown', onKeyDown as EventListener, true));

  let offRing: (() => void) | undefined;
  if (typeof app?.onRingChange === 'function') {
    try {
      offRing = app.onRingChange(() => {
        if (!stopped) refresh();
      });
    } catch {
      offRing = undefined;
    }
  }

  refresh();

  return {
    get open() {
      if (stopped) return false;
      const live = isFlagHubDialogOpen(doc, open);
      if (!live && open) open = false;
      return live;
    },
    setOpen,
    refresh,
    applyFlags,
    getActiveFlagsUrl: buildShareableFlagsUrl,
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      if (observedDialog && typeof observedDialog.removeEventListener === 'function') {
        safeCall(() => observedDialog?.removeEventListener('close', onDialogClose));
      }
      observedDialog = null;
      safeCall(() => searchEnhancer.stop());
      safeCall(offRing);
      safeCall(() => doc?.removeEventListener(FLAG_HUB_READY_EVENT, onReady as EventListener));
      safeCall(() => doc?.removeEventListener(FLAG_HUB_APPLY_EVENT, onApply as EventListener));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
      if (doc) {
        emitEvent(doc, FLAG_HUB_EVENT, {
          active: false,
          visible: false,
          activeFlags: [],
          availableFlags: [],
          urlPreview: '',
        });
      }
    },
  };
}
