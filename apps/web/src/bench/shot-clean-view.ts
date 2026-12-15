// Clean View for `?benchShot=1` reference captures (#4739).
// Reference views (`tools/bench/visual`, `--gpu-check`) must show the rendered world only.
// Every HUD pill and panel already hides under `html.aw-clean` / `body.aw-clean`, so setting the
// class before the skeleton boots keeps shots clear of UI flags that become default-on later.

/** Class that hides HUD overlays (Clean View), shared by every `apps/web` panel. */
export const BENCH_SHOT_CLEAN_CLASS = 'aw-clean';

/** Minimal document shape needed to apply Clean View (real `Document` or a test stub). */
export interface CleanViewDocLike {
  readonly documentElement?: { readonly classList?: Pick<DOMTokenList, 'add'> } | null;
  readonly body?: { readonly classList?: Pick<DOMTokenList, 'add'> } | null;
}

export interface BenchFlagLocation {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

/**
 * Default-on arrival/re-aim flags opted out during scripted benchmarks and fixed reference shots
 * unless explicitly requested in `?flags=` (`#4969` turned both default-on, which otherwise lets
 * `app-sector-link-landing` fire an async `setRing` mid-`followPath` and wipe `world.path` without
 * emitting `pathDone`).
 */
export const BENCH_DEFAULT_OPT_OUT_FLAGS = [
  'app-sector-link-landing',
  'first-light',
  'horizon-cues',
] as const;

/**
 * Appends `no-<flag>` opt-outs for scripted `?bench=` runs and `?benchShot=1` captures without
 * overriding explicit caller requests (`<flag>`, `no-<flag>`, or `-<flag>`).
 */
export function applyBenchDefaultOptOuts(
  loc: BenchFlagLocation,
  opts: { readonly bench?: boolean; readonly shotOnly?: boolean },
): BenchFlagLocation {
  const toOptOut: string[] = [];
  if (opts.bench || opts.shotOnly) {
    toOptOut.push(...BENCH_DEFAULT_OPT_OUT_FLAGS);
  }
  if (opts.shotOnly) {
    toOptOut.push('ui-onboarding-and-privacy');
  }
  if (toOptOut.length === 0) return loc;

  const q = new URLSearchParams(loc.search);
  const flags = (q.get('flags') ?? '').split(',').filter(Boolean);
  let changed = false;
  for (const name of toOptOut) {
    if (flags.includes(name) || flags.includes(`no-${name}`) || flags.includes(`-${name}`)) {
      continue;
    }
    flags.push(`no-${name}`);
    changed = true;
  }
  if (!changed) return loc;
  q.set('flags', flags.join(','));
  return { ...loc, search: `?${q.toString()}` };
}

/**
 * Adds Clean View to `<html>` and `<body>` for a bench shot. Returns true when at least one
 * element received the class. Never throws on minimal or detached documents.
 */
export function applyBenchShotCleanView(doc: CleanViewDocLike | null | undefined): boolean {
  if (!doc) return false;
  let applied = false;
  for (const el of [doc.documentElement, doc.body]) {
    try {
      if (el?.classList && typeof el.classList.add === 'function') {
        el.classList.add(BENCH_SHOT_CLEAN_CLASS);
        applied = true;
      }
    } catch {
      // Ignore DOM errors on minimal documents.
    }
  }
  return applied;
}
