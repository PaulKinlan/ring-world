// Is the screen the page is on an HDR screen? The answer changes when the window is
// dragged to another screen or the system HDR switch is flipped, so it is watched.
export const DYNAMIC_RANGE_QUERY = '(dynamic-range: high)';

type MatchMediaHost = Pick<Window, 'matchMedia'> | null | undefined;

/**
 * Calls `cb` once with the current answer and again on every change. Returns a function
 * that stops watching. A browser without the query is a standard screen.
 */
export function watchDynamicRange(
  cb: (screenIsHdr: boolean) => void,
  win: MatchMediaHost = typeof window === 'undefined' ? undefined : window,
): () => void {
  let query: MediaQueryList | undefined;
  try {
    query = typeof win?.matchMedia === 'function' ? win.matchMedia(DYNAMIC_RANGE_QUERY) : undefined;
  } catch {
    query = undefined;
  }
  if (!query) {
    cb(false);
    return () => {};
  }
  const q = query;
  let stopped = false;
  const onChange = (): void => {
    if (!stopped) cb(q.matches === true);
  };
  cb(q.matches === true);
  if (typeof q.addEventListener === 'function') q.addEventListener('change', onChange);
  return () => {
    stopped = true;
    if (typeof q.removeEventListener === 'function') q.removeEventListener('change', onChange);
  };
}
