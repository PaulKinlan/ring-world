// Client-side SPA solo-ring navigation & Back/Forward `popstate` sync (Track C Design 65 Phase A.3):
// Switches solo `/r/*` worlds in-place via `pushState` + `app.updateRing` (< 50 ms offline-safe)
// while falling back to `location.assign` for `/w/*`, `/admin`, `/bench/`, cross-origin URLs,
// or runtime-topology query changes (`flags`, `q`, `telemetry`, `dev`, `mode`), rejecting unsafe schemes.
import { parseAddress, randomRingName } from '@arcward/address';
import { absS, floorMod, fromAbsS, parseFlags, type WorldAddress } from '@arcward/core';
import { obs } from '@arcward/obs';
import { parseTerrainVersionParam } from '@arcward/ringspec';
import type { App, AppRingUpdate } from '../app.ts';
import { addressPath, stripBase } from '../base-path.ts';
import { buildRing, placeFromAddress, tAt, timeForT, usesClassAtmosphere } from '../world.ts';

const DEFAULT_DAY_T = 0.38;
const MAX_URL_CHARS = 4096;
const TOPOLOGY_KEYS = ['q', 'telemetry', 'dev', 'mode'] as const;

/** View Transition type token for solo `/r/*` SPA ring swaps (Refs #5374, #4799). */
export const SPA_RING_VIEW_TRANSITION_TYPE = 'ring-swap';
/** Lazily installed `<style>` id for solo SPA ring-swap cross-fade rules. */
export const SPA_RING_VIEW_TRANSITION_STYLE_ID = 'aw-spa-ring-vt-style';
/** Subtle cross-fade duration in milliseconds (`<= 220 ms`). */
export const SPA_RING_VIEW_TRANSITION_DURATION_MS = 180;
const VT_ACTIVE_ATTR = 'data-aw-vt';

// Keep `:active-view-transition-type(...)` and `html[data-aw-vt=...]` in separate rule blocks so
// Chrome 111-124 (without View Transitions Level 2 types) does not invalidate the attribute fallback.
const vtRuleBlock = (sel: string): string =>
  `${sel}::view-transition-group(root),${sel}::view-transition-old(root),${sel}::view-transition-new(root){animation-duration:${SPA_RING_VIEW_TRANSITION_DURATION_MS}ms;animation-timing-function:ease-out;pointer-events:none}` +
  `${sel}::view-transition-old(root){animation-name:aw-ring-swap-out}` +
  `${sel}::view-transition-new(root){animation-name:aw-ring-swap-in}` +
  `@media (prefers-reduced-motion:reduce),(forced-colors:active){${sel}::view-transition-group(root),${sel}::view-transition-old(root),${sel}::view-transition-new(root){animation-duration:0.01ms}}`;

export const SPA_RING_VIEW_TRANSITION_CSS =
  `${vtRuleBlock(`html[${VT_ACTIVE_ATTR}="${SPA_RING_VIEW_TRANSITION_TYPE}"]`)}` +
  `${vtRuleBlock(`:active-view-transition-type(${SPA_RING_VIEW_TRANSITION_TYPE})`)}` +
  `@keyframes aw-ring-swap-out{from{opacity:1}to{opacity:0}}` +
  `@keyframes aw-ring-swap-in{from{opacity:0}to{opacity:1}}`;

export interface SpaViewTransitionLike {
  readonly ready?: Promise<unknown>;
  readonly updateCallbackDone?: Promise<unknown>;
  readonly finished?: Promise<unknown>;
  skipTransition?: () => void;
}
export type SpaStartViewTransitionFn = (
  callbackOrOptions:
    | (() => void | Promise<void>)
    | { update: () => void | Promise<void>; types?: string[] },
) => SpaViewTransitionLike;
export type SpaViewTransitionDocument = Partial<
  Pick<Document, 'visibilityState' | 'head' | 'createElement' | 'getElementById' | 'querySelector'>
