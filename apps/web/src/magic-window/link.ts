// `?look=window` on a shared link (task web-magic-window, design 43): asks for the
// "Look around" button to be shown prominently on arrival. It never starts anything by
// itself (choice MW1). The world address also uses `look`, as `look=<heading>,<pitch>`;
// `window` is not a heading, so the address parser ignores it, and the first time the
// page writes its address the option is gone: it is not part of the saved world address.

export const MAGIC_WINDOW_FLAG = 'magic-window';
export const WINDOW_LOOK_PARAM = 'look';
export const WINDOW_LOOK_VALUE = 'window';

/** True when the link's query asks for the magic window (`?look=window`, any case). */
export function wantsWindowLook(search: string | null | undefined): boolean {
  if (typeof search !== 'string' || search.length === 0) return false;
  try {
    return new URLSearchParams(search)
      .getAll(WINDOW_LOOK_PARAM)
      .some((v) => v.trim().toLowerCase() === WINDOW_LOOK_VALUE);
  } catch {
    return false;
  }
}

/**
 * `href` with the magic window asked for: for a share button to offer. Replaces any
 * `look=<heading>,<pitch>`, since the phone decides where the view points.
 */
export function withWindowLook(href: string, base?: string): string {
  const url = new URL(href, base);
  url.searchParams.delete(WINDOW_LOOK_PARAM);
  url.searchParams.set(WINDOW_LOOK_PARAM, WINDOW_LOOK_VALUE);
  return url.href;
}

let arrivedAsking = false;

/** Remembers, before boot, whether the link asked (the page rewrites its address later). */
export function rememberWindowLookArrival(asked: boolean): void {
  arrivedAsking = asked === true;
}

export function arrivedWithWindowLook(): boolean {
  return arrivedAsking;
}
