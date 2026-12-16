// URL path matcher and parser for shared ring repair routes (#4937):
//   - `GET / HEAD /r/:ring/repairs`
//   - `GET        /r/:ring/repairs/events` (SSE live completion notice stream)
//   - `POST       /r/:ring/repairs/:fault/work`
// Carefully disjoint from normal SPA `/r/:ring` and `/r/:ring/:sector` links.

export type ParsedRingRepairsPath =
  | { readonly kind: 'status'; readonly rawRing: string }
  | { readonly kind: 'events'; readonly rawRing: string }
  | { readonly kind: 'work'; readonly rawRing: string; readonly rawFault: string };

const RING_REPAIRS_STATUS_RE = /^\/(?:r|_\/w)\/([^/]+)\/repairs$/;
const RING_REPAIRS_EVENTS_RE = /^\/(?:r|_\/w)\/([^/]+)\/repairs\/events$/;
const RING_REPAIRS_WORK_RE = /^\/(?:r|_\/w)\/([^/]+)\/repairs\/([^/]+)\/work$/;

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 && decoded.length <= 128 && !decoded.includes('/') ? decoded : null;
  } catch {
    return null;
  }
}

/** Fast non-allocating route discriminator used by `router.ts` before SPA `/r/*` fallback. */
export function isRingRepairsPath(pathname: string): boolean {
  return (
    RING_REPAIRS_STATUS_RE.test(pathname) ||
    RING_REPAIRS_EVENTS_RE.test(pathname) ||
    RING_REPAIRS_WORK_RE.test(pathname)
  );
}

/** Parses a matched ring-repairs pathname into its route kind and decoded segments, or `null`. */
export function parseRingRepairsPath(pathname: string): ParsedRingRepairsPath | null {
  const statusMatch = RING_REPAIRS_STATUS_RE.exec(pathname);
  if (statusMatch) {
    const rawRing = safeDecodeSegment(statusMatch[1] ?? '');
    return rawRing ? { kind: 'status', rawRing } : null;
  }
  const eventsMatch = RING_REPAIRS_EVENTS_RE.exec(pathname);
  if (eventsMatch) {
    const rawRing = safeDecodeSegment(eventsMatch[1] ?? '');
    return rawRing ? { kind: 'events', rawRing } : null;
  }
  const workMatch = RING_REPAIRS_WORK_RE.exec(pathname);
  if (workMatch) {
    const rawRing = safeDecodeSegment(workMatch[1] ?? '');
    const rawFault = safeDecodeSegment(workMatch[2] ?? '');
    return rawRing && rawFault ? { kind: 'work', rawRing, rawFault } : null;
  }
  return null;
}
