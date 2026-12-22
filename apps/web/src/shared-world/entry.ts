// Visible shared-world entry control for `/` and `/r/<ring>` with 1-click return to solo on `/w/`
// (Task #5909 / Decision 2026-12-13-shared-world-solo-by-default):
// - Keeps `/` solo by default with ZERO automatic `/_/w/directory` network requests.
// - Opens an accessible disclosure card on activation, lazily checks `/_/w/directory` for live
//   explorers on this ring (hiding the count cleanly when 0 or unavailable), and moves to `/w/`
//   keeping exact ring, sector/region, coordinates and look. A shared world has its own time.
// - On `/w/<ring>`, provides a single-click "Back to solo" action returning to `/r/` at the exact spot.
import { toSharedAddress, toUntouchedAddress } from '@arcward/address';
import { parseFlags, type RingSpec, type WorldAddress } from '@arcward/core';
import type { App } from '../app.ts';
import { addressPath } from '../base-path.ts';
import { formatExplorerCountLabel, safeCanonicalRingKey } from '../shared-directory/explorers.ts';
import {
  fetchSharedDirectory,
  hasBlockingModalDialog,
  isCleanViewActive,
  isEditableSharedDirectoryTarget,
  isSafeRelativeUrl,
  isSharedWorldPath,
  SHARED_DIRECTORY_ENDPOINT,
  type SharedDirectoryEntry,
  sanitizeRingSlug,
} from '../shared-directory/model.ts';
import { navigateRingUrl } from '../skeleton/spa-ring-nav.ts';
import { addressFromView, timeForT } from '../world.ts';
import { resolveWindowPathname } from './pathname.ts';

const STYLE_ID = 'aw-shared-world-entry-styles';
const CARD_ID = 'aw-sw-entry-card';
const styleRefCounts = new WeakMap<Document, number>();

const SHARED_ONLY_FLAGS = new Set([
  'shared-worlds',
  'shared-world-sync',
  'shared-edits',
  'explorer-avatars',
  'shared-directory',
  'live-presence',
]);

const PRESERVED_NON_ADDRESS_PARAMS = ['q', 'telemetry', 'dev', 'terrainVersion', 'mode'] as const;

