// Where the front page leads for a returning player. `main.ts` loads this before the game starts, and only when there is a record, so it stays small; `record.ts` reads the whole record.
import { parseFlags } from '@arcward/core';
import { stripBase, withBase } from '../base-path.ts';

/** Registered in `save-registry/stores.ts` as `day-thread`. */
export const DAY_THREAD_STORAGE_KEY = 'arcward.day-thread.v1';

/** How long a burnt-out fire still counts as home. */
export const COLD_FIRE_HOME_MS = 7 * 86_400_000;

/** A solo ring's address; anything else saved here is not a home. */
export const SOLO_PATH = /^\/r\/[a-z0-9-]+(?:[/?][^#\s]*)?$/;

const SWITCHES = ['flags', 'q', 'telemetry'];

interface HomeMark {
  readonly path?: unknown;
  readonly markedMs?: unknown;
  readonly endsMs?: unknown;
}

/** `path` with the page's own switches (`flags`, `q`, `telemetry`) carried over from `search`. */
export function withPageSwitches(path: string, search: string): string {
  let out = path;
  for (const [key, value] of new URLSearchParams(search)) {
    if (!value || !SWITCHES.includes(key)) continue;
    const kept = encodeURIComponent(value).replace(/%2C/gi, ',');
    out += `${out.includes('?') ? '&' : '?'}${key}=${kept}`;
  }
  return out;
}

/**
 * The player's latest mark that still means something, as an address, or undefined to open a
 * new ring. `/?class=great` and the like ask for a particular new ring and are left alone.
 */
export function homeFromFrontPage(
  pathname: string,
  search: string,
  saved: string | null,
  nowMs: number,
): string | undefined {
  if (pathname !== '/' || !saved) return undefined;
  for (const key of new URLSearchParams(search).keys()) {
    if (!SWITCHES.includes(key)) return undefined;
  }
  try {
    const { fire, grove } = JSON.parse(saved) as { fire?: HomeMark; grove?: HomeMark };
    const lit = fire && nowMs < Number(fire.endsMs) + COLD_FIRE_HOME_MS ? fire : undefined;
    const newest = Number(lit?.markedMs ?? 0) >= Number(grove?.markedMs ?? 0) ? lit : grove;
    const path = String(newest?.path);
    return SOLO_PATH.test(path) ? withPageSwitches(path, search) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Moves the page's address from the front page to the player's home, before the game reads it.
 * `data-came-home` on the page tells `flags/first-light.ts` that no first-steps guide is needed,
 * without it having to load this file.
 */
export function goHome(
  loc: Location = location,
  hist: History = history,
  root: HTMLElement = document.documentElement,
): void {
  const flags = parseFlags(loc.search);
  if (['no-', '-'].some((off) => flags.has(`${off}day-thread`))) return;
  const saved = localStorage.getItem(DAY_THREAD_STORAGE_KEY);
  const home = homeFromFrontPage(stripBase(loc.pathname), loc.search, saved, Date.now());
  if (!home) return;
  hist.replaceState(hist.state, '', withBase(home));
  root.dataset.cameHome = '';
}