> & {
  readonly defaultView?: Partial<Pick<Window, 'matchMedia'>> | null;
  readonly documentElement?: Partial<
    Pick<Element, 'classList' | 'setAttribute' | 'removeAttribute'>
  > | null;
  readonly body?: Partial<Pick<Element, 'classList'>> | null;
  startViewTransition?: SpaStartViewTransitionFn;
};
export type SpaViewTransitionSkipReason =
  | 'disabled'
  | 'unsupported'
  | 'hidden'
  | 'reduced-motion'
  | 'forced-colors'
  | 'clean-view'
  | 'reentrant';

export type SpaNavOutcome = 'spa' | 'reload' | 'rejected';
export type SpaLocationLike = Partial<
  Pick<Location, 'href' | 'origin' | 'pathname' | 'search' | 'hash' | 'assign' | 'reload'>
>;
export type SpaWindowLike = {
  readonly location?: SpaLocationLike | null;
  readonly history?: Partial<Pick<History, 'state' | 'pushState'>> | null;
  readonly document?: SpaViewTransitionDocument | null;
} & Partial<Pick<Window, 'addEventListener' | 'removeEventListener' | 'matchMedia'>>;
export type SpaNavAppLike = Pick<
  App,
  'address' | 'flags' | 'spec' | 'hub' | 'updateRing' | 'readCurrentView'
>;
export interface NavigateRingOptions {
  readonly app?: SpaNavAppLike | null;
  readonly win?: SpaWindowLike | null;
  readonly doc?: SpaViewTransitionDocument | null;
  readonly keepView?: boolean;
  readonly pushHistory?: boolean;
  readonly viewTransition?: boolean;
  readonly random?: () => number;
}

const popstateRegisteredWins = new WeakSet<object>();
const popstateStates = new WeakMap<
  object,
  { app: SpaNavAppLike; activeHref: string; refs: number; readonly handler: () => void }
>();
const latestNavSeq = new WeakMap<object, number>();
const activeRingTransitions = new WeakMap<object, SpaViewTransitionLike>();
const runningRingTransitions = new WeakSet<object>();

const safeRun = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};
const defaultWin = (): SpaWindowLike | null =>
  safeRun(() =>
    typeof window !== 'undefined'
      ? (window as unknown as SpaWindowLike)
      : { location: globalThis.location },
  ) ?? null;

function parseHttpUrl(raw: string, baseOrigin?: string): URL | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_CHARS || /^(?:\/\/|\/\\)/.test(trimmed)) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return null;
  }
  try {
    const u = baseOrigin ? new URL(trimmed, baseOrigin) : new URL(trimmed);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password
      ? u
      : null;
  } catch {
    return null;
  }
}

function readLocUrl(loc: SpaLocationLike | string | null | undefined): URL | null {
  if (typeof loc === 'string') return parseHttpUrl(loc);
  if (!loc || typeof loc !== 'object') return null;
  if (typeof loc.href === 'string' && loc.href.trim()) return parseHttpUrl(loc.href);
  const origin =
    typeof loc.origin === 'string' && loc.origin.trim() ? loc.origin : 'https://arcward.app';
  return parseHttpUrl(`${loc.pathname || '/'}${loc.search ?? ''}${loc.hash ?? ''}`, origin);
}

const isSoloRing = (u: URL): boolean => {
  const path = stripBase(u.pathname);
  return (
    path === '/' ||
    (path.toLowerCase().startsWith('/r/') && !('error' in parseAddress(`${path}${u.search}`)))
  );
};

/**
 * Returns `true` when `targetUrl` can swap solo `/r/*` rings in-place via `app.updateRing`
 * without changing origin, leaving solo `/r/` mode, or altering `flags`, `q`, `telemetry`,
 * `dev`, or `mode`.
 */
export function canSpaNavigateRing(
  targetUrl: string,
  currentLocation: SpaLocationLike | string | null | undefined = defaultWin()?.location,
): boolean {
  const cur = readLocUrl(currentLocation);
  const dest = cur ? parseHttpUrl(targetUrl, cur.origin) : null;
  if (!cur || !dest || dest.origin !== cur.origin || !isSoloRing(cur) || !isSoloRing(dest))
    return false;
  const aFlags = parseFlags(cur.search);
  const bFlags = parseFlags(dest.search);
  if (aFlags.size !== bFlags.size) return false;
  for (const f of aFlags) if (!bFlags.has(f)) return false;
  return TOPOLOGY_KEYS.every(
    (k) => cur.searchParams.getAll(k).join('\0') === dest.searchParams.getAll(k).join('\0'),
  );
}