export const SHARED_WORLD_ENTRY_CSS = [
  '.aw-sw-entry { position: fixed; top: calc(max(12px, env(safe-area-inset-top, 0px)) + 60px); left: 50%; transform: translateX(-50%); max-width: calc(100dvw - 24px); z-index: var(--aw-z-hud-pill, 15); display: flex; flex-direction: column; align-items: center; gap: 8px; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #f0f6fc; pointer-events: none; }',
  '.aw-sw-entry[data-open="true"], .aw-sw-entry:has([aria-expanded="true"]) { z-index: var(--aw-z-hud-popover, 50); }',
  'body:has(.aw-oneill-pill:not([hidden])) .aw-sw-entry, body:has(.aw-first-light:not([hidden])) .aw-sw-entry, body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])) .aw-sw-entry, body:has(.aw-sd-host:not([hidden])) .aw-sw-entry { top: 108px; }',
  'body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])) .aw-sw-entry, body:has(.aw-oneill-pill:not([hidden]), .aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden]), .aw-sd-host:not([hidden])) .aw-sw-entry, body:has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])):has(.aw-sd-host:not([hidden])) .aw-sw-entry { top: 152px; }',
  'body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden]), .aw-mcpc-trigger:not([hidden])) .aw-sw-entry { top: 196px; }',
  'body:has(#boot-message:not([hidden])) .aw-sw-entry { top: calc(max(12px, env(safe-area-inset-top, 0px)) + 156px); }',
  'body:has(#boot-message:not([hidden])) .aw-sw-entry__card { max-height: calc(100dvh - 220px); }',
  '.aw-sw-entry[hidden], html.aw-clean .aw-sw-entry, body.aw-clean .aw-sw-entry, .aw-clean .aw-sw-entry, body:has(.aw-ui.aw-clean) .aw-sw-entry { display: none; }',
  '.aw-sw-entry__pill, .aw-sw-entry__join, .aw-sw-entry__close { pointer-events: auto; display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 34px; padding: 6px 14px; border-radius: 999px; border: 1px solid rgba(125, 211, 252, 0.45); background: rgba(11, 17, 29, 0.88); color: #f0f6fc; font: 600 12.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: 0.01em; cursor: pointer; white-space: nowrap; backdrop-filter: blur(8px); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35); transition: background 140ms ease, border-color 140ms ease; }',
  '.aw-sw-entry__pill:hover, .aw-sw-entry__join:hover, .aw-sw-entry__close:hover { background: rgba(20, 34, 58, 0.94); border-color: rgba(125, 211, 252, 0.78); }',
  '.aw-sw-entry__pill:focus-visible, .aw-sw-entry__join:focus-visible, .aw-sw-entry__close:focus-visible { outline: 2px solid #7dd3fc; outline-offset: 2px; }',
  '.aw-sw-entry__card { pointer-events: auto; width: min(320px, calc(100dvw - 24px)); max-height: calc(100dvh - 124px); overflow-y: auto; box-sizing: border-box; padding: 12px 14px; border-radius: 14px; border: 1px solid rgba(125, 211, 252, 0.38); background: rgba(10, 16, 28, 0.95); color: #f0f6fc; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5); display: flex; flex-direction: column; gap: 8px; }',
  '.aw-sw-entry__card[hidden], .aw-sw-entry__count[hidden] { display: none; }',
  '.aw-sw-entry__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }',
  '.aw-sw-entry__title { margin: 0; font-size: 13px; font-weight: 700; color: #f8fafc; }',
  '.aw-sw-entry__close { min-height: 28px; min-width: 28px; padding: 2px 8px; border-color: rgba(148, 163, 184, 0.4); box-shadow: none; font-size: 12px; }',
  '.aw-sw-entry__desc { margin: 0; font-size: 12px; line-height: 1.4; color: #cbd5e1; }',
  '.aw-sw-entry__count { align-self: flex-start; padding: 3px 9px; border-radius: 999px; border: 1px solid rgba(110, 231, 183, 0.55); background: rgba(6, 78, 59, 0.72); color: #d1fae5; font-size: 11.5px; font-weight: 600; font-variant-numeric: tabular-nums; }',
  '.aw-sw-entry__actions { display: flex; align-items: center; gap: 8px; }',
  '.aw-sw-entry__join { flex: 1 1 auto; background: #0369a1; border-color: #7dd3fc; color: #f8fafc; box-shadow: none; }',
  '.aw-sw-entry__join:hover { background: #0284c7; }',
  '@media (max-width: 640px) { .aw-sw-entry { top: max(60px, calc(env(safe-area-inset-top, 0px) + 52px)); max-width: calc(100dvw - 24px); } body:has(.aw-oneill-pill:not([hidden])) .aw-sw-entry, body:has(.aw-first-light:not([hidden])) .aw-sw-entry { top: max(108px, calc(env(safe-area-inset-top, 0px) + 98px)); } .aw-sw-entry__pill, .aw-sw-entry__join, .aw-sw-entry__close { min-height: 36px; } }',
  '@media (max-height: 450px) { :where(body:has(.aw-ui.aw-phone)) .aw-sw-entry { top: max(52px, calc(env(safe-area-inset-top, 0px) + 44px)); } .aw-sw-entry__card { max-height: calc(100dvh - 126px); } }',
  '@media (max-height: 450px) and (max-width: 720px) { .aw-sw-entry { top: max(52px, calc(env(safe-area-inset-top, 0px) + 44px)); } .aw-sw-entry__card { max-height: calc(100dvh - 96px); } }',
  '@media (prefers-reduced-motion: reduce) { .aw-sw-entry__pill, .aw-sw-entry__join, .aw-sw-entry__close { transition: none; } }',
  '@media (forced-colors: active) { .aw-sw-entry__card { forced-color-adjust: auto; background: Canvas; background-color: Canvas; color: CanvasText; border-color: CanvasText; box-shadow: none; } .aw-sw-entry__pill, .aw-sw-entry__pill:hover, .aw-sw-entry__pill:focus-visible, .aw-sw-entry__join, .aw-sw-entry__join:hover, .aw-sw-entry__join:focus-visible, .aw-sw-entry__close, .aw-sw-entry__close:hover, .aw-sw-entry__close:focus-visible { forced-color-adjust: auto; background: ButtonFace; background-color: ButtonFace; color: ButtonText; border-color: ButtonText; box-shadow: none; } .aw-sw-entry__count { forced-color-adjust: auto; background: Canvas; color: Highlight; border-color: Highlight; } .aw-sw-entry__pill:focus-visible, .aw-sw-entry__join:focus-visible, .aw-sw-entry__close:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; } }',
].join('\n');

