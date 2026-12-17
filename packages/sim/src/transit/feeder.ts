// Opt-in authority for one commissioned local shuttle, not a transit graph edge.
import { absS, deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { ringNowS } from '../clock/clock.ts';
import type { World } from '../core/types.ts';
import { isTransitPosOnOptionBWindow } from './option-b.ts';
import {
  createTransitTimetableSample,
  sampleCorridorTimetableInto,
  TRANSIT_LINE_TIMETABLE,
} from './relay.ts';
import { WORLDGEN_TRANSIT_SOURCE } from './source.ts';

export type FeederStop = 'hub' | 'lookout';
type Pads = Readonly<Record<FeederStop, Readonly<RingPos>>>;

/** Trusted, synchronous host hooks. Never derive these answers from a rider message. */
export interface FeederHost {
  /** Survey still valid: loaded ground, capsule, return path and aerial corridor clear. */
  clear(stop: FeederStop): boolean;
  /** Reserve exclusive movement control for an eligible, grounded rider or reject. */
  claim(rider: string): boolean;
  /** Persist a safe recovery for this ring on shutdown; never move a new-ring avatar. */
  recover(rider: string, origin: FeederStop): void;
  /** Atomically place (or persist for a disconnected rider); false leaves them aboard. */
  land(rider: string, stop: FeederStop): boolean;
}

export interface FeederSnapshot {
  readonly sequence: number;
  readonly closed: boolean;
  readonly craft: 'sky-gondola' | 'solar-dirigible';
  readonly pads: Pads;
  readonly trip: string;
  readonly from: FeederStop;
  readonly departS: number;
  readonly arriveS: number;
  readonly boarding: boolean;
  readonly seats: readonly (string | null)[];
}

/** Normalized leg position for a late observer, independent of local animation time. */
export function feederProgress(leg: FeederSnapshot, nowS: number): number {
  return Math.max(0, Math.min(1, (nowS - leg.departS) / (leg.arriveS - leg.departS)));
}

function opposite(stop: FeederStop): FeederStop {
  return stop === 'hub' ? 'lookout' : 'hub';
}

/** One authority per ring/hub. Pads are surveyed feet positions supplied by the host. */
export function createFeederAuthority(world: World, hubId: string, survey: Pads, host: FeederHost) {
  const ring = world.ring;
  if (!ring || (ring.generator !== 'alpine-fjord-v1' && ring.generator !== 'cloud-forest-v1'))
    return null;
  const hub = WORLDGEN_TRANSIT_SOURCE.stationById(ring, hubId);
  if (hub?.kind !== 'surface-hub' || !hub.accessibleFromSurface) return null;
  const station = hub;
  const pads = Object.freeze({
    hub: Object.freeze({ ...survey.hub }),
    lookout: Object.freeze({ ...survey.lookout }),
  });
  const valid = (p: RingPos) =>
    Number.isSafeInteger(p.ts0) &&
    p.ts0 >= 0 &&
    Number.isFinite(p.s) &&
    Number.isFinite(p.u) &&
    absS(p) < ring.circumferenceM &&
    p.s >= 0 &&
    p.s < TILE_BASE_M &&
    Math.abs(p.u) < ring.widthM / 2 &&
    Number.isFinite(p.h) &&
    !isTransitPosOnOptionBWindow(ring, p);
  const distance2 = (a: RingPos, b: RingPos) =>
    deltaPosS(a, b, ring.circumferenceM) ** 2 + (a.u - b.u) ** 2 + (a.h - b.h) ** 2;
  const span2 = distance2(pads.hub, pads.lookout);
  if (
    !valid(pads.hub) ||
    !valid(pads.lookout) ||
    distance2(hub.surfacePos, pads.hub) > 32 ** 2 ||
    span2 < 32 ** 2 ||
    span2 > 128 ** 2
  )
    return null;

  const craft = ring.generator === 'alpine-fjord-v1' ? 'sky-gondola' : 'solar-dirigible';
  const route = `${ringKey(ring)}/${hub.id}/${craft}`;
  const sample = createTransitTimetableSample();
  const seats: (string | null)[] = [null, null];
  const dwell = TRANSIT_LINE_TIMETABLE.tube.dwellS;
  let from: FeederStop = 'hub';
  let departS = 0;
  let arriveS = 0;
  let trip = '';
  let sequence = 0;
  let closed = false;
  let lastS = -Infinity;

  function release(index: number, stop: FeederStop): boolean {
    const rider = seats[index];
    if (!rider || !host.clear(stop) || !host.land(rider, stop)) return false;
    seats[index] = null;
    return true;
  }

  function close(): void {
    closed = true;
    for (const [i, rider] of seats.entries()) {
      if (rider) host.recover(rider, from);
      seats[i] = null;
    }
  }

  function advance(): boolean {
    const now = ringNowS(world.clock);
    if (closed) return false;
    if (world.ring !== ring) {
      close();
      return false;
    }
    if (now < lastS) return false;
    lastS = now;
    if (now >= arriveS) {
      for (let i = 0; i < seats.length; i++) {
        if (seats[i] && !release(i, opposite(from))) release(i, from);
      }
    }
    // Pin an occupied leg across relay repairs; never shift a passenger to a new run.
    if (!seats.some(Boolean)) {
      sampleCorridorTimetableInto(world, station, 'tube', sample);
      const half = sample.headwayS / 2;
      const eta = sample.nextDepartureEtaS;
      // Next hub departure, or step back one or two legs to the most recent dock.
      const legs = Math.ceil((eta - dwell) / half);
      from = legs === 1 ? 'lookout' : 'hub';
      departS = Math.round((now + eta - legs * half) * 1e6) / 1e6;
      arriveS = departS + half - dwell;
      trip = `${route}/${from}/${departS}`;
    }
    // Reserve the first 35% of each dwell for alighting, as at the surface hub.
    return (
      now >= departS - dwell * 0.65 &&
      now < departS &&
      seats.includes(null) &&
      host.clear('hub') &&
      host.clear('lookout')
    );
  }

  return {
    close,
    /** Poll on authority ticks even with no connected viewers. */
    snapshot(): FeederSnapshot {
      const boarding = advance();
      return {
        sequence: ++sequence,
        closed,
        craft,
        pads,
        trip,
        from,
        departS,
        arriveS,
        boarding,
        seats: seats.slice(),
      };
    },
    /** Only rider identity and feet position verified by the host are admissible. */
    board(rider: string, requestedTrip: string, feet: RingPos): boolean {
      if (
        !advance() ||
        requestedTrip !== trip ||
        !rider ||
        seats.includes(rider) ||
        !valid(feet) ||
        distance2(feet, pads[from]) > 2 ** 2 ||
        !host.claim(rider)
      )
        return false;
      seats[seats.indexOf(null)] = rider;
      return true;
    },
    cancel(rider: string, requestedTrip: string): boolean {
      advance();
      return (
        !closed &&
        lastS === ringNowS(world.clock) &&
        requestedTrip === trip &&
        lastS < departS &&
        release(seats.indexOf(rider), from)
      );
    },
  };
}