const canHotSwap = (
  app: SpaNavAppLike | null | undefined,
  destHref: string,
  fromLoc: SpaLocationLike | string | null | undefined,
): app is SpaNavAppLike =>
  Boolean(
    app &&
      app.address?.shared !== true &&
      app.spec &&
      typeof app.updateRing === 'function' &&
      canSpaNavigateRing(destHref, fromLoc),
  );

function appendTerrainVersion(url: string, terrainVersion: 1 | 2 | undefined): string {
  if (terrainVersion === undefined) return url;
  const hashIdx = url.indexOf('#');
  const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
  if (/[?&]terrainVersion=/.test(base)) return url;
  return `${base}${base.includes('?') ? '&' : '?'}terrainVersion=${terrainVersion}${hash}`;
}

function buildUpdate(
  dest: URL,
  app: SpaNavAppLike,
  opts: NavigateRingOptions,
): { update: AppRingUpdate; canonicalUrl: string } | null {
  if (!app.spec) return null;
  const rand = typeof opts.random === 'function' ? opts.random : Math.random;
  const destPath = stripBase(dest.pathname);
  const rawAddr =
    destPath === '/'
      ? parseAddress(`/r/${randomRingName(rand)}${dest.search}`)
      : parseAddress(`${destPath}${dest.search}`);
  if ('error' in rawAddr) return null;
  const parsed: WorldAddress =
    destPath === '/'
      ? { ...rawAddr, overrides: { ringClass: 'small', ...rawAddr.overrides } }
      : rawAddr;

  const activeFlags = Array.isArray(app.flags) ? app.flags : parsed.flags;
  const urlGen =
    parsed.overrides.generator === undefined &&
    typeof parsed.gen === 'string' &&
    /^[a-z][a-z0-9-]*$/i.test(parsed.gen)
      ? parsed.gen.toLowerCase()
      : undefined;
  const overrides = urlGen ? { ...parsed.overrides, generator: urlGen } : parsed.overrides;
  const explicitTerrainVersion = parseTerrainVersionParam(dest.searchParams.get('terrainVersion'));
  const resolvedTerrainVersion: 1 | 2 | undefined =
    explicitTerrainVersion ?? (destPath === '/' ? 2 : undefined);
  const classAtmosphere = usesClassAtmosphere(parsed, activeFlags);
  const buildOpts =
    classAtmosphere || resolvedTerrainVersion === 2
      ? {
          ...(classAtmosphere && { classAtmosphere: true }),
          ...(resolvedTerrainVersion === 2 && { terrainVersion: 2 as const }),
        }
      : undefined;
  const { spec, corrected } = buildRing(parsed.ring, overrides, buildOpts);
  let address: WorldAddress = { ...parsed, overrides: corrected };
  if (address.gen === spec.gen || address.gen === 'ring-v1') delete address.gen;

  let place = placeFromAddress(spec, address);
  if (!place) {
    const { sector: _s, x: _x, y: _y, ...withoutSector } = address;
    address = withoutSector;
    place = placeFromAddress(spec, address);
  }
  if (!place) return null;

  const curView = safeRun(() => app.readCurrentView?.()) ?? null;
  const keepView = opts.keepView === true;
  let { pos: spawn, look, altM } = place;
  let mode: 'walk' | 'fly' = curView?.mode ?? (activeFlags.includes('fly') ? 'fly' : 'walk');
  let dayFrac = address.t ?? DEFAULT_DAY_T;
  if (keepView && curView) {
    const oldC =
      Number.isFinite(app.spec.circumferenceM) && app.spec.circumferenceM > 0
        ? app.spec.circumferenceM
        : 1;
    const newC =
      Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
    const rawS = absS(curView.pos);
    const maxU = Math.max(0, Number.isFinite(spec.widthM) ? spec.widthM * 0.48 : 0);
    const safeU = Number.isFinite(curView.pos.u)
      ? Math.min(maxU, Math.max(-maxU, curView.pos.u))
      : 0;
    spawn = fromAbsS(
      ((Number.isFinite(rawS) ? floorMod(rawS, oldC) : 0) / oldC) * newC,
      newC,
      safeU,
      0,
    );
    look = [curView.look[0], curView.look[1]];
    mode = curView.mode;
    altM = curView.mode === 'fly' ? curView.pos.h : undefined;
    if (address.t === undefined) dayFrac = tAt(app.spec, curView.pos, curView.timeS, activeFlags);
  }
  return {
    update: {
      spec,
      address,
      spawn,
      look: [look[0], look[1]],
      timeS: timeForT(spec, spawn, dayFrac, activeFlags),
      ...(altM !== undefined ? { altM } : {}),
      mode,
      fromClass: app.spec.ringClass,
      toClass: spec.ringClass,
      keepView,
    },
    canonicalUrl:
      destPath === '/'
        ? appendTerrainVersion(`${addressPath(address)}${dest.hash}`, resolvedTerrainVersion)
        : `${dest.pathname}${dest.search}${dest.hash}`,
  };
}

