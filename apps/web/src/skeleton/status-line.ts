// Fallback walking-skeleton status line mounted only when no UI flag sets `replacesSkeletonHud` (#6403).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { App } from '../app.ts';
import { addressFromView } from '../world.ts';

/** The mode line's text for one `view` message and the speed measured since the last. */
export function statusText(
  mode: 'walk' | 'fly',
  speedMps: number,
  heightM: number,
  place: string,
): string {
  const safePlace = typeof place === 'string' ? place : '';
  if (mode === 'walk') return `Walking · ${safePlace} · F flies`;
  const safeSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const safeHeight = Number.isFinite(heightM) ? heightM : 0;
  const speed =
    safeSpeed >= 1000
      ? `${(safeSpeed / 1000).toFixed(safeSpeed >= 1e4 ? 0 : 1)} km/s`
      : `${safeSpeed.toFixed(0)} m/s`;
  return `Flying ${speed} · height ${safeHeight.toFixed(1)} m · ${safePlace} · scroll changes speed, F walks`;
}

function finitePosition(p: RingPos): boolean {
  return (
    Number.isFinite(p.ts0) && Number.isFinite(p.s) && Number.isFinite(p.u) && Number.isFinite(p.h)
  );
}

function safeWrappedDeltaS(prev: RingPos, next: RingPos, circumferenceM: number): number {
  try {
    const direct = deltaPosS(prev, next, circumferenceM);
    if (Number.isFinite(direct)) return direct;
  } catch {
    // Non-quantised circumferences throw RangeError in deltaPosS; fall through to modular wrap.
  }
  const tiles = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tiles) || tiles <= 0) return 0;
  const prevS = floorMod(
    floorMod(prev.ts0, tiles) * TILE_BASE_M + floorMod(prev.s, circumferenceM),
    circumferenceM,
  );
  const nextS = floorMod(
    floorMod(next.ts0, tiles) * TILE_BASE_M + floorMod(next.s, circumferenceM),
    circumferenceM,
  );
  const half = circumferenceM * 0.5;
  let d = nextS - prevS;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return Number.isFinite(d) ? d : 0;
}

/** Speed (m/s) between two `view` samples, wrapping shortest distance across the `s = 0` seam. */
export function viewSpeedMps(
  prev: { readonly pos: RingPos; readonly t: number },
  next: { readonly pos: RingPos; readonly t: number },
  circumferenceM?: number,
): number {
  if (!prev?.pos || !next?.pos || !Number.isFinite(prev.t) || !Number.isFinite(next.t)) return 0;
  const dtMs = next.t - prev.t;
  if (!(dtMs > 0) || !Number.isFinite(dtMs)) return 0;
  if (!finitePosition(prev.pos) || !finitePosition(next.pos)) return 0;
  const ds =
    circumferenceM !== undefined && circumferenceM > 0 && Number.isFinite(circumferenceM)
      ? safeWrappedDeltaS(prev.pos, next.pos, circumferenceM)
      : (next.pos.ts0 - prev.pos.ts0) * TILE_BASE_M + (next.pos.s - prev.pos.s);
  const d = Math.hypot(ds, next.pos.u - prev.pos.u, next.pos.h - prev.pos.h);
  if (!Number.isFinite(d)) return 0;
  const speed = (d / dtMs) * 1000;
  return Number.isFinite(speed) ? speed : 0;
}

/**
 * A line at the bottom of the page with the mode, speed and place, from sim's `view`
 * messages (twice a second), so pressing F or scrolling visibly does something even on
 * an endless grid that looks the same everywhere.
 */
export function statusLine(app: App, parent: HTMLElement): () => void {
  const el = document.createElement('div');
  el.id = 'skeleton-status';
  el.setAttribute('role', 'status');
  el.style.cssText =
    'position:fixed;left:0.75rem;bottom:0.75rem;padding:0.35rem 0.6rem;border-radius:5px;' +
    'font:13px/1.3 system-ui,sans-serif;color:#fff;background:#000a;pointer-events:none;z-index:2';
  parent.append(el);
  let last: { pos: RingPos; t: number } | undefined;
  let speed = 0;
  const off = app.sim?.on('view', (m) => {
    if (!m?.pos) return;
    const t = performance.now();
    const finitePos = finitePosition(m.pos);
    if (finitePos) {
      const cur = { pos: m.pos, t };
      if (last && t > last.t) {
        speed = viewSpeedMps(last, cur, app.spec?.circumferenceM);
      }
      last = cur;
    }
    let a = app.address;
    if (app.spec && finitePos) {
      try {
        a = addressFromView(app.spec, app.address, m);
      } catch {
        a = app.address;
      }
    }
    const place = a.sector
      ? `${a.sector} ${(a.x ?? 0).toFixed(3)}, ${(a.y ?? 0).toFixed(3)} km`
      : '';
    el.textContent = statusText(m.mode, speed, m.pos.h, place);
    el.dataset.mode = m.mode;
  });
  return () => {
    try {
      off?.();
    } catch {
      // Ignore sim listener teardown errors so status DOM still cleans up.
    }
    try {
      el.remove();
    } catch {
      // Ignore DOM removal errors.
    }
  };
}
