// Zero-dependency path matcher for Ring of the Day shared atlas routes (#4922).
// Kept separate from `route.ts` so `router.ts` can match `/day/:date/(atlas|survey|postcard...)`
// without eagerly pulling `@arcward/worldgen` into unrelated Worker requests.

export type DayAtlasAction =
  | { readonly kind: 'atlas'; readonly rawDate: string }
  | { readonly kind: 'survey'; readonly rawDate: string }
  | { readonly kind: 'postcard-create'; readonly rawDate: string }
  | { readonly kind: 'postcard-get'; readonly rawDate: string; readonly rawPostcardId: string };

const DAY_PREFIX = '/day/';

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * Parses a day-atlas API pathname:
 * - `/day/:date/atlas`
 * - `/day/:date/survey`
 * - `/day/:date/postcard`
 * - `/day/:date/postcard/:postcardId`
 *
 * Returns `null` for HTML `/day`, `/day/`, `/day/today`, `/day/:date`, or any unknown subpath.
 */
export function parseDayAtlasPath(pathname: string): DayAtlasAction | null {
  if (typeof pathname !== 'string' || !pathname.startsWith(DAY_PREFIX)) return null;
  const trimmed = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const rest = trimmed.slice(DAY_PREFIX.length);
  const segs = rest.split('/');
  if (segs.length === 2) {
    const rawDate = safeDecode(segs[0] ?? '');
    const sub = segs[1];
    if (rawDate === null || rawDate === '') return null;
    if (sub === 'atlas') return { kind: 'atlas', rawDate };
    if (sub === 'survey') return { kind: 'survey', rawDate };
    if (sub === 'postcard') return { kind: 'postcard-create', rawDate };
    return null;
  }
  if (segs.length === 3 && segs[1] === 'postcard') {
    const rawDate = safeDecode(segs[0] ?? '');
    const rawPostcardId = safeDecode(segs[2] ?? '');
    if (rawDate === null || rawDate === '' || rawPostcardId === null || rawPostcardId === '') {
      return null;
    }
    return { kind: 'postcard-get', rawDate, rawPostcardId };
  }
  return null;
}

/** True when `pathname` targets a Ring of the Day shared-atlas API route. */
export function isDayAtlasPath(pathname: string): boolean {
  return parseDayAtlasPath(pathname) !== null;
}