/**
 * Installs an idempotent `WeakSet`-guarded `popstate` listener on `win` so browser Back/Forward
 * hops within the same runtime topology run `app.updateRing` without duplicate `pushState`, and
 * reloads if the popped URL crossed a topology boundary.
 */
export function installSpaPopstateSync(
  app: SpaNavAppLike | null | undefined,
  win: SpaWindowLike | null | undefined = defaultWin(),
): () => void {
  if (!app || !win || typeof win !== 'object' || typeof win.addEventListener !== 'function')
    return () => {};
  const activeUrl = readLocUrl(win.location)?.href ?? 'https://arcward.app/';
  let state = popstateStates.get(win);
  if (!state || !popstateRegisteredWins.has(win)) {
    const handler = () => {
      const curState = popstateStates.get(win);
      const targetUrl = curState ? readLocUrl(win.location) : null;
      if (!curState || !targetUrl) return;
      if (canHotSwap(curState.app, targetUrl.href, curState.activeHref)) {
        navigateRingUrl(targetUrl.href, { app: curState.app, win, pushHistory: false });
        return;
      }
      safeRun(() =>
        typeof win.location?.reload === 'function'
          ? win.location.reload()
          : win.location?.assign?.(targetUrl.href),
      );
    };
    state = { app, activeHref: activeUrl, refs: 1, handler };
    popstateStates.set(win, state);
    popstateRegisteredWins.add(win);
    safeRun(() => win.addEventListener?.('popstate', handler as EventListener));
  } else if (state.app !== app) {
    state.app = app;
    state.activeHref = activeUrl;
    state.refs = 1;
  } else {
    state.refs += 1;
  }

  let undone = false;
  return () => {
    if (undone) return;
    undone = true;
    const curState = popstateStates.get(win);
    if (!curState || curState.app !== app) return;
    if (--curState.refs <= 0) {
      popstateRegisteredWins.delete(win);
      popstateStates.delete(win);
      safeRun(() => win.removeEventListener?.('popstate', curState.handler as EventListener));
    }
  };
}

function safeMatchMedia(
  win: Partial<Pick<Window, 'matchMedia'>> | null | undefined,
  query: string,
): boolean {
  return safeRun(() => Boolean(win?.matchMedia?.(query)?.matches)) ?? false;
}

function isCleanViewDoc(doc: SpaViewTransitionDocument | null | undefined): boolean {
  if (!doc) return false;
  return (
    safeRun(
      () =>
        Boolean(doc.documentElement?.classList?.contains?.('aw-clean')) ||
        Boolean(doc.body?.classList?.contains?.('aw-clean')) ||
        doc.querySelector?.('.aw-ui.aw-clean, .aw-clean') != null,
    ) ?? false
  );
}

function hasCleanQuery(u: URL | null | undefined): boolean {
  if (!u) return false;
  const clean = u.searchParams.get('clean')?.trim().toLowerCase();
  if (clean === '1' || clean === 'true') return true;
  return u.searchParams.get('benchShot')?.trim() === '1';
}

