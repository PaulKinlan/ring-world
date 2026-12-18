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
  createWorld,
  discoverCoreSystems,
  getPlayerState,
  placePlayer,
  setPlayerGround,
  setRing,
  setWorldWater,
  stepWorld,
  type World,
} from '@arcward/sim';
import { type DoStorageLike, type DoWebSocketLike, regionShardDoId } from '../presence-do/types.ts';
import { HarborAuthority, UMBER_REACH } from './authority.ts';

const systems = discoverCoreSystems().filter(({ name }) => name === 'water' || name === 'player');

// Local server arrival inland of the gangway. Never spawn on a presence sample.
const arrival = { ts0: 37, s: 28, u: 1219, h: 0 };
const homeId = regionShardDoId(UMBER_REACH, 1, 0, 0);
const key = (actor: string) => `harbor:v1:${homeId}:${actor}`;

interface Session {
  readonly ws: DoWebSocketLike;
  readonly actor: string;
  readonly input: InputState;
  readonly consumed: { x: number; y: number };
  foot: World | null;
  seat: symbol | null;
  saving: boolean;
}

/** One per RegionShardDO incarnation. Only a dry shore eye survives eviction.
 * The server supplies current, edit-aware terrain and drives tick at sim rate.
 * Socket references and seat capabilities never enter storage or attachments. */
export class HarborHome {
  private readonly bindings = new WeakMap<DoWebSocketLike, string>();
  private readonly sessions = new Map<string, Session>();
  private readonly harbor: HarborAuthority;
  private readonly storage: DoStorageLike;
  private readonly ring: RingSpec;
  private readonly ground: Ground;
  private readonly water: Water;

  constructor(storage: DoStorageLike, ring: RingSpec, ground: Ground, water: Water) {
    this.storage = storage;
    this.ring = ring;
    this.ground = ground;
    this.water = water;
    this.harbor = new HarborAuthority(ring, ground, water, (actor) => {
      const world = this.sessions.get(actor)?.foot;
      if (world?.view.mode !== 'walk') return null;
      const player = getPlayerState(world);
      if (!player?.grounded) return null;
      return {
        walking: true,
        eye: world.view.pos,
        speedMps: Math.hypot(player.velS, player.velU, player.velH),
      };
    });
  }

  bind(ws: DoWebSocketLike, shard: string, actor: string): void {
    if (shard === homeId && /^p_[0-9a-f]{32}$/.test(actor) && ringKey(this.ring) === UMBER_REACH) {
      this.bindings.set(ws, actor);
    }
  }

  private session(ws: DoWebSocketLike) {
    const session = this.sessions.get(this.bindings.get(ws) ?? '');
    return session?.ws === ws ? session : null;
  }

  private footWorld(eye: RingPos): World {
    const world = createWorld([]);
    setRing(world, this.ring, eye, [0, 0]);
    setPlayerGround(world, this.ground);
    setWorldWater(world, this.water);
    return world;
  }

  private walker(eye: RingPos, recovering: boolean): World | null {
    if (
      eye.ts0 !== arrival.ts0 ||
      !Number.isFinite(eye.s) ||
      !Number.isFinite(eye.u) ||
      !Number.isFinite(eye.h) ||
      Math.abs(eye.s - arrival.s) > 30 ||
      Math.abs(eye.u - arrival.u) > 30
    )
      return null;
    const world = this.footWorld(eye);
    // Generic placement allows a height-only fallback (#7224); here a dug-out
    // surface must actually stop the capsule. Keep normal sweeps for movement.
    const strict: Ground = {
      heightAt: (t, s, u) => this.ground.heightAt(t, s, u),
      sweepCapsule: (from, to, radius, height) => {
        const hit = this.ground.sweepCapsule(from, to, radius, height);
        if (!hit.hitNormal) throw new Error('unsupported checkpoint');
        return hit;
      },
    };
    try {
      const sample = this.water.waterAt(eye.ts0, eye.s, eye.u);
      if (sample.kind !== 'none' || sample.depthM !== 0) return null;
      const placed = placePlayer(world, strict, eye, [0, 0], {
        maxSearchRadiusM: 0,
        water: this.water,
      });
      setPlayerGround(world, this.ground);
      const pos = world.view.pos;
      if (
        placed.mode !== 'walk' ||
        pos.ts0 !== eye.ts0 ||
        Math.abs(pos.s - eye.s) > 0.001 ||
        Math.abs(pos.u - eye.u) > 0.001 ||
        (recovering && Math.abs(pos.h - eye.h) > 0.1)
      )
        return null;
      return world;
    } catch {
      return null;
    }
  }

  async enter(ws: DoWebSocketLike): Promise<boolean> {
    const actor = this.bindings.get(ws);
    if (!actor || this.sessions.has(actor)) return false;
    const session: Session = {
      ws,
      actor,
      input: emptyInputState(),
      consumed: { x: 0, y: 0 },
      foot: null,
      seat: this.harbor.resume(actor),
      saving: false,
    };
    this.sessions.set(actor, session);
    if (session.seat) return true;
    try {
      const saved = await this.storage.get<RingPos>(key(actor));
      if (this.session(ws) !== session) return false;
      session.foot = (saved && this.walker(saved, true)) || this.walker(arrival, false);
      return !!session.foot;
    } catch {
      return false;
    } finally {
      if (!session.foot && this.session(ws) === session) this.sessions.delete(actor);
    }
  }

  eye(ws: DoWebSocketLike): RingPos | null {
    const world = this.session(ws)?.foot;
    return world ? { ...world.view.pos } : null;
  }

  move(ws: DoWebSocketLike, side: number, forward: number): boolean {
    const session = this.session(ws);
    if (
      !session?.foot ||
      session.saving ||
      !Number.isFinite(side) ||
      !Number.isFinite(forward) ||
      Math.hypot(side, forward) > 1
    )
      return false;
    session.input.moveX = side;
    session.input.moveY = forward;
    return true;
  }

  tick(): void {
    for (const session of this.sessions.values()) {
      if (session.foot && !session.saving)
        stepWorld(session.foot, systems, session.input, session.consumed);
    }
    this.harbor.tick();
  }

  async board(ws: DoWebSocketLike, id: string): Promise<boolean> {
    const session = this.session(ws);
    if (!session?.foot || session.saving) return false;
    const seat = this.harbor.board(session.actor, id);
    if (!seat) return false;
    session.saving = true;
    try {
      await this.storage.put(key(session.actor), { ...session.foot.view.pos });
      if (this.session(ws) !== session) return false;
      session.foot = null;
      session.seat = seat;
      session.input.moveX = session.input.moveY = 0;
      return true;
    } catch {
      return false;
    } finally {
      session.saving = false;
      if (!session.seat) this.harbor.cancel(seat);
    }
  }

  steer(ws: DoWebSocketLike, turn: number, throttle: number): boolean {
    return this.harbor.steer(this.session(ws)?.seat ?? null, turn, throttle);
  }

  leave(ws: DoWebSocketLike): boolean {
    const session = this.session(ws);
    if (!session?.seat) return false;
    const eye = this.harbor.leave(session.seat);
    if (!eye) return false;
    session.seat = null;
    // leaveShoreHull already swept this exact dry contact. Don't run a second
    // placement search after releasing the seat.
    session.foot = this.footWorld(eye);
    return true;
  }

  disconnect(ws: DoWebSocketLike): void {
    const session = this.session(ws);
    this.bindings.delete(ws);
    if (!session) return;
    this.harbor.disconnect(session.seat);
    this.sessions.delete(session.actor);
  }
}
