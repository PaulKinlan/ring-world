import {
  CRAFT_FLAG,
  deltaPosS,
  effectiveSpinGravityG,
  INPUT_BUTTONS,
  INPUT_SNAPSHOT_BYTES,
  type RingSpec,
  type SimToMain,
  spinOmegaRadS,
  spinSpeedForGravity,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { stopObs } from '@arcward/obs';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { activeSpinRing, createWorld, setRing, setSpin } from '../core/world.ts';
import { getCraftState, mountCraft, setCraftGround } from '../craft/state.ts';
import { getSystemSpaceState } from '../system-space/state.ts';
import { SYSTEM_SPACE_FLAG } from '../system-space/types.ts';
import { setSystemSpaceWasmDisabledForTest } from '../system-space/wasm/index.ts';
import { type SimWorkerHandle, startSimWorker } from '../worker.ts';
import {
  createCapsuleState,
  createFlatGround,
  EYE_HEIGHT_M,
  getFootPos,
  JUMP_VELOCITY_MPS,
  stepCapsule,
} from './capsule.ts';
import { setPlayerGround } from './system.ts';

const DT = 1 / 60;

function makeOrbitalRing(radiusM = 500_000): RingSpec {
  const base = ringSpecFromName('spin-test-orbital', {
    ...cylinderPresets.islandThree,
    light: 'orbital',
  }).spec;
  const spinMps = spinSpeedForGravity(radiusM, 1);
  const circumferenceM = 2 * Math.PI * radiusM;
  return {
    ...base,
    radiusM,
    circumferenceM,
    spinMps,
    gravityG: 1,
    rotationS: circumferenceM / spinMps,
  };
}

function fakeScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const posted: SimToMain[] = [];
  const scope = {
    crossOriginIsolated: true,
    postMessage(data: SimToMain) {
      posted.push(data);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.delete(fn);
    },
  } as unknown as WorkerScope;
  return {
    scope,
    posted,
    deliver(data: unknown) {
      for (const fn of listeners) fn({ data } as MessageEvent);
    },
  };
}

