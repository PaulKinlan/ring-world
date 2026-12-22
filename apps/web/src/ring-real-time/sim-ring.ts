import type { RingPos, RingSpec } from '@arcward/core';
import type { App } from '../app.ts';

/** Set the ring before its clock. In real mode a link time is a preview and a later
 * ring swap anchors itself in the worker; in free mode each ring supplies its time. */
export function sendSimRing(
  sim: NonNullable<App['sim']>,
  spec: RingSpec,
  spawn: RingPos,
  look: readonly [number, number],
  altM: number | undefined,
  clock: { nowMs?: number; timeS?: number },
): void {
  sim.send({
    v: 1,
    type: 'setRing',
    spec,
    spawn,
    look: [look[0], look[1]],
    ...(altM === undefined ? {} : { altM }),
  });
  if (clock.nowMs !== undefined) {
    sim.send({ v: 1, type: 'setClockMode', mode: 'real', nowMs: clock.nowMs });
  }
  if (clock.timeS !== undefined) sim.send({ v: 1, type: 'setTime', timeS: clock.timeS });
}
