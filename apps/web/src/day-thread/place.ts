// Where a mark is and how to come back to it: the saved address of a home, and distances and directions on the ring.
import { formatAddress } from '@arcward/address';
import { deltaPosS, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import { spectacleDayFraction } from '@arcward/light';
import type { App } from '../app.ts';
import { addressFromView } from '../world.ts';
import type { MarkPos } from './marks.ts';

/** How far ahead of the player an offered fire is lit, metres. */
export const FIRE_AHEAD_M = 3.5;
/** Seconds of ring time before dusk that a fire's home opens at, so its light shows. */
const BEFORE_DUSK_S = 20;
const LOOK_DOWN_RAD = -0.12;

export function distanceM(a: MarkPos, b: MarkPos, spec: Pick<RingSpec, 'circumferenceM'>): number {
  return Math.hypot(deltaPosS(a, b, spec.circumferenceM), b.u - a.u);
}

/** The point `metres` from `pos` along `yaw` (0 is spinward), at the same height. */
export function pointAlong(pos: RingPos, yaw: number, metres: number, spec: RingSpec): RingPos {
  return normalisePos(
    {
      ts0: pos.ts0,
      s: pos.s + Math.cos(yaw) * metres,
      u: pos.u + Math.sin(yaw) * metres,
      h: pos.h,
    },
    spec.circumferenceM,
  );
}

/**
 * The address a player comes home to: beside the mark, without flags. A fire's home faces the
 * fire at dusk; when the ring keeps real time the address carries no time and opens at now.
 */
export function homePath(
  app: Pick<App, 'spec' | 'address' | 'flags' | 'readCurrentView' | 'ringRealTime'>,
  mark: { readonly kind: 'fire' | 'grove'; readonly pos: MarkPos },
  search: string,
): string | undefined {
  const { spec, address } = app;
  const view = app.readCurrentView?.();
  if (!spec || !address || !view) return undefined;
  let { pos } = view;
  let look: [number, number] = [view.look[0], view.look[1]];
  if (mark.kind === 'fire') {
    const away = distanceM(pos, mark.pos, spec);
    if (away < FIRE_AHEAD_M / 2 || away > 2 * FIRE_AHEAD_M) {
      pos = pointAlong({ ...mark.pos }, look[0] + Math.PI, FIRE_AHEAD_M, spec);
    }
    const ds = deltaPosS(pos, mark.pos, spec.circumferenceM);
    look = [Math.atan2(mark.pos.u - pos.u, ds), LOOK_DOWN_RAD];
  }
  const a = addressFromView(spec, address, { pos, look, timeS: view.timeS }, app.flags);
  a.flags = [];
  if (app.ringRealTime) delete a.t;
  else if (mark.kind === 'fire') a.t = spectacleDayFraction(spec, 'dusk', BEFORE_DUSK_S);
  const path = formatAddress(a);
  // The page keeps these two beside the address: they choose the ring's shape and its ground.
  const from = new URLSearchParams(search);
  const kept = ['cylinder', 'terrainVersion']
    .filter((key) => /^[a-z0-9-]{1,32}$/i.test(from.get(key) ?? ''))
    .map((key) => `${key}=${from.get(key)}`);
  return kept.length ? `${path}${path.includes('?') ? '&' : '?'}${kept.join('&')}` : path;
}
