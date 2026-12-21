import {
  emptyInputState,
  type Ground,
  type InputState,
  type RingPos,
  type RingSpec,
  type Water,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import {
  boardShoreHull,
  createWorld,
  discoverCoreSystems,
  leaveShoreHull,
  setPlayerGround,
  setRing,
  setWorldWater,
  shoreHull,
  stepWorld,
  TICK_HZ,
  type World,
} from '@arcward/sim';

// Absolute survey, keyed by terrain identity and stable fixture seed, never by
// camera-relative instance index. See apps/web/src/models/harbor.ts.
export const UMBER_REACH = '1-dev:e79a99e2c89122ca:1ed75941499b69b3';
const berths = [
  { id: 'umber-reach:30222', model: 'craft/hydro-skiff', s: 38, u: 1219 },
  { id: 'umber-reach:51907', model: 'craft/catamaran-sailer', s: 41, u: 1230 },
] as const;
const systems = discoverCoreSystems().filter((system) => system.name === 'player');

interface Approach {
  readonly eye: RingPos;
  readonly speedMps: number;
  readonly walking: boolean;
}
interface Ride {
  readonly world: World;
  readonly actor: string;
  readonly input: InputState;
  readonly consumed: { x: number; y: number };
  seat: symbol | null;
  grace: number;
}

/**
 * One synchronous authority per home region. The host supplies authenticated
 * identities, authoritative on-foot state and live terrain including edits.
 * Neither presence packets nor client-supplied spawn coordinates qualify.
 * Freeze the player's shore checkpoint while riding; only leave() can commit
 * a new eye position. On abandonment discard the excursion, not the checkpoint.
 */
export class HarborAuthority {
  private readonly rides = new Map<string, Ride>();

  private readonly ring: RingSpec;
  private readonly ground: Ground;
  private readonly water: Water;
  private readonly approach: (actor: string) => Approach | null;

  constructor(
    ring: RingSpec,
    ground: Ground,
    water: Water,
    approach: (actor: string) => Approach | null,
  ) {
    this.ring = ring;
    this.ground = ground;
    this.water = water;
    this.approach = approach;
  }

  /** Keep the returned capability on the owning server connection, never on the wire. */
  board(actor: string, id: string): symbol | null {
    const berth = berths.find((site) => site.id === id);
    if (!actor || !berth || this.rides.has(id) || ringKey(this.ring) !== UMBER_REACH) return null;
    for (const ride of this.rides.values()) if (ride.actor === actor) return null;
    const player = this.approach(actor);
    if (!player?.walking || player.speedMps !== 0) return null;
    const world = createWorld([]);
    setRing(world, this.ring, player.eye, [0, 0]);
    setPlayerGround(world, this.ground);
    setWorldWater(world, this.water);
    const anchor = { ts0: 37, s: berth.s, u: berth.u, h: 0 };
    if (!boardShoreHull(world, berth.model, anchor, 0)) return null;
    const seat = Symbol();
    this.rides.set(id, {
      actor,
      world,
      seat,
      input: emptyInputState(),
      consumed: { x: 0, y: 0 },
      grace: 0,
    });
    return seat;
  }

  snapshot(id: string) {
    const ride = this.rides.get(id);
    return ride ? shoreHull(ride.world) : null;
  }

  steer(seat: symbol | null, turn: number, throttle: number): boolean {
    if (
      !seat ||
      !Number.isFinite(turn) ||
      !Number.isFinite(throttle) ||
      Math.abs(turn) > 1 ||
      Math.abs(throttle) > 1
    )
      return false;
    for (const ride of this.rides.values()) {
      if (ride.seat !== seat) continue;
      ride.input.moveX = turn;
      ride.input.moveY = throttle;
      return true;
    }
    return false;
  }

  /** Server clock only. Input packets cannot buy additional acceleration or distance. */
  tick(): void {
    for (const [id, ride] of this.rides) {
      if (!ride.seat) {
        if (--ride.grace === 0) {
          this.rides.delete(id);
          continue;
        }
        if (shoreHull(ride.world)?.speedMps === 0) continue;
      }
      stepWorld(ride.world, systems, ride.input, ride.consumed);
    }
  }

  /** Roll back a reservation that never became durable. No placement grant. */
  cancel(seat: symbol): void {
    for (const [id, ride] of this.rides) if (ride.seat === seat) this.rides.delete(id);
  }

  disconnect(seat: symbol | null): void {
    if (!seat) return;
    for (const ride of this.rides.values()) {
      if (ride.seat !== seat) continue;
      ride.seat = null;
      ride.input.moveX = 0;
      ride.input.moveY = 0;
      ride.grace = 10 * TICK_HZ;
    }
  }

  resume(actor: string): symbol | null {
    for (const ride of this.rides.values()) {
      if (ride.actor !== actor || ride.seat) continue;
      ride.seat = Symbol();
      return ride.seat;
    }
    return null;
  }

  leave(seat: symbol | null): RingPos | null {
    if (!seat) return null;
    for (const [id, ride] of this.rides) {
      if (ride.seat !== seat) continue;
      if (!leaveShoreHull(ride.world)) return null;
      this.rides.delete(id);
      return { ...ride.world.view.pos };
    }
    return null;
  }
}