describe('rotating-frame spin gravity simulation', () => {
  let handle: SimWorkerHandle | null = null;
  let ports: MessagePort[] = [];

  afterEach(() => {
    handle?.stop();
    handle = null;
    setSystemSpaceWasmDisabledForTest(false);
    stopObs();
    for (const p of ports) p.close();
    ports = [];
  });

  it('follows quadratic g = omega^2 R / g_0 and 1/g jump apex scaling under live setSpin', () => {
    const base = ringSpecFromName('spin-quad-test', cylinderPresets.islandThree).spec;
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    function measureApexAtG(targetG: number): {
      gravityG: number;
      effectiveG: number;
      maxRise: number;
    } {
      const world = createWorld();
      setRing(world, base, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
      setPlayerGround(world, createFlatGround(base.circumferenceM, 0));
      setSpin(world, spinSpeedForGravity(base.radiusM, targetG));

      stepWorld(world, systems, input(), consumed);
      const gravityG = world.spin.gravityG;
      const effectiveG = world.spin.effectiveG;
      const baseH = world.view.pos.h;
      let maxRise = 0;
      for (let t = 0; t < 360; t++) {
        stepWorld(world, systems, input({ buttons: t === 0 ? INPUT_BUTTONS.jump : 0 }), consumed);
        const rise = world.view.pos.h - baseH;
        if (rise > maxRise) maxRise = rise;
      }
      return { gravityG, effectiveG, maxRise };
    }

    for (const g of [0.25, 0.5, 1, 2, 4]) {
      const res = measureApexAtG(g);
      expect(res.gravityG).toBeCloseTo(g, 5);
      expect(res.effectiveG).toBeCloseTo(g, 2);
      expect(res.maxRise).toBeCloseTo(1 / g, 1);
    }

    // Quadrupling gravity relative to 0.5 g (doubling spin speed -> 2 g) cuts jump height to 1/4.
    const half = measureApexAtG(0.5);
    const two = measureApexAtG(2);
    expect(half.maxRise / two.maxRise).toBeCloseTo(4, 1);
  });

  it('supports zero spin weightless coast, axis clearance cap, and spin-up recovery', () => {
    const base = ringSpecFromName('spin-zero-test', cylinderPresets.islandThree).spec;
    const smallSpec: RingSpec = {
      ...base,
      radiusM: 25,
      circumferenceM: Math.max(base.circumferenceM, 64),
    };
    const world = createWorld();
    setRing(world, smallSpec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(world, createFlatGround(smallSpec.circumferenceM, 0));
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    setSpin(world, 0);
    expect(world.spin.spinMps).toBe(0);
    expect(world.spin.gravityG).toBe(0);
    expect(world.spin.effectiveG).toBe(0);

    stepWorld(world, systems, input(), consumed);
    const startH = world.view.pos.h;
    stepWorld(world, systems, input({ buttons: INPUT_BUTTONS.jump }), consumed);
    const afterTick1 = world.view.pos.h - startH;
    expect(afterTick1).toBeCloseTo(JUMP_VELOCITY_MPS * DT, 4);

    // Linear upward coast without gravity deceleration until hitting the axis clearance cap (R - 2).
    for (let t = 0; t < 400; t++) {
      stepWorld(world, systems, input(), consumed);
    }
    const maxFootH = Math.max(2, smallSpec.radiusM - 2);
    expect(world.view.pos.h - EYE_HEIGHT_M).toBeLessThanOrEqual(maxFootH + 1e-4);
    expect(world.view.pos.h - EYE_HEIGHT_M).toBeGreaterThan(maxFootH - 1);

    // Restoring spin creates artificial gravity again and returns the floating player along an
    // inertial chord from r_0 = 2 m to the rim floor (t ~ sqrt(R^2 - r_0^2) / (omega * r_0) ~ 20 s).
    const prevEyeH = world.view.pos.h;
    setSpin(world, spinSpeedForGravity(smallSpec.radiusM, 1));
    expect(world.spin.gravityG).toBeCloseTo(1, 5);
    for (let t = 0; t < 1300; t++) {
      stepWorld(world, systems, input(), consumed);
    }
    expect(world.view.pos.h).toBeLessThan(prevEyeH);
    expect(world.view.pos.h).toBeCloseTo(EYE_HEIGHT_M, 2);
  });

  it('deflects jumps spinward and elevated drops anti-spinward via Coriolis on an ONeill cylinder', () => {
    const oneill = ringSpecFromName('spin-coriolis', cylinderPresets.islandThree).spec;
    const R = oneill.radiusM;
    const C = oneill.circumferenceM;
    const ground = createFlatGround(C, 0);
    const omega = spinOmegaRadS(R, spinSpeedForGravity(R, 1));

    // Jump upward from the floor: radial ascent (v_h > 0) produces spinward (+s) Coriolis acceleration.
    const jumpState = createCapsuleState({ ts0: 0, s: 100, u: 0, h: 0 }, C);
    stepCapsule(jumpState, ground, C, 1, 0, 0, true, DT, undefined, undefined, {
      radiusM: R,
      omegaRadS: omega,
    });
    for (let t = 0; t < 180; t++) {
      stepCapsule(jumpState, ground, C, 1, 0, 0, false, DT, undefined, undefined, {
        radiusM: R,
        omegaRadS: omega,
      });
      if (jumpState.grounded) break;
    }
    const jumpFoot = getFootPos(jumpState, C);
    const jumpDs = deltaPosS({ ts0: 0, s: 100, u: 0, h: 0 }, jumpFoot, C);
    expect(jumpDs).toBeGreaterThan(0.001);

    // Drop from height h = 200 m: radial descent (v_h < 0) deflects anti-spinward (-s) proportional to omega.
    function dropDeflectionForOmega(mult: number): number {
      const state = createCapsuleState({ ts0: 0, s: 100, u: 0, h: 200 }, C);
      state.grounded = false;
      state.velH = -20;
      const w = omega * mult;
      for (let t = 0; t < 60; t++) {
        stepCapsule(state, ground, C, mult * mult, 0, 0, false, DT, undefined, undefined, {
          radiusM: R,
          omegaRadS: w,
        });
      }
      return deltaPosS({ ts0: 0, s: 100, u: 0, h: 0 }, getFootPos(state, C), C);
    }

    const drop1x = dropDeflectionForOmega(1);
    const drop2x = dropDeflectionForOmega(2);
    expect(drop1x).toBeLessThan(-0.5);
    expect(Math.abs(drop2x)).toBeGreaterThan(Math.abs(drop1x) * 1.8);
  });

  it('models Eotvos weight shift and exact -omega*r cancellation on spinward vs anti-spinward runs', () => {
    const R = 400;
    const C = Math.max(2 * Math.PI * R, 3000);
    const ground = createFlatGround(C, 0);
    const omega = spinOmegaRadS(R, spinSpeedForGravity(R, 1));
    const speedMps = 20;

    function apexAndEffectiveG(velS: number): { apexH: number; effG: number } {
      const state = createCapsuleState({ ts0: 0, s: 500, u: 0, h: 0 }, C);
      stepCapsule(state, ground, C, 1, velS, 0, true, DT, undefined, undefined, {
        radiusM: R,
        omegaRadS: omega,
      });
      let apexH = state.localH;
      for (let t = 0; t < 240; t++) {
        stepCapsule(state, ground, C, 1, 0, 0, false, DT, undefined, undefined, {
          radiusM: R,
          omegaRadS: omega,
        });
        const footH = getFootPos(state, C).h;
        if (footH > apexH) apexH = footH;
        if (state.grounded) break;
      }
      return { apexH, effG: effectiveSpinGravityG(R, omega, 0, velS) };
    }

    const spinward = apexAndEffectiveG(speedMps);
    const antiSpinward = apexAndEffectiveG(-speedMps);
    expect(spinward.effG).toBeGreaterThan(antiSpinward.effG);
    expect(antiSpinward.apexH).toBeGreaterThan(spinward.apexH);

    // Exact anti-spinward cancellation speed -omega * r_eff yields 0 effective g.
    expect(effectiveSpinGravityG(R, omega, 10, -omega * (R - 10))).toBeCloseTo(0, 12);
  });

  it('keeps walking speed local when an elevated deck follows a smaller circle', () => {
    const {
      radiusM: R,
      circumferenceM: C,
      spinMps,
    } = ringSpecFromName('deck', cylinderPresets.islandThree).spec;
    const ground = createFlatGround(C, R / 2);
    const foot = { ts0: 0, s: 10, u: 0, h: R / 2 };
    const state = createCapsuleState(foot, C);
    state.grounded = true;
    stepCapsule(state, ground, C, 1, 4, 0, false, DT, undefined, undefined, {
      radiusM: R,
      omegaRadS: spinMps / R,
    });
    expect(state.velS).toBe(4);
    expect(deltaPosS(foot, getFootPos(state, C), C)).toBeCloseTo(2 * 4 * DT, 10);
  });

  it('drops local effectiveG linearly with altitude in both walk and fly modes', () => {
    const base = ringSpecFromName('spin-altitude', cylinderPresets.islandThree).spec;
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    const worldWalk = createWorld();
    setRing(worldWalk, base, { ts0: 0, s: 0, u: 0, h: base.radiusM * 0.5 }, [0, 0]);
    setPlayerGround(worldWalk, createFlatGround(base.circumferenceM, 0));
    stepWorld(worldWalk, systems, input(), consumed);
    expect(worldWalk.spin.effectiveG).toBeCloseTo(worldWalk.spin.gravityG * 0.5, 2);

    const worldFly = createWorld(['fly']);
    setRing(worldFly, base, { ts0: 0, s: 0, u: 0, h: base.radiusM * 0.25 }, [0, 0]);
    stepWorld(worldFly, systems, input(), consumed);
    expect(worldFly.spin.effectiveG).toBeCloseTo(worldFly.spin.gravityG * 0.75, 2);
  });

  it('uses the larger local radius below datum even before the first motion tick', () => {
    const spec = ringSpecFromName('spin-undercroft', cylinderPresets.islandThree).spec;
    const world = createWorld(['fly']);
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: -100 }, [0, 0]);
    const ratio = 1 + 100 / spec.radiusM;
    expect(world.spin.effectiveG).toBeCloseTo(world.spin.gravityG * ratio, 10);
    setSpin(world, spec.spinMps / 2);
    expect(world.spin.effectiveG).toBeCloseTo(world.spin.gravityG * ratio, 10);
  });

  it('uses actual spinward flight speed for apparent weight and deflects powered climbs', () => {
    const systems = discoverSystems();
    const base = ringSpecFromName('fly-spin', cylinderPresets.islandThree).spec;
    for (const flags of [['fly'], ['fly', 'traversal-feel']]) {
      const world = createWorld(flags);
      setRing(world, base, { ts0: 0, s: 10, u: 0, h: 200 }, [0, 0]);
      setPlayerGround(world, createFlatGround(base.circumferenceM));
      const consumed = { x: 0, y: 0 };
      stepWorld(world, systems, input({ moveY: 1 }), consumed);
      // Map s measures arc on the hull, not on the flyer's smaller orbit.
      const vs =
        (deltaPosS(world.view.prev, world.view.pos, base.circumferenceM) / DT) *
        (1 - world.view.pos.h / base.radiusM);
      expect(vs).toBeGreaterThan(0);
      expect(world.spin.effectiveG).toBeCloseTo(
        effectiveSpinGravityG(base.radiusM, world.spin.omegaRadS, world.view.pos.h, vs),
        8,
      );
      const rising = createWorld(flags);
      setRing(rising, base, { ts0: 0, s: 10, u: 0, h: 200 }, [0, 0]);
      setPlayerGround(rising, createFlatGround(base.circumferenceM));
      stepWorld(rising, systems, input({ buttons: INPUT_BUTTONS.jump }), consumed);
      const dh = rising.view.pos.h - rising.view.prev.h;
      expect(dh).toBeGreaterThan(0);
      // A powered vertical climb still conserves angular momentum: ds = 1/2 (2 omega vh) dt².
      const localArc =
        deltaPosS(rising.view.prev, rising.view.pos, base.circumferenceM) *
        (1 - (rising.view.prev.h + dh / 2) / base.radiusM);
      expect(localArc).toBeCloseTo(rising.spin.omegaRadS * dh * DT, 9);
    }
  });

  it('preserves world.ring identity and orbital sun phase across chained setSpin updates', () => {
    const spec = makeOrbitalRing(500_000);
    const world = createWorld();
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    world.clock.timeS = 1234.5;

    const initialSpinMps = world.spin.spinMps;
    setSpin(world, spinSpeedForGravity(spec.radiusM, 2));
    expect(world.ring).toBe(spec);
    const firstActive = activeSpinRing(world) as RingSpec;
    expect(firstActive).not.toBe(spec);
    expect(firstActive.gravityG).toBeCloseTo(2, 6);
    expect(firstActive.rotationS).toBeCloseTo(spec.circumferenceM / firstActive.spinMps, 6);

    const prevPhase =
      firstActive.light.kind === 'orbital'
        ? firstActive.light.orbit.phase +
          (world.clock.timeS / firstActive.light.orbit.dayLengthS) * 2 * Math.PI
        : 0;

    world.clock.timeS = 2000;
    setSpin(world, spinSpeedForGravity(spec.radiusM, 0.5));
    expect(world.ring).toBe(spec);
    const secondActive = activeSpinRing(world) as RingSpec;
    expect(secondActive.gravityG).toBeCloseTo(0.5, 6);
    if (secondActive.light.kind === 'orbital' && firstActive.light.kind === 'orbital') {
      const oldAngleAtT =
        firstActive.light.orbit.phase + (2000 / firstActive.light.orbit.dayLengthS) * 2 * Math.PI;
      const newAngleAtT =
        secondActive.light.orbit.phase + (2000 / secondActive.light.orbit.dayLengthS) * 2 * Math.PI;
      const diff = Math.abs(
        Math.atan2(Math.sin(newAngleAtT - oldAngleAtT), Math.cos(newAngleAtT - oldAngleAtT)),
      );
      expect(diff).toBeLessThan(1e-6);
      expect(prevPhase).toBeGreaterThan(0);
    }

    // Returning to nominal keeps continuous phase rather than snapping back to base.
    setSpin(world, initialSpinMps);
    expect(activeSpinRing(world)?.gravityG).toBeCloseTo(1, 5);
  });

  it('handles worker setSpin messages and propagates spin telemetry across craft and system-space', () => {
    const spec = ringSpecFromName('spin-worker-e2e', cylinderPresets.islandThree).spec;
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    handle = startSimWorker(scope);
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });
    deliver({
      v: 1,
      type: 'setRing',
      spec,
      spawn: { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M },
      look: [0, 0],
    });
    deliver({ v: 1, type: 'setSpin', spinMps: spinSpeedForGravity(spec.radiusM, 2) });

    const views = posted.filter(
      (m): m is Extract<SimToMain, { type: 'view' }> => m.type === 'view',
    );
    expect(views.length).toBeGreaterThanOrEqual(1);
    const lastView = views.at(-1);
    expect(lastView?.gravityG).toBeCloseTo(2, 5);
    expect(lastView?.spinMps).toBeCloseTo(spinSpeedForGravity(spec.radiusM, 2), 3);
    expect(lastView?.effectiveG).toBeCloseTo(2, 1);

    // Mounted craft and system-space (including 0 g stopped phase check) reflect live setSpin.
    setSystemSpaceWasmDisabledForTest(true);
    const sysWorld = createWorld([CRAFT_FLAG, SYSTEM_SPACE_FLAG]);
    setRing(sysWorld, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setCraftGround(sysWorld, createFlatGround(spec.circumferenceM, 0));
    mountCraft(sysWorld, 'flycycle');
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    setSpin(sysWorld, spinSpeedForGravity(spec.radiusM, 2.5));
    stepWorld(sysWorld, systems, input(), consumed);
    expect(getCraftState(sysWorld)?.effectiveG).toBeCloseTo(2.5, 1);
    expect(getSystemSpaceState(sysWorld)?.ringSpinMps).toBeCloseTo(
      spinSpeedForGravity(spec.radiusM, 2.5),
      3,
    );

    sysWorld.clock.timeS = 500;
    setSpin(sysWorld, 0);
    stepWorld(sysWorld, systems, input(), consumed);
    expect(getSystemSpaceState(sysWorld)?.ringSpinMps).toBe(0);
    expect(getSystemSpaceState(sysWorld)?.ringPhaseRad).toBe(0);
  });
});