function hasReducedMotion(
  doc: SpaViewTransitionDocument,
  win: Partial<Pick<Window, 'matchMedia'>> | null | undefined,
): boolean {
  const classReduced =
    safeRun(
      () =>
        Boolean(doc.documentElement?.classList?.contains?.('aw-reduced-motion')) ||
        Boolean(doc.body?.classList?.contains?.('aw-reduced-motion')),
    ) ?? false;
  return classReduced || safeMatchMedia(win, '(prefers-reduced-motion: reduce)');
}

function resolveDoc(
  win: SpaWindowLike | null,
  opts: NavigateRingOptions,
): SpaViewTransitionDocument | null {
  if (opts.doc !== undefined) return opts.doc ?? null;
  if (win && 'document' in win) return win.document ?? null;
  if (opts.win !== undefined) {
    if (
      typeof window !== 'undefined' &&
      (win as unknown) === window &&
      typeof document !== 'undefined'
    )
      return document as unknown as SpaViewTransitionDocument;
    return null;
  }
  return typeof document !== 'undefined'
    ? (document as unknown as SpaViewTransitionDocument)
    : null;
}

/**
 * Evaluates whether a progressive `document.startViewTransition` ring-swap cross-fade may run,
 * gating off unsupported browsers, hidden tabs, `prefers-reduced-motion: reduce`,
 * `forced-colors: active`, Clean View (active or transitioning via URL), and re-entrant swaps.
 */
export function evaluateSpaRingViewTransition(opts?: {
  readonly doc?: SpaViewTransitionDocument | null;
  readonly win?: SpaWindowLike | null;
  readonly curLoc?: URL | null;
  readonly dest?: URL | null;
  readonly disabled?: boolean;
}):
  | { readonly enabled: true; readonly doc: SpaViewTransitionDocument }
  | { readonly enabled: false; readonly reason: SpaViewTransitionSkipReason } {
  if (opts?.disabled === true) return { enabled: false, reason: 'disabled' };
  const doc = opts?.doc ?? null;
  if (!doc || typeof doc.startViewTransition !== 'function')
    return { enabled: false, reason: 'unsupported' };
  const vis = safeRun(() => doc.visibilityState);
  if (vis !== undefined && vis !== 'visible') return { enabled: false, reason: 'hidden' };
  const mediaWin = opts?.win ?? doc.defaultView ?? null;
  if (hasReducedMotion(doc, mediaWin)) return { enabled: false, reason: 'reduced-motion' };
  if (safeMatchMedia(mediaWin, '(forced-colors: active)'))
    return { enabled: false, reason: 'forced-colors' };
  if (isCleanViewDoc(doc) || hasCleanQuery(opts?.curLoc) || hasCleanQuery(opts?.dest))
    return { enabled: false, reason: 'clean-view' };
  if (runningRingTransitions.has(doc)) return { enabled: false, reason: 'reentrant' };
  return { enabled: true, doc };
}

