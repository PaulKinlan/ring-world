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