interface SharedWorldSwitchInput {
  readonly app: Pick<App, 'spec' | 'address' | 'flags' | 'readCurrentView' | 'readLiveView'>;
  readonly targetMode: 'shared' | 'solo';
  readonly search?: string | null;
}

interface SharedWorldEntryOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly pathname?: string;
  readonly endpoint?: string;
  readonly fetchFn?: typeof fetch;
  readonly navigate?: (url: string) => void;
}

interface SharedWorldEntryController {
  readonly open: boolean;
  readonly sharedMode: boolean;
  readonly explorerCount: number;
  setOpen(next: boolean): void;
  refresh(): Promise<void>;
  stop(): void;
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate host DOM or window errors.
  }
}

function ensureStyles(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = SHARED_WORLD_ENTRY_CSS;
  doc.head?.appendChild(style);
}

function releaseStyles(doc: Document): void {
  const next = (styleRefCounts.get(doc) ?? 1) - 1;
  if (next <= 0) {
    styleRefCounts.delete(doc);
    doc.getElementById(STYLE_ID)?.remove();
  } else {
    styleRefCounts.set(doc, next);
  }
}

function resolveSearch(win: Window | undefined): string {
  try {
    if (typeof win?.location?.search === 'string') return win.location.search;
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      return window.location.search;
    }
  } catch {
    // Ignore restricted location access.
  }
  return '';
}

function readViewForAddress(
  app: SharedWorldSwitchInput['app'],
  base: WorldAddress,
  spec: RingSpec,
): WorldAddress {
  try {
    const cur = app.readCurrentView?.();
    if (
      cur?.pos &&
      Array.isArray(cur.look) &&
      cur.look.length >= 2 &&
      typeof cur.timeS === 'number' &&
      Number.isFinite(cur.timeS)
    ) {
      return addressFromView(
        spec,
        base,
        { pos: cur.pos, look: [cur.look[0], cur.look[1]], timeS: cur.timeS },
        app.flags,
      );
    }
  } catch {
    // Fall back to readLiveView or base address.
  }
  try {
    const live = app.readLiveView?.();
    if (live?.pos && Array.isArray(live.look) && live.look.length >= 2) {
      const tFallback = typeof base.t === 'number' && Number.isFinite(base.t) ? base.t : 0.38;
      return addressFromView(
        spec,
        base,
        {
          pos: live.pos,
          look: [live.look[0], live.look[1]],
          timeS: timeForT(spec, live.pos, tFallback, app.flags),
        },
        app.flags,
      );
    }
  } catch {
    // Fall back to base address.
  }
  return base;
}

/**
 * Builds a canonical `/w/<ring>/...` or `/r/<ring>/...` URL preserving the player's
 * live ring, sector, coordinates, look `[yaw, pitch]`, overrides, and non-shared flags. The time
 * `t` is kept only on the way back to solo.
 */
export function buildSharedWorldSwitchUrl(input: SharedWorldSwitchInput): string | null {
  if (!input?.app) return null;
  const spec = input.app.spec;
  const rawAddr = input.app.address;
  const fallbackRing = spec?.name?.trim() || 'amber-hollow';
  const baseAddr: WorldAddress =
    rawAddr && typeof rawAddr === 'object'
      ? { ...rawAddr, ring: rawAddr.ring?.trim() || fallbackRing }
      : { ring: fallbackRing, overrides: {}, flags: [] };

  const search = typeof input.search === 'string' ? input.search : '';
  const searchFlags = search ? [...parseFlags(search)] : [];
  const mergedFlags = new Set<string>([
    ...(Array.isArray(baseAddr.flags) ? baseAddr.flags : []),
    ...searchFlags,
  ]);
  if (input.targetMode === 'solo') {
    for (const sf of SHARED_ONLY_FLAGS) mergedFlags.delete(sf);
  }

  const withFlags: WorldAddress = { ...baseAddr, flags: [...mergedFlags] };
  const liveAddr = spec ? readViewForAddress(input.app, withFlags, spec) : withFlags;
  const targetAddr =
    input.targetMode === 'shared' ? toSharedAddress(liveAddr) : toUntouchedAddress(liveAddr);

  // A shared world is at its own time, the same for everyone in it (design 79).
  if (input.targetMode === 'shared') delete targetAddr.t;

  let formatted: string;
  try {
    formatted = addressPath(targetAddr);
  } catch {
    return null;
  }

  if (search) {
    const srcParams = new URLSearchParams(search);
    const [pathPart, queryPart = ''] = formatted.split('?', 2);
    const outParams = new URLSearchParams(queryPart);
    for (const key of PRESERVED_NON_ADDRESS_PARAMS) {
      const val = srcParams.get(key);
      if (val !== null && !outParams.has(key)) outParams.set(key, val);
    }
    const qs = outParams.toString();
    formatted = qs ? `${pathPart}?${qs}` : (pathPart ?? formatted);
  }

  return isSafeRelativeUrl(formatted) ? formatted : null;
}

