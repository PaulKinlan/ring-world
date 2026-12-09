// Lazy-loaded `?flags=flag-hub` Milestone Flag Explorer controller (docs/tasks/web-flag-hub-flag.md, #1413).
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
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
  stop(): void;
}

export interface AttachFlagHubOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly availableFlags?: readonly FlagCatalogEntry[];
  readonly controls?: FlagHubDetail['controls'];
  readonly navigate?: (url: string) => void;
}

/** Guards `Shift+F` against unshifted `KeyF` (Fly mode), modifiers, inputs, dialogs, and `.aw-clean`. */
export function shouldIgnoreFlagHubHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'KeyF') return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.querySelector?.('.aw-ui.aw-clean') !== null
  ) {
    return true;
  }
  return false;
}

function emitEvent(doc: Pick<Document, 'dispatchEvent'>, type: string, detail: unknown): void {
  if (typeof CustomEvent === 'function') {
    doc.dispatchEvent(new CustomEvent(type, { detail }));
  } else {
    doc.dispatchEvent({ type, detail } as unknown as Event);
  }
}

/** Attaches the `?flags=flag-hub` runtime bridge cleanly to `app`. */
export function attachFlagHub(app: App, opts: AttachFlagHubOptions = {}): FlagHubController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let catalog: readonly FlagCatalogEntry[] = opts.availableFlags ?? [];

  let stopped = false;
  let open = false;

  if (!opts.availableFlags) {
    void import('../skeleton/flags.ts').then(
      ({ allFlags }) => {
        if (stopped) return;
        catalog = allFlags().map((f) => ({ name: f.name, task: f.task, turnsOn: f.turnsOn }));
        refresh();
      },
      () => {
        // Catalog load failure safely leaves empty list fallback.
      },
    );
  }

  function currentActiveFlags(): string[] {
    const fromSearch = win?.location?.search ? Array.from(parseFlags(win.location.search)) : [];
    const fromApp = Array.isArray(app.flags) ? app.flags : [];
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
    return {
      active: true,
      visible: open,
      activeFlags,
      availableFlags,
      ...(opts.controls ? { controls: opts.controls } : {}),
      urlPreview,
    };
  }

  function refresh(): FlagHubDetail {
    const detail = buildDetail();
    if (doc) emitEvent(doc, FLAG_HUB_EVENT, detail);
    return detail;
  }

  function applyFlags(rawFlags: readonly string[], keepHub = true): string {
    const next = keepHub ? [...rawFlags, FLAG_HUB_FLAG] : [...rawFlags];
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
    obs.event('flag-hub.apply', { count: sanitizeFlagList(next).length });
    if (opts.navigate) {
      opts.navigate(url);
    } else if (
      win?.location &&
      'assign' in win.location &&
      typeof win.location.assign === 'function'
    ) {
      win.location.assign(url);
    }
    return url;
  }

  function setOpen(next: boolean): void {
    if (stopped) return;
    open = next;
    if (next) obs.event('flag-hub.open', {});
    refresh();
  }

  const onReady = (): void => {
    if (!stopped) refresh();
  };

  const onApply = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<FlagHubApplyDetail>).detail;
    if (!detail || !Array.isArray(detail.flags)) return;
    applyFlags(detail.flags, detail.keepHub ?? true);
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc || shouldIgnoreFlagHubHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!open);
  };

  doc?.addEventListener(FLAG_HUB_READY_EVENT, onReady as EventListener);
  doc?.addEventListener(FLAG_HUB_APPLY_EVENT, onApply as EventListener);
  win?.addEventListener('keydown', onKeyDown as EventListener);

  const offRing = app.onRingChange?.(() => {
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
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      offRing?.();
      doc?.removeEventListener(FLAG_HUB_READY_EVENT, onReady as EventListener);
      doc?.removeEventListener(FLAG_HUB_APPLY_EVENT, onApply as EventListener);
      win?.removeEventListener('keydown', onKeyDown as EventListener);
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
