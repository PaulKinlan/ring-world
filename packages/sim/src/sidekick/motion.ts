import { deltaPosS, INPUT_BUTTONS, type RingPos, type RingSpec } from '@arcward/core';
import { createAutopilotState, stepAutopilot } from '../agent-api/autopilot.ts';
import { wrapPos } from '../core/pos.ts';
import type { World } from '../core/types.ts';
import { isCraftMounted } from '../craft/state.ts';
import { createCraftState, stepCraft } from '../craft/step.ts';
import {
  createCapsuleState,
  EYE_HEIGHT_M,
  getFootPos,
  MAX_CAPSULE_STEP_HEIGHT_M,
  stepCapsule,
} from '../player/capsule.ts';
import { getPlayerGround } from '../player/system.ts';
import { activeWater, waterEnabled } from '../water/state.ts';

const WALK_MPS = 10;
const FLIGHT_MPS = 80;
const JUMP_DISTANCE_M = 200;

/** Drone positions, like craft positions, are at the feet, not camera height. */
export class Motion {
  pos: RingPos;
  yaw: number;
  private capsule: ReturnType<typeof createCapsuleState> | null = null;
  private ship: ReturnType<typeof createCraftState> | null = null;
  private pilot: ReturnType<typeof createAutopilotState> | null = null;
  private bestError = Infinity;
  private stalledS = 0;

  private readonly world: World;
  private readonly ring: RingSpec;

  constructor(world: World, ring: RingSpec) {
    this.world = world;
    this.ring = ring;
    this.yaw = world.view.yaw;
    this.pos = { ...world.view.pos };
    this.jumpBehind(3);
  }

  get mode() {
    return this.ship ? ('fly' as const) : ('walk' as const);
  }

  stop() {
    this.bestError = Infinity;
    this.stalledS = 0;
    this.pilot = null;
  }

  applyBuildPose(pos: RingPos, grounded: boolean) {
    this.stop();
    if (pos === this.pos && grounded === !this.ship) return;
    this.pos = pos;
    if (grounded) this.land();
    else {
      this.capsule = null;
      this.ship = createCraftState(pos, this.ring.circumferenceM, 'ship');
    }
  }

  private get airborne() {
    return this.world.view.mode === 'fly' || isCraftMounted(this.world);
  }

  private land() {
    const { ts0, s, u } = this.pos;
    const h = getPlayerGround(this.world, this.ring).heightAt(ts0, s, u);
    this.pos.h = Number.isFinite(h) ? h : this.world.view.pos.h - EYE_HEIGHT_M;
    this.capsule = createCapsuleState(this.pos, this.ring.circumferenceM);
    this.ship = null;
  }

  private jumpBehind(distance: number) {
    const { pos, yaw } = this.world.view;
    const offsetU = distance * Math.sin(yaw);
    const u = Math.abs(pos.u - offsetU) > this.ring.widthM / 2 ? pos.u + offsetU : pos.u - offsetU;
    this.pos = wrapPos(
      { ...pos, s: pos.s - distance * Math.cos(yaw), u },
      this.ring.circumferenceM,
    );
    if (this.airborne) {
      this.ship = createCraftState(this.pos, this.ring.circumferenceM, 'ship');
      this.capsule = null;
    } else this.land();
  }

  private move(vs: number, vu: number, vh: number, jump: boolean, dt: number) {
    const ground = getPlayerGround(this.world, this.ring);
    const c = this.ring.circumferenceM;
    if (this.ship) {
      // Closed-loop velocity set point; the craft integrator applies spin, drag and support.
      this.ship.velS = vs;
      this.ship.velU = vu;
      this.ship.velH = vh;
      stepCraft(
        this.ship,
        this.ring,
        ground,
        waterEnabled(this.world) ? activeWater(this.world) : null,
        {
          forward: 0,
          strafe: 0,
          ascend: false,
          descend: false,
          boost: false,
          boostPressed: false,
          yaw: this.yaw,
          pitch: 0,
        },
        dt,
      );
      this.pos = this.ship.pos;
    } else if (this.capsule) {
      stepCapsule(
        this.capsule,
        ground,
        c,
        this.world.spin.gravityG,
        vs,
        vu,
        jump,
        dt,
        undefined,
        MAX_CAPSULE_STEP_HEIGHT_M,
      );
      getFootPos(this.capsule, c, this.pos);
    }
  }

  /** Follow a moving owner, including the shortest arc across tile zero. */
  approach(distance: number, dt: number): boolean {
    const owner = this.world.view.pos;
    const c = this.ring.circumferenceM;
    const ds = deltaPosS(this.pos, owner, c);
    const du = owner.u - this.pos.u;
    const dh = this.airborne ? owner.h - this.pos.h : 0;
    const range = Math.hypot(ds, du);
    // Also recover from a wall or a moving owner outrunning the drone at short range.
    const error = Math.hypot(range - distance, dh);
    if (error < 0.1 || error < this.bestError - 0.25) {
      this.bestError = error < 0.1 ? Infinity : error;
      this.stalledS = 0;
    } else this.stalledS += dt;
    if (Math.hypot(range, dh) > JUMP_DISTANCE_M || this.stalledS >= 3) {
      this.stop();
      this.jumpBehind(distance);
      return true;
    }
    if (this.airborne && !this.ship) {
      this.ship = createCraftState(this.pos, c, 'ship');
      this.capsule = null;
    } else if (!this.airborne && this.ship) this.land();
    if (range > 0) this.yaw = Math.atan2(du, ds);
    const speed = this.ship ? FLIGHT_MPS : WALK_MPS;
    const radial = Math.max(-speed, Math.min(speed, (range - distance) / dt));
    this.move(
      radial * Math.cos(this.yaw),
      radial * Math.sin(this.yaw),
      Math.max(-speed, Math.min(speed, dh / dt)),
      false,
      dt,
    );
    return error < 0.1;
  }

  navigate(target: () => RingPos | null, dt: number) {
    // Autopilot reads a camera and checks for a mounted player by world identity.
    // Supply a drone view without mutating the real view or advancing another world.
    const view = {
      ...this.world.view,
      yaw: this.yaw,
      pos: { ...this.pos, h: this.pos.h + EYE_HEIGHT_M },
    };
    const local = { ...this.world, view };
    if (!this.pilot) {
      const pos = target();
      if (!pos) return 'unresolved';
      this.pilot = createAutopilotState(local, {
        target: { kind: 'pos', pos },
        arrivalRadiusM: 1,
        mode: this.ship ? 'ship' : 'walk',
      });
    }
    const step = stepAutopilot(
      local,
      this.pilot,
      dt,
      getPlayerGround(this.world, this.ring),
      waterEnabled(this.world) ? activeWater(this.world) : null,
    );
    if (step.status === 'moving') {
      this.yaw = step.lookYawRad;
      const { moveX, moveY, buttons } = step.input;
      const speed = this.ship ? Math.min(FLIGHT_MPS, step.distanceRemainingM / dt) : WALK_MPS;
      const cos = Math.cos(this.yaw);
      const sin = Math.sin(this.yaw);
      this.move(
        speed * (moveY * cos - moveX * sin),
        speed * (moveY * sin + moveX * cos),
        0,
        (buttons & INPUT_BUTTONS.jump) !== 0,
        dt,
      );
    }
    return step.status;
  }
}