/** Extracts explorer count for the current ring from `/_/w/directory` entries (0 if unmatched). */
export function findRingExplorerCount(
  entries: readonly SharedDirectoryEntry[],
  spec: RingSpec | null | undefined,
  ringSlug: string,
): number {
  if (!Array.isArray(entries) || entries.length === 0) return 0;
  const canonical = safeCanonicalRingKey(spec);
  const canonicalSlug = canonical ? sanitizeRingSlug(canonical) : null;
  const slug = sanitizeRingSlug(ringSlug);

  for (const entry of entries) {
    if (canonical && entry.canonicalRingKey === canonical) return entry.explorerCount;
    if (canonicalSlug && entry.ringKey === canonicalSlug) return entry.explorerCount;
    if (slug && entry.ringKey === slug) return entry.explorerCount;
  }
  return 0;
}

function isSharedModeActive(app: App, pathname: string): boolean {
  return app.address?.shared === true || isSharedWorldPath(pathname);
}

/**
 * Mounts the visible shared-world entry pill (`Explore with others` on `/`/`/r/`,
 * 1-click `Back to solo` on `/w/`) onto `document.body`.
 */
export function attachSharedWorldEntry(
  app: App,
  opts: SharedWorldEntryOptions = {},
): SharedWorldEntryController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const readActivePathname = (): string =>
    typeof opts.pathname === 'string'
      ? opts.pathname
      : typeof win?.location?.pathname === 'string'
        ? win.location.pathname
        : resolveWindowPathname();
  let pathname = readActivePathname();
  const endpoint = opts.endpoint ?? SHARED_DIRECTORY_ENDPOINT;

  let stopped = false;
  let open = false;
  let sharedMode = isSharedModeActive(app, pathname);
  let explorerCount = 0;
  let activeAbort: AbortController | null = null;
  let reqGen = 0;

  let host: HTMLElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let cardEl: HTMLElement | null = null;
  let countEl: HTMLElement | null = null;
  let joinBtn: HTMLButtonElement | null = null;
  let unsubRing: (() => void) | undefined;

  const navigateTo = (url: string): void => {
    if (typeof opts.navigate === 'function') {
      opts.navigate(url);
      return;
    }
    try {
      const outcome = navigateRingUrl(url, { app, win });
      if (outcome !== 'rejected') return;
    } catch {
      // Fall through to direct assignment.
    }
    safeCall(() => win?.location?.assign?.(url));
  };

  const render = (): void => {
    if (!host || !pillBtn) return;
    host.dataset.mode = sharedMode ? 'shared' : 'solo';
    host.dataset.open = open && !sharedMode ? 'true' : 'false';

    if (sharedMode) {
      pillBtn.textContent = 'Back to solo';
      pillBtn.setAttribute('aria-label', 'Back to solo at this place and time');
      pillBtn.removeAttribute('aria-expanded');
      pillBtn.removeAttribute('aria-controls');
      if (cardEl) cardEl.hidden = true;
      return;
    }

    pillBtn.textContent = 'Explore with others';
    pillBtn.setAttribute('aria-label', 'Explore with others in the shared world');
    pillBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    pillBtn.setAttribute('aria-controls', CARD_ID);
    if (cardEl) cardEl.hidden = !open;
    if (countEl) {
      const label = formatExplorerCountLabel(explorerCount);
      countEl.textContent = label ?? '';
      countEl.hidden = label === null;
    }
    if (joinBtn) {
      joinBtn.disabled =
        buildSharedWorldSwitchUrl({
          app,
          targetMode: 'shared',
          search: resolveSearch(win),
        }) === null;
    }
  };

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !open) return;
    if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return;
    if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return;
    if (ev.code !== 'Escape' && ev.key !== 'Escape') return;
    if (isEditableSharedDirectoryTarget(ev, doc)) return;
    if (doc && (hasBlockingModalDialog(doc) || isCleanViewActive(doc))) return;
    ev.preventDefault();
    controller.setOpen(false);
    safeCall(() => pillBtn?.focus?.());
  };

  if (doc?.body) {
    ensureStyles(doc);
    host = doc.createElement('div');
    host.className = 'aw-sw-entry';
    host.dataset.panel = 'shared-world-entry';

    pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-sw-entry__pill';
    pillBtn.addEventListener('click', () => {
      if (stopped) return;
      if (sharedMode) {
        const soloUrl = buildSharedWorldSwitchUrl({
          app,
          targetMode: 'solo',
          search: resolveSearch(win),
        });
        if (soloUrl) navigateTo(soloUrl);
        return;
      }
      controller.setOpen(!open);
    });

    cardEl = doc.createElement('div');
    cardEl.id = CARD_ID;
    cardEl.className = 'aw-sw-entry__card';
    cardEl.setAttribute('role', 'region');
    cardEl.setAttribute('aria-label', 'Explore with others');
    cardEl.hidden = true;

    const head = doc.createElement('div');
    head.className = 'aw-sw-entry__head';
    const title = doc.createElement('h3');
    title.className = 'aw-sw-entry__title';
    title.textContent = 'Shared Ring';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-sw-entry__close';
    closeBtn.setAttribute('aria-label', 'Close Explore with others');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      controller.setOpen(false);
      safeCall(() => pillBtn?.focus?.());
    });
    head.append(title, closeBtn);

    const desc = doc.createElement('p');
    desc.className = 'aw-sw-entry__desc';
    desc.textContent =
      'Step into the shared world right where you stand. Everyone there is under the same sky.';

    countEl = doc.createElement('span');
    countEl.className = 'aw-sw-entry__count';
    countEl.setAttribute('aria-live', 'polite');
    countEl.hidden = true;

    const actions = doc.createElement('div');
    actions.className = 'aw-sw-entry__actions';
    joinBtn = doc.createElement('button');
    joinBtn.type = 'button';
    joinBtn.className = 'aw-sw-entry__join';
    joinBtn.textContent = 'Enter shared world';
    joinBtn.addEventListener('click', () => {
      if (stopped) return;
      const sharedUrl = buildSharedWorldSwitchUrl({
        app,
        targetMode: 'shared',
        search: resolveSearch(win),
      });
      if (sharedUrl) navigateTo(sharedUrl);
    });
    actions.appendChild(joinBtn);

    cardEl.append(head, desc, countEl, actions);
    host.append(pillBtn, cardEl);
    doc.body.appendChild(host);
    doc.addEventListener('keydown', onKeyDown, true);
  }

  const controller: SharedWorldEntryController = {
    get open() {
      return open;
    },
    get sharedMode() {
      return sharedMode;
    },
    get explorerCount() {
      return explorerCount;
    },
    setOpen(next: boolean): void {
      if (stopped || sharedMode) return;
      const want = Boolean(next);
      if (want === open) return;
      if (want && doc && hasBlockingModalDialog(doc)) return;
      open = want;
      if (open) {
        safeCall(() => app.exitPointerLock?.());
        void controller.refresh();
      } else {
        reqGen++;
        activeAbort?.abort();
        activeAbort = null;
      }
      render();
    },
    async refresh(): Promise<void> {
      if (stopped || sharedMode) return;
      activeAbort?.abort();
      activeAbort = typeof AbortController === 'function' ? new AbortController() : null;
      const gen = ++reqGen;
      const res = await fetchSharedDirectory({
        endpoint,
        fetchFn: opts.fetchFn,
        signal: activeAbort?.signal,
      });
      if (stopped || gen !== reqGen) return;
      if (res.ok) {
        const ringSlug = app.address?.ring || app.spec?.name || '';
        explorerCount = findRingExplorerCount(res.entries, app.spec, ringSlug);
      } else {
        explorerCount = 0;
      }
      render();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      open = false;
      reqGen++;
      activeAbort?.abort();
      activeAbort = null;
      safeCall(unsubRing);
      unsubRing = undefined;
      safeCall(() => doc?.removeEventListener('keydown', onKeyDown, true));
      safeCall(() => host?.remove());
      host = null;
      pillBtn = null;
      cardEl = null;
      countEl = null;
      joinBtn = null;
      if (doc) releaseStyles(doc);
    },
  };

  if (typeof app.onRingChange === 'function') {
    unsubRing = app.onRingChange(() => {
      if (stopped) return;
      pathname = readActivePathname();
      sharedMode = isSharedModeActive(app, pathname);
      explorerCount = 0;
      if (open) {
        open = false;
        reqGen++;
        activeAbort?.abort();
        activeAbort = null;
      }
      render();
    });
  }

  render();
  return controller;
}