function ensureRingViewTransitionStyle(doc: SpaViewTransitionDocument): void {
  safeRun(() => {
    if (!doc.head || typeof doc.createElement !== 'function') return;
    if (doc.getElementById?.(SPA_RING_VIEW_TRANSITION_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = SPA_RING_VIEW_TRANSITION_STYLE_ID;
    style.textContent = SPA_RING_VIEW_TRANSITION_CSS;
    doc.head.appendChild(style);
  });
}

function clearVtAttr(doc: SpaViewTransitionDocument): void {
  safeRun(() => doc.documentElement?.removeAttribute?.(VT_ACTIVE_ATTR));
}

function settleQuietly(promise: Promise<unknown> | undefined): Promise<void> {
  if (!promise || typeof promise.then !== 'function') return Promise.resolve();
  return promise.then(
    () => undefined,
    () => undefined,
  );
}

function runSpaRingViewTransition(
  applySwap: () => void,
  opts: {
    readonly doc: SpaViewTransitionDocument | null;
    readonly win: SpaWindowLike | null;
    readonly curLoc: URL | null;
    readonly dest: URL;
    readonly disabled: boolean;
  },
): void {
  const gate = evaluateSpaRingViewTransition(opts);
  if (!gate.enabled) {
    applySwap();
    return;
  }
  const { doc } = gate;
  ensureRingViewTransitionStyle(doc);

  const prev = activeRingTransitions.get(doc);
  if (prev) {
    activeRingTransitions.delete(doc);
    safeRun(() => prev.skipTransition?.());
  }

  safeRun(() => doc.documentElement?.setAttribute?.(VT_ACTIVE_ATTR, SPA_RING_VIEW_TRANSITION_TYPE));

  let invoked = false;
  let transition: SpaViewTransitionLike | undefined;
  const runUpdate = (): void => {
    if (invoked) return;
    invoked = true;
    runningRingTransitions.add(doc);
    try {
      applySwap();
      if (isCleanViewDoc(doc)) safeRun(() => transition?.skipTransition?.());
    } finally {
      runningRingTransitions.delete(doc);
    }
  };

  try {
    const start = doc.startViewTransition as SpaStartViewTransitionFn;
    try {
      transition = start.call(doc, { update: runUpdate, types: [SPA_RING_VIEW_TRANSITION_TYPE] });
    } catch {
      if (!invoked) {
        transition = start.call(doc, runUpdate);
      }
    }
  } catch {
    clearVtAttr(doc);
    if (!invoked) applySwap();
    return;
  }

  if (!transition || typeof transition !== 'object') {
    clearVtAttr(doc);
    if (!invoked) applySwap();
    return;
  }

  activeRingTransitions.set(doc, transition);
  const cleanup = () => {
    if (activeRingTransitions.get(doc) === transition) {
      activeRingTransitions.delete(doc);
      clearVtAttr(doc);
    }
  };
  if (invoked && isCleanViewDoc(doc)) {
    safeRun(() => transition.skipTransition?.());
    cleanup();
    return;
  }
  void settleQuietly(transition.ready);
  void settleQuietly(transition.updateCallbackDone);
  void settleQuietly(transition.finished).finally(cleanup);
}

/**
 * Navigates cleanly to `targetUrl`: rejects non-HTTP(S) schemes (`javascript:`, `data:`), uses
 * `< 50 ms` SPA `pushState` + `app.updateRing` (progressively wrapped in a `<= 220 ms`
 * `ring-swap` View Transition when safe & supported) when same-origin solo-ring topology matches
 * and `app.spec` + `app.updateRing` are ready, and otherwise falls back to `win.location.assign`.
 */
export function navigateRingUrl(targetUrl: string, opts: NavigateRingOptions = {}): SpaNavOutcome {
  const win = opts.win !== undefined ? opts.win : defaultWin();
  const curLoc = readLocUrl(win?.location);
  const dest = parseHttpUrl(targetUrl, curLoc?.origin);
  if (!dest) return 'rejected';

  const app = opts.app ?? null;
  const built = canHotSwap(app, dest.href, curLoc) ? buildUpdate(dest, app, opts) : null;
  if (!built || !app) {
    const url = curLoc && dest.origin === curLoc.origin ? targetUrl : dest.href;
    safeRun(() => win?.location?.assign?.(url));
    return 'reload';
  }
  const seq = (latestNavSeq.get(app) ?? 0) + 1;
  latestNavSeq.set(app, seq);
  if (win && typeof win.addEventListener === 'function') {
    if (!popstateRegisteredWins.has(win) || popstateStates.get(win)?.app !== app)
      installSpaPopstateSync(app, win);
    const st = popstateStates.get(win);
    if (st) st.activeHref = dest.href;
  }
  if (opts.pushHistory !== false)
    safeRun(() => win?.history?.pushState?.(null, '', built.canonicalUrl));
  let applied = false;
  const applySwap = (): void => {
    if (applied) return;
    applied = true;
    if (latestNavSeq.get(app) !== seq) return;
    const t0 = performance.now();
    app.updateRing?.(built.update);
    const elapsedMs = Math.max(0, performance.now() - t0);
    if (app.hub) safeRun(() => obs.hist('nav.spa_ring_hop_ms').add(elapsedMs));
  };
  runSpaRingViewTransition(applySwap, {
    doc: resolveDoc(win, opts),
    win,
    curLoc,
    dest,
    disabled: opts.viewTransition === false,
  });
  return 'spa';
}
