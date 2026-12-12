import {
  deltaPosS,
  INPUT_BUTTONS,
  type RingPos,
  type RingSpec,
  rotatingFrameAcceleration,
  STANDARD_GRAVITY_MPS2,
  spinSpeedForGravity,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { hullHatches, hullSurface } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { wrapPos } from '../core/pos.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing, setSpin } from '../core/world.ts';
import { sharedRingContext } from '../water/state.ts';
import {
  createFlatHullSampler,
  createFreeDriftSample,
  DEFAULT_HULL_BOOT_CONFIG,
  DEFAULT_HULL_TETHER_CONFIG,
  drainHullWalkEvents,
  enterHullWalk,
  evaluateFreeDriftAt,
  evaluateFreeDriftInto,
  exitHullWalk,
  getHullWalkState,
  HULL_EYE_HEIGHT_M,
  HULL_WALK_FLAG,
  type HullHatch,
  type HullSurfaceSampler,
  type HullVelocity,
  type HullWalkEvent,
  hullWalkSystem,
  isHullWalkActive,
  onHullWalkEvent,
  outwardSpinGravityMps2,
  REDUCED_MOTION_HULL_TETHER_CONFIG,
  releaseHullBoots,
  ringAngularRateRadS,
  sampleFreeDriftPath,
  setHullHatchesProvider,
  setHullSurfaceSampler,
  setHullWalkComfort,
  stepHullWalk,
  triggerTetherReturn,
} from './index.ts';

const DT = 1 / 60;

function makeHatch(id: string, ts0: number, s: number, u: number, hullH = -520): HullHatch {
  return {
    id,
    seed: 1337,
    pos: { ts0, s, u, h: hullH },
    undercroftPos: { ts0, s, u, h: -24 },
    foundationH: -30,
    surfaceH: 12,
    shaftLengthM: -24 - hullH,
    radiusM: 4.5,
    orientationRad: 0,
    undercroftFlooded: false,
    sectorI: 0,
    sectorJ: 0,
  };
}

/**
 * Independent 4th-order Runge-Kutta integrator of the exact rotating-frame cylindrical ODE:
 *   dr/dt     = -vH
 *   dtheta/dt = vS / r
 *   dvH/dt    = -(omega * r + vS)^2 / r  (exact `rotatingFrameAcceleration.aH`)
 *   dvS/dt    = (2 * omega + vS / r) * vH (exact `rotatingFrameAcceleration.aS`)
 *   du/dt     = vU
 */
function integrateRotatingFrameRk4(
  spec: RingSpec,
  releasePos: RingPos,
  releaseVel: HullVelocity,
  durationS: number,
  steps = 2000,
): { deltaS: number; deltaU: number; deltaH: number; vS: number; vU: number; vH: number } {
  const R = spec.radiusM;
  const omega = ringAngularRateRadS(spec);
  let r = R - releasePos.h;
  let deltaTheta = 0;
  let deltaU = 0;
  let vS = releaseVel.vS;
  let vH = releaseVel.vH;
  const vU = releaseVel.vU;
  const hStep = durationS / steps;
  const scratch = { aS: 0, aU: 0, aH: 0 };

  const deriv = (cr: number, cvS: number, cvH: number): [number, number, number, number] => {
    rotatingFrameAcceleration(R, omega, R - cr, cvS, cvH, scratch);
    return [-cvH, cvS / cr, scratch.aS, scratch.aH];
  };

  for (let i = 0; i < steps; i++) {
    const k1 = deriv(r, vS, vH);
    const k2 = deriv(r + 0.5 * hStep * k1[0], vS + 0.5 * hStep * k1[2], vH + 0.5 * hStep * k1[3]);
    const k3 = deriv(r + 0.5 * hStep * k2[0], vS + 0.5 * hStep * k2[2], vH + 0.5 * hStep * k2[3]);
    const k4 = deriv(r + hStep * k3[0], vS + hStep * k3[2], vH + hStep * k3[3]);
    r += (hStep / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
    deltaTheta += (hStep / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
    vS += (hStep / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
    vH += (hStep / 6) * (k1[3] + 2 * k2[3] + 2 * k3[3] + k4[3]);
    deltaU += vU * hStep;
  }

  return {
    deltaS: R * deltaTheta,
    deltaU,
    deltaH: R - r - releasePos.h,
    vS,
    vU,
    vH,
  };
}

describe('sim-hull-walk (#4952, Idea G10, design 60)', () => {
  it('follows the exact analytic rotating-frame free-drift path across ring classes, cylinders, and zero spin', () => {
    const specs: ReadonlyArray<{ label: string; spec: RingSpec; tS: number; vel: HullVelocity }> = [
      {
        label: 'small open ring',
        spec: ringSpecFromName('hull-small', presets.small).spec,
        tS: 6.0,
        vel: { vS: 2.2, vU: -1.3, vH: -1.5 },
      },
      {
        label: 'great open ring (R ~ 1.5e11 m precision)',
        spec: ringSpecFromName('hull-great', { ringClass: 'great' }).spec,
        tS: 5.0,
        vel: { vS: 0.0, vU: 1.8, vH: -0.8 },
      },
      {
        label: 'islandThree closed cylinder (strong Coriolis)',
        spec: ringSpecFromName('hull-island-three', cylinderPresets.islandThree).spec,
        tS: 8.0,
        vel: { vS: 0.0, vU: 0.5, vH: -1.2 },
      },
    ];

    for (const c of specs) {
      const releasePos: RingPos = { ts0: 10, s: 12, u: 120, h: -520 };
      const analytic = evaluateFreeDriftAt(c.spec, releasePos, c.vel, c.tS);
      const rk4 = integrateRotatingFrameRk4(c.spec, releasePos, c.vel, c.tS, 2400);

      // Exact analytic trajectory matches rotating-frame ODE integration to sub-millimetre accuracy.
      expect(Math.abs(analytic.deltaH - rk4.deltaH), `${c.label} deltaH`).toBeLessThan(1e-3);
      expect(Math.abs(analytic.deltaS - rk4.deltaS), `${c.label} deltaS`).toBeLessThan(1e-3);
      expect(Math.abs(analytic.deltaU - rk4.deltaU), `${c.label} deltaU`).toBeLessThan(1e-6);
      expect(Math.abs(analytic.vel.vH - rk4.vH), `${c.label} vH`).toBeLessThan(1e-4);
      expect(Math.abs(analytic.vel.vS - rk4.vS), `${c.label} vS`).toBeLessThan(1e-4);

      // Released body falls outward away from the ring (h becomes more negative) and conserves L.
      expect(analytic.deltaH).toBeLessThan(-10);
      expect(analytic.radialSeparationM).toBeGreaterThan(10);
      const omega = ringAngularRateRadS(c.spec);
      const r0 = c.spec.radiusM - releasePos.h;
      const r1 = c.spec.radiusM - analytic.pos.h;
      const l0 = r0 * (omega * r0 + c.vel.vS);
      const l1 = r1 * (omega * r1 + analytic.vel.vS);
      expect(Math.abs(l1 - l0) / Math.max(1, Math.abs(l0))).toBeLessThan(1e-12);
    }

    // Released from rest on a spinning cylinder: Coriolis causes anti-spinward lag (deltaS < 0).
    const cyl = ringSpecFromName('hull-coriolis-lag', cylinderPresets.islandThree).spec;
    expect(outwardSpinGravityMps2(cyl, 0, 0)).toBeCloseTo(cyl.gravityG * STANDARD_GRAVITY_MPS2, 3);
    const restDrift = evaluateFreeDriftAt(
      cyl,
      { ts0: 0, s: 0, u: 0, h: -520 },
      { vS: 0, vU: 0, vH: 0 },
      6.0,
    );
    expect(restDrift.deltaH).toBeLessThan(-100);
    expect(restDrift.deltaS).toBeLessThan(-25);

    // Zero-spin ring coasts in a pure straight line with zero centrifugal acceleration.
    const zeroSpec: RingSpec = { ...cyl, spinMps: 0, gravityG: 0, rotationS: 0 };
    expect(outwardSpinGravityMps2(zeroSpec, -520, 0)).toBe(0);
    const coast = evaluateFreeDriftAt(
      zeroSpec,
      { ts0: 0, s: 0, u: 0, h: -520 },
      { vS: 0, vU: 2.0, vH: -1.5 },
      4.0,
    );
    expect(coast.deltaH).toBeCloseTo(-6.0, 6);
    expect(coast.deltaU).toBeCloseTo(8.0, 6);
    expect(coast.deltaS).toBeCloseTo(0, 6);

    // Trajectory path sampler matches point evaluation and has monotonic separation.
    const path = sampleFreeDriftPath(
      cyl,
      { ts0: 0, s: 0, u: 0, h: -520 },
      { vS: 0, vU: 0, vH: -1 },
      4.0,
      9,
    );
    expect(path).toHaveLength(9);
    expect(path[0]?.elapsedS).toBe(0);
    expect(path[8]?.elapsedS).toBeCloseTo(4.0, 9);
    for (let i = 1; i < path.length; i++) {
      expect(path[i]?.radialSeparationM ?? 0).toBeGreaterThan(path[i - 1]?.radialSeparationM ?? 0);
    }
  });

  it('never releases during slow walking across deck, scars, and s = 0 seam, and releases on sprint, jump, gap, or spin overload', () => {
    const spec = ringSpecFromName('hull-boots-test', presets.small).spec;
    const hatch = makeHatch('hh:0:0', 0, 2, 0, -520);

    // 1. Slow walking across varying surface grip (plate/rib/scar) and across s = 0 never releases.
    {
      const world = createWorld([HULL_WALK_FLAG]);
      setRing(world, spec, hatch.undercroftPos, [0, 0]);
      setHullSurfaceSampler(world, {
        sampleInto(pos, _detail, out) {
          // Gently undulating plate + scar grip dip (0.60) — completely walkable slowly.
          const isScar = pos.s > 30;
          out.datumM = -520;
          out.reliefM = isScar ? -0.35 : 0.2;
          out.heightM = out.datumM - out.reliefM;
          out.normalS = 0;
          out.normalU = 0;
          out.normalH = -1;
          out.material = isScar ? 'scar' : 'plate';
          out.materialId = isScar ? 3 : 0;
          out.roughness = isScar ? 0.86 : 0.62;
          out.grip = isScar ? 0.6 : 1.0;
          out.emissive = 0;
          out.featureKind = isScar ? 'impact-scar' : null;
          return out;
        },
      });
      const events: HullWalkEvent[] = [];
      onHullWalkEvent(world, (ev) => events.push(ev));

      expect(enterHullWalk(world, hatch)).toBe(true);
      expect(isHullWalkActive(world)).toBe(true);
      expect(getHullWalkState(world).phase).toBe('walking');

      // Walk slowly anti-spinward across the s = 0 wrap seam for 300 ticks (5 seconds).
      world.view.yaw = Math.PI; // -s direction
      const systems = [...discoverSystems(), hullWalkSystem];
      const consumed = { x: 0, y: 0 };
      for (let t = 0; t < 300; t++) {
        stepWorld(world, systems, input({ moveY: 1 }), consumed);
      }

      const st = getHullWalkState(world);
      expect(st.phase).toBe('walking');
      expect(events).toHaveLength(0);
      expect(st.speedMps).toBeCloseTo(DEFAULT_HULL_BOOT_CONFIG.walkSpeedMps, 1);
      expect(st.holdLoad).toBeLessThan(1);
      // Wrapped cleanly backward across s = 0 into the last tile near circumferenceM.
      expect(deltaPosS(hatch.pos, st.footPos, spec.circumferenceM)).toBeLessThan(-8);
      // Eye hangs outward (more negative h) from boots on the underside.
      expect(world.view.pos.h).toBeCloseTo(st.footPos.h - HULL_EYE_HEIGHT_M, 4);
    }

    // 2. Running (sprint) breaks magnetic boot hold with reason = 'speed'.
    {
      const world = createWorld([HULL_WALK_FLAG]);
      setRing(world, spec, hatch.undercroftPos, [0, 0]);
      setHullSurfaceSampler(world, createFlatHullSampler(-520, 1.0));
      enterHullWalk(world, hatch);
      world.view.yaw = 0;
      const events: HullWalkEvent[] = [];
      onHullWalkEvent(world, (ev) => events.push(ev));

      for (let t = 0; t < 60; t++) {
        world.input.prev = world.input.cur;
        world.input.cur = input({ moveY: 1, buttons: INPUT_BUTTONS.run });
        world.input.primed = true;
        world.tick++;
        world.clock.timeS += DT;
        stepHullWalk(world, DT);
      }
      expect(getHullWalkState(world).phase).toBe('drifting');
      expect(events.some((e) => e.type === 'released' && e.reason === 'speed')).toBe(true);
    }

    // 3. Jumping releases immediately with reason = 'jump' and follows the exact analytic path.
    {
      const world = createWorld([HULL_WALK_FLAG]);
      setRing(world, spec, hatch.undercroftPos, [0, 0]);
      setHullSurfaceSampler(world, createFlatHullSampler(-520, 1.0));
      enterHullWalk(world, hatch);
      const events: HullWalkEvent[] = [];
      onHullWalkEvent(world, (ev) => events.push(ev));

      world.input.prev = input();
      world.input.cur = input({ buttons: INPUT_BUTTONS.jump });
      world.input.primed = true;
      world.tick++;
      world.clock.timeS += DT;
      stepHullWalk(world, DT);

      const rel = events.find((e) => e.type === 'released');
      expect(rel?.type).toBe('released');
      if (rel?.type === 'released') {
        expect(rel.reason).toBe('jump');
        expect(rel.vel.vH).toBeLessThan(0);

        // Step 120 more ticks (2 s) and verify sim position lies ON the exact analytic curve.
        const releasePos = { ...rel.pos };
        const releaseVel = { ...rel.vel };
        for (let t = 0; t < 120; t++) {
          world.input.prev = world.input.cur;
          world.input.cur = input();
          world.tick++;
          world.clock.timeS += DT;
          stepHullWalk(world, DT);
        }
        const expected = evaluateFreeDriftAt(spec, releasePos, releaseVel, 120 * DT);
        const st = getHullWalkState(world);
        expect(st.phase).toBe('drifting');
        expect(Math.abs(st.footPos.h - expected.pos.h)).toBeLessThan(1e-6);
        expect(Math.abs(deltaPosS(st.footPos, expected.pos, spec.circumferenceM))).toBeLessThan(
          1e-6,
        );
      }
    }

    // 4. Stepping onto a structural gap or Option B glass strip releases with reason = 'gap'.
    {
      const world = createWorld([HULL_WALK_FLAG]);
      setRing(world, spec, hatch.undercroftPos, [0, 0]);
      const gapSampler: HullSurfaceSampler = {
        sampleInto(pos, _detail, out) {
          const inGap = pos.s > 5;
          out.datumM = -520;
          out.reliefM = inGap ? -12 : 0;
          out.heightM = inGap ? -508 : -520;
          out.normalS = 0;
          out.normalU = 0;
          out.normalH = -1;
          out.material = inGap ? 'window-frame' : 'plate';
          out.materialId = inGap ? 8 : 0;
          out.roughness = 0.5;
          out.grip = inGap ? 0.0 : 1.0;
          out.emissive = 0;
          out.featureKind = null;
          return out;
        },
      };
      setHullSurfaceSampler(world, gapSampler);
      enterHullWalk(world, hatch);
      world.view.yaw = 0;
      const events: HullWalkEvent[] = [];
      onHullWalkEvent(world, (ev) => events.push(ev));

      for (let t = 0; t < 180; t++) {
        world.input.prev = world.input.cur;
        world.input.cur = input({ moveY: 1 });
        world.input.primed = true;
        world.tick++;
        world.clock.timeS += DT;
        stepHullWalk(world, DT);
        if (getHullWalkState(world).phase === 'drifting') break;
      }
      expect(getHullWalkState(world).phase).toBe('drifting');
      expect(events.some((e) => e.type === 'released' && e.reason === 'gap')).toBe(true);
    }

    // 5. Spinning ring gravity past magnetic clamp rating releases with reason = 'overload'.
    {
      const world = createWorld([HULL_WALK_FLAG]);
      setRing(world, spec, hatch.undercroftPos, [0, 0]);
      setHullSurfaceSampler(world, createFlatHullSampler(-520, 1.0));
      enterHullWalk(world, hatch);
      setSpin(world, spinSpeedForGravity(spec.radiusM, 3.5));
      const events: HullWalkEvent[] = [];
      onHullWalkEvent(world, (ev) => events.push(ev));

      world.input.prev = input();
      world.input.cur = input();
      world.input.primed = true;
      world.tick++;
      world.clock.timeS += DT;
      stepHullWalk(world, DT);

      expect(getHullWalkState(world).phase).toBe('drifting');
      expect(events.some((e) => e.type === 'released' && e.reason === 'overload')).toBe(true);
    }
  });

  it('always catches drifting players on the tether and returns them to the last hatch (including wrap seam, checkpoints, and reduced motion)', () => {
    const spec = ringSpecFromName('hull-tether-test', cylinderPresets.islandThree).spec;
    const hatchA = makeHatch('hh:0:0', 0, 1.5, 0, -520);
    const hatchB = makeHatch('hh:0:1', 0, 14, 0, -520);

    // Standard comfort mode: walk past hatchB so lastHatch updates, release, drift across s = 0, return to hatchB.
    {
      const world = createWorld([HULL_WALK_FLAG]);
      setRing(world, spec, hatchA.undercroftPos, [0, 0]);
      setHullSurfaceSampler(world, createFlatHullSampler(-520, 1.0));
      setHullHatchesProvider(world, () => [hatchA, hatchB]);
      enterHullWalk(world, hatchA);

      // Walk +s until passing hatchB's checkpoint radius.
      world.view.yaw = 0;
      for (let t = 0; t < 260; t++) {
        world.input.prev = world.input.cur;
        world.input.cur = input({ moveY: 1 });
        world.input.primed = true;
        world.tick++;
        world.clock.timeS += DT;
        stepHullWalk(world, DT);
      }
      expect(getHullWalkState(world).lastHatchId).toBe(hatchB.id);

      // Release manually and let tether automatically catch & reel back to hatchB.
      expect(releaseHullBoots(world, 'manual', 2.0)).toBe(true);
      const events: HullWalkEvent[] = [];
      for (let t = 0; t < 900; t++) {
        world.input.prev = world.input.cur;
        world.input.cur = input();
        world.tick++;
        world.clock.timeS += DT;
        stepHullWalk(world, DT);
        events.push(...drainHullWalkEvents(world));
        if (getHullWalkState(world).phase === 'walking') break;
      }

      const st = getHullWalkState(world);
      expect(st.phase).toBe('walking');
      expect(st.lastHatchId).toBe(hatchB.id);
      expect(Math.abs(deltaPosS(st.footPos, hatchB.pos, spec.circumferenceM))).toBeLessThan(1e-6);
      expect(Math.abs(st.footPos.u - hatchB.pos.u)).toBeLessThan(1e-6);
      expect(Math.abs(st.footPos.h - hatchB.pos.h)).toBeLessThan(1e-6);

      const engaged = events.find((e) => e.type === 'tetherReturn' && e.stage === 'engaged');
      const arrived = events.find((e) => e.type === 'tetherReturn' && e.stage === 'arrived');
      expect(engaged).toBeDefined();
      expect(arrived).toBeDefined();
      if (arrived?.type === 'tetherReturn') {
        expect(arrived.hatchId).toBe(hatchB.id);
        expect(arrived.maxDriftDistanceM).toBeGreaterThanOrEqual(
          DEFAULT_HULL_TETHER_CONFIG.maxDriftDistanceM * 0.9,
        );
      }

      // Cycle back inside through hatchB into the undercroft chamber.
      expect(exitHullWalk(world)).toBe(true);
      expect(isHullWalkActive(world)).toBe(false);
      expect(getHullWalkState(world).phase).toBe('inside');
      expect(world.view.pos.h).toBeCloseTo(hatchB.undercroftPos.h, 6);
    }

    // Reduced-motion comfort setting shortens the fall distance and return time.
    {
      const world = createWorld([HULL_WALK_FLAG]);
      setRing(world, spec, hatchA.undercroftPos, [0, 0]);
      setHullSurfaceSampler(world, createFlatHullSampler(-520, 1.0));
      setHullWalkComfort(world, { reducedMotion: true, showFloorGrid: true, fixedHorizon: true });
      enterHullWalk(world, hatchA);
      releaseHullBoots(world, 'manual', 1.5);

      let ticksToReturn = 0;
      const events: HullWalkEvent[] = [];
      for (let t = 0; t < 600; t++) {
        world.input.prev = world.input.cur;
        world.input.cur = input();
        world.tick++;
        world.clock.timeS += DT;
        stepHullWalk(world, DT);
        events.push(...drainHullWalkEvents(world));
        ticksToReturn++;
        if (getHullWalkState(world).phase === 'walking') break;
      }

      const st = getHullWalkState(world);
      expect(st.phase).toBe('walking');
      expect(st.comfort.reducedMotion).toBe(true);
      expect(Math.abs(deltaPosS(st.footPos, hatchA.pos, spec.circumferenceM))).toBeLessThan(1e-6);
      const arrived = events.find((e) => e.type === 'tetherReturn' && e.stage === 'arrived');
      expect(arrived?.type).toBe('tetherReturn');
      if (arrived?.type === 'tetherReturn') {
        expect(arrived.reducedMotion).toBe(true);
        expect(arrived.maxDriftDistanceM).toBeLessThan(
          DEFAULT_HULL_TETHER_CONFIG.maxDriftDistanceM,
        );
        expect(arrived.driftDurationS).toBeLessThanOrEqual(
          REDUCED_MOTION_HULL_TETHER_CONFIG.maxDriftDurationS + DT * 2,
        );
      }
      expect(ticksToReturn).toBeLessThan(320);

      // Manual recall immediately triggers tether return.
      releaseHullBoots(world, 'manual', 1.0);
      expect(triggerTetherReturn(world)).toBe(true);
      expect(getHullWalkState(world).phase).toBe('tether-returning');
    }
  });

  it('stays completely inert when ?flags=hull-walk is off and meets sim tick budget', async () => {
    const spec = ringSpecFromName('hull-budget-test', presets.small).spec;
    const hatch = makeHatch('hh:0:0', 0, 0, 0, -520);

    // Flag off: entering fails and ticking does nothing to view or outbox.
    const dormantWorld = createWorld([]);
    setRing(dormantWorld, spec, { ts0: 0, s: 10, u: 0, h: 12 }, [0, 0]);
    expect(enterHullWalk(dormantWorld, hatch)).toBe(false);
    hullWalkSystem.tick(dormantWorld, DT);
    expect(isHullWalkActive(dormantWorld)).toBe(false);
    expect(dormantWorld.view.pos.h).toBe(12);
    expect(dormantWorld.outbox).toEqual([]);

    // Zero-alloc evaluateFreeDriftInto parity + sim tick budget (1,024 ticks).
    const activeWorld = createWorld([HULL_WALK_FLAG]);
    setRing(activeWorld, spec, hatch.undercroftPos, [0, 0]);
    setHullSurfaceSampler(activeWorld, createFlatHullSampler(-520, 1.0));
    enterHullWalk(activeWorld, hatch);

    const scratchDrift = createFreeDriftSample();
    const p0: RingPos = { ts0: 2, s: 10, u: 50, h: -520 };
    const v0: HullVelocity = { vS: 1.5, vU: -0.5, vH: -1.0 };
    const allocDrift = evaluateFreeDriftAt(spec, p0, v0, 3.5);
    evaluateFreeDriftInto(spec, p0, v0, 3.5, scratchDrift);
    expect(scratchDrift.pos).toEqual(allocDrift.pos);
    expect(scratchDrift.vel).toEqual(allocDrift.vel);

    // Also verify wrap-seam wrapPos sanity on release.
    const wrappedPos: RingPos = {
      ts0: p0.ts0,
      s: p0.s + spec.circumferenceM - 5,
      u: p0.u,
      h: p0.h,
    };
    wrapPos(wrappedPos, spec.circumferenceM);
    const wrappedDrift = evaluateFreeDriftAt(spec, wrappedPos, v0, 2.0);
    expect(Number.isFinite(wrappedDrift.pos.h)).toBe(true);

    // Budget: 1,024 steady-state hull-walk ticks < 2 ms real (20 ms CI Rule-9).
    const budget = await measureBudget(
      () => {
        activeWorld.input.prev = activeWorld.input.cur;
        activeWorld.input.cur = input({ moveY: 1 });
        activeWorld.input.primed = true;
        for (let i = 0; i < 1024; i++) {
          activeWorld.tick++;
          activeWorld.clock.timeS += DT;
          stepHullWalk(activeWorld, DT);
        }
      },
      { rounds: 5, warmups: 1 },
    );
    console.log(
      `[sim-hull-walk] 1024 ticks: raw=${budget.ms.toFixed(3)} ms, norm=${budget.normalisedMs.toFixed(3)} ms (factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(budget.normalisedMs).toBeLessThan(20);
  });
  it('walks the real generated underside of amber-hollow from a worldgen hatch, falls, and is returned', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = sharedRingContext(spec);
    const hatch = hullHatches(ctx, 0)[0];
    expect(hatch).toBeDefined();
    if (!hatch) return;

    const world = createWorld([HULL_WALK_FLAG]);
    setRing(world, spec, hatch.undercroftPos, [0, 0]);
    const events: HullWalkEvent[] = [];
    onHullWalkEvent(world, (e) => events.push(e));

    // No sampler attached: the walk uses worldgen's own hull surface and hatches.
    expect(enterHullWalk(world, hatch)).toBe(true);
    const start = getHullWalkState(world);
    const surf = hullSurface(ctx, hatch.pos, 'fine');
    expect(start.footPos.h).toBeCloseTo(surf.heightM, 9);
    expect(start.surfaceMaterial).toBe('hatch');
    expect(start.footPos.h).toBeLessThan(hatch.foundationH);

    // Slow walk spinward for 6 s over real ribs, plates and seams: boots never let go, and the
    // feet follow the generated surface exactly.
    world.view.yaw = 0;
    for (let t = 0; t < 360; t++) {
      world.input.prev = world.input.cur;
      world.input.cur = input({ moveY: 1 });
      world.input.primed = true;
      world.tick++;
      world.clock.timeS += DT;
      stepHullWalk(world, DT);
    }
    const walked = getHullWalkState(world);
    expect(walked.phase).toBe('walking');
    expect(events).toHaveLength(0);
    expect(walked.footPos.h).toBeCloseTo(hullSurface(ctx, walked.footPos, 'fine').heightM, 9);
    expect(deltaPosS(hatch.pos, walked.footPos, spec.circumferenceM)).toBeGreaterThan(10);

    // Jump off: exact free drift, the tether catches, and reels back to the worldgen hatch.
    world.input.prev = input();
    world.input.cur = input({ buttons: INPUT_BUTTONS.jump });
    world.tick++;
    world.clock.timeS += DT;
    stepHullWalk(world, DT);
    expect(getHullWalkState(world).phase).toBe('drifting');
    for (let t = 0; t < 900 && getHullWalkState(world).phase !== 'walking'; t++) {
      world.input.prev = world.input.cur;
      world.input.cur = input();
      world.tick++;
      world.clock.timeS += DT;
      stepHullWalk(world, DT);
    }
    const back = getHullWalkState(world);
    expect(back.phase).toBe('walking');
    expect(back.lastHatchId).toBe(hatch.id);
    expect(Math.abs(deltaPosS(back.footPos, hatch.pos, spec.circumferenceM))).toBeLessThan(1e-6);
    expect(events.map((e) => (e.type === 'released' ? e.reason : e.stage))).toEqual([
      'jump',
      'engaged',
      'arrived',
    ]);

    // Cycle back in to the verified undercroft chamber above the hatch.
    expect(exitHullWalk(world)).toBe(true);
    expect(world.view.pos.h).toBeCloseTo(hatch.undercroftPos.h, 6);
  });
});
