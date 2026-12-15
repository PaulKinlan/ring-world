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

export type SpaNavOutcome = 'spa' | 'reload' | 'rejected';
export type SpaLocationLike = Partial<
  Pick<Location, 'href' | 'origin' | 'pathname' | 'search' | 'hash' | 'assign' | 'reload'>
>;
export type SpaWindowLike = {
  readonly location?: SpaLocationLike | null;
  readonly history?: Partial<Pick<History, 'state' | 'pushState'>> | null;
} & Partial<Pick<Window, 'addEventListener' | 'removeEventListener'>>;
export type SpaNavAppLike = Pick<
  App,
  'address' | 'flags' | 'spec' | 'hub' | 'updateRing' | 'readCurrentView'
>;
export interface NavigateRingOptions {
  readonly app?: SpaNavAppLike | null;
  readonly win?: SpaWindowLike | null;
  readonly keepView?: boolean;
  readonly pushHistory?: boolean;
  readonly random?: () => number;
}

const popstateRegisteredWins = new WeakSet<object>();
const popstateStates = new WeakMap<
  object,
  { app: SpaNavAppLike; activeHref: string; refs: number; readonly handler: () => void }
>();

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
    if (address.t === undefined) dayFrac = tAt(app.spec, curView.pos, curView.timeS);
  }
  return {
    update: {
      spec,
      address,
      spawn,
      look: [look[0], look[1]],
      timeS: timeForT(spec, spawn, dayFrac),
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

/**
 * Navigates cleanly to `targetUrl`: rejects non-HTTP(S) schemes (`javascript:`, `data:`), uses
 * `< 50 ms` SPA `pushState` + `app.updateRing` when same-origin solo-ring topology matches and
 * `app.spec` + `app.updateRing` are ready, and otherwise falls back to `win.location.assign`.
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
  if (win && typeof win.addEventListener === 'function') {
    if (!popstateRegisteredWins.has(win) || popstateStates.get(win)?.app !== app)
      installSpaPopstateSync(app, win);
    const st = popstateStates.get(win);
    if (st) st.activeHref = dest.href;
  }
  if (opts.pushHistory !== false)
    safeRun(() => win?.history?.pushState?.(null, '', built.canonicalUrl));
  const t0 = performance.now();
  app.updateRing?.(built.update);
  const elapsedMs = Math.max(0, performance.now() - t0);
  if (app.hub) safeRun(() => obs.hist('nav.spa_ring_hop_ms').add(elapsedMs));
  return 'spa';
}
