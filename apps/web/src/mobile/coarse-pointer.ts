// Lightweight pointer/touch/viewport detection for lazy-gating `mobile/shell.ts` off desktop
// cold boots (#6328) without importing the full mobile shell runtime into `boot-shell`.

export interface MobilePointerWindow {
  readonly innerWidth?: number;
  readonly innerHeight?: number;
  readonly navigator?: { readonly maxTouchPoints?: number };
  matchMedia?(query: string): { matches: boolean };
}

/** True on a device whose primary pointer is coarse (a phone or tablet). */
export function isCoarsePointer(
  win: Pick<MobilePointerWindow, 'matchMedia'> | null | undefined,
): boolean {
  if (!win || typeof win.matchMedia !== 'function') return false;
  try {
    return Boolean(win.matchMedia('(pointer: coarse)')?.matches);
  } catch {
    return false;
  }
}

/**
 * True when runtime pointer, touch, and viewport signals indicate a phone or tablet
 * cold boot likely to activate `mobile-shell` synchronously (#6328).
 */
export function isLikelyMobileColdBoot(win: MobilePointerWindow | null | undefined): boolean {
  if (isCoarsePointer(win)) return true;
  const maxTouchPoints = win?.navigator?.maxTouchPoints ?? 0;
  if (maxTouchPoints <= 0) return false;
  const shortSide = Math.min(win?.innerWidth ?? 9999, win?.innerHeight ?? 9999);
  return shortSide < 900;
}
