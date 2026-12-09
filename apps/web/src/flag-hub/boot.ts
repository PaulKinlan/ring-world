// Lazy-loaded `?flags=flag-hub` Milestone Flag Explorer controller (docs/tasks/web-flag-hub-flag.md, #1413).
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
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

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown, navigation, and telemetry callbacks so one error never skips cleanup.
  }
}

/** Guards `Shift+F` against unshifted `KeyF` (Fly mode), IME, modifiers, inputs, Shadow DOM, dialogs, and `.aw-clean`. */
export function shouldIgnoreFlagHubHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyF') return true;
  const rawTarget =
    typeof e.composedPath === 'function' ? (e.composedPath()[0] ?? e.target) : e.target;
  if (
    isEditableKeyTarget(rawTarget as EventTarget | null | undefined) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('.aw-ui[hidden]') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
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
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (
      entry &&
      typeof entry === 'object' &&
      typeof entry.name === 'string' &&
      typeof entry.task === 'string' &&
      typeof entry.turnsOn === 'string'
    ) {
      out.push(entry);
    }
  }
  return out;
}

/** Attaches the `?flags=flag-hub` runtime bridge cleanly to `app`. */
export function attachFlagHub(app: App, opts: AttachFlagHubOptions = {}): FlagHubController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let catalog: readonly FlagCatalogEntry[] = sanitizeCatalog(safeOpts.availableFlags);

  let stopped = false;
  let open = false;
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
    return origin && rel.startsWith('/') ? `${origin}${rel}` : rel;
  };

  const searchEnhancer = attachFlagHubSearchEnhancer(doc, () => latestEntries ?? [], {
    getActiveCount: () => latestActiveCount,
    getShareUrl: buildShareableFlagsUrl,
    copyText: safeOpts.copyText,
    win,
  });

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
    if (!detail || typeof detail !== 'object' || !Array.isArray(detail.flags)) return;
    applyFlags(detail.flags, detail.keepHub ?? true);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (open && ev.code === 'Escape' && !ev.defaultPrevented) {
      if (
        searchEnhancer.query.trim().length > 0 &&
        (ev.target as HTMLElement | null)?.classList?.contains('aw-flaghub-search-input')
      ) {
        ev.preventDefault();
        searchEnhancer.setQuery('');
        return;
      }
      if (
        typeof doc.querySelector === 'function' &&
        doc.querySelector('dialog[open]:not(.aw-flaghub-dialog)') != null
      ) {
        return;
      }
      ev.preventDefault();
      setOpen(false);
      return;
    }
    if (shouldIgnoreFlagHubHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!open);
  };

  doc?.addEventListener(FLAG_HUB_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(FLAG_HUB_APPLY_EVENT, onApply as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener, true);

  const offRing = app?.onRingChange?.(() => {
    if (!stopped) refresh();
  });

  refresh();

  return {
    get open() {
      return open;
    },
    setOpen,
    refresh,
    applyFlags,
    getActiveFlagsUrl: buildShareableFlagsUrl,
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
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
