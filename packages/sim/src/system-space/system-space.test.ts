import { emptyInputState, floorMod } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { system as clockSystem } from '../clock/system.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import {
  createRingStarFrame,
  ringPosToStarPosVelInto,
  smootherstep01,
  starPosToRingPosInto,
  updateRingStarFrame,
  updateShadowPlatesInto,
} from './orbit.ts';
import { nearestRimPortInto, rimPortsForRing } from './ports.ts';
import {
  abortSystemSpaceToSurface,
  beginReturnEntry,
  beginRimLaunch,
  getSystemSpaceState,
  requestInterRingJump,
  setOrbitalControls,
  systemSpaceEnabled,
} from './state.ts';
import { system as systemSpaceSystem } from './system.ts';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_LAUNCH_DURATION_S,
  SYSTEM_SPACE_PORT_ABOVE_RIM_M,
  SYSTEM_SPACE_RETURN_DURATION_S,
  SYSTEM_SPACE_TRAJECTORY_SAMPLES,
} from './types.ts';

function stepTicks(world: ReturnType<typeof createWorld>, ticks: number, dtS = 1 / 60): void {
  const systems = [clockSystem, systemSpaceSystem];
  const consumed = { x: 0, y: 0 };
  const input = emptyInputState();
  for (let i = 0; i < ticks; i++) {
    stepWorld(world, systems, input, consumed, dtS);
  }
}

describe('sim-system-space (Wave M6-A)', () => {
  it('auto-discovers cleanly at unique order 240 and stays strictly dormant without ?flags=system-space', async () => {
    const discovered = discoverSystems();
    const sys = discovered.find((s) => s.name === 'system-space');
    expect(sys).toBeDefined();
    expect(sys?.order).toBe(240);

    const { spec } = ringSpecFromName('salt-reef', { ringClass: 'small' });
    const dormantWorld = createWorld();
    setRing(dormantWorld, spec, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    expect(systemSpaceEnabled(dormantWorld)).toBe(false);

    stepTicks(dormantWorld, 5);
    expect(getSystemSpaceState(dormantWorld)).toBeNull();
    expect(beginRimLaunch(dormantWorld, { fastEngage: true })).toEqual({
      ok: false,
      reason: 'disabled',
    });

    // Real dormant budget: <= 0.005 ms/tick; CI assertion uses 10x limit per Rule 9.
    const idleN = 5_000;
    const idleBudget = await measureBudget(
      () => {
        for (let i = 0; i < idleN; i++) {
          systemSpaceSystem.tick(dormantWorld, 1 / 60);
        }
      },
      { rounds: 3 },
    );
    const idleMs = idleBudget.normalisedMs / idleN;
    console.info(
      `[sim-system-space] idle=${(idleMs * 1000).toFixed(4)}us/tick (factor=${idleBudget.runnerFactor.toFixed(2)}, budget=5us)`,
    );
    expect(idleMs).toBeLessThan(0.05);
  });

  it('places deterministic rim ports above rim walls on both edges and measures seam-wrapped nearest distances', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'orbital' });
    const ports = rimPortsForRing(spec);
    expect(ports.length).toBeGreaterThanOrEqual(4);
    expect(ports.length % 2).toBe(0);

    const northCount = ports.filter((p) => p.rimSide === 'north').length;
    const southCount = ports.filter((p) => p.rimSide === 'south').length;
    expect(northCount).toBe(southCount);

    for (const p of ports) {
      expect(p.pos.h).toBeGreaterThanOrEqual(spec.rimWallHeightM + SYSTEM_SPACE_PORT_ABOVE_RIM_M);
      expect(Math.abs(p.pos.u)).toBeGreaterThan(spec.widthM * 0.4);
      expect(p.spinSpeedMps).toBe(spec.spinMps);
    }

    const portZero = ports[0];
    expect(portZero).toBeDefined();
    if (!portZero) return;

    const out = { port: null as (typeof ports)[number] | null, distM: Number.POSITIVE_INFINITY };
    nearestRimPortInto(spec, portZero.pos, out);
    expect(out.port?.id).toBe(portZero.id);
    expect(out.distM).toBe(0);

    const wrappedCheckPos = {
      ts0: Math.max(
        0,
        Math.floor(
          floorMod(portZero.pos.ts0 * 64 + portZero.pos.s - 250, spec.circumferenceM) / 64,
        ),
      ),
      s: floorMod(portZero.pos.s - 250, 64),
      u: portZero.pos.u,
      h: portZero.pos.h,
    };
    nearestRimPortInto(spec, wrappedCheckPos, out);
    expect(out.port?.id).toBe(portZero.id);
    expect(out.distM).toBeLessThan(300);
  });

  it('preserves ring spin velocity (~7 km/s small, ~1,225 km/s great) during launch and inertial Float64 flight', () => {
    for (const preset of [
      {
        name: 'salt-reef',
        overrides: { ringClass: 'small', gravityG: 1, radiusM: 5_000_000 },
        minSpin: 6_500,
        maxSpin: 7_500,
        expectPlates: false,
      },
      {
        name: 'pale-span',
        overrides: { ringClass: 'great', gravityG: 1, radiusM: 1.53e11 },
        minSpin: 1_150_000,
        maxSpin: 1_300_000,
        expectPlates: true,
      },
    ] as const) {
      const { spec } = ringSpecFromName(preset.name, preset.overrides);
      expect(spec.spinMps).toBeGreaterThan(preset.minSpin);
      expect(spec.spinMps).toBeLessThan(preset.maxSpin);

      const world = createWorld([SYSTEM_SPACE_FLAG]);
      setRing(world, spec, { ts0: 0, s: 20, u: 0, h: 10 }, [0, 0]);
      stepTicks(world, 2);

      const surfaceSnap = getSystemSpaceState(world);
      expect(surfaceSnap).not.toBeNull();
      expect(surfaceSnap?.phase).toBe('on-ring');
      expect(surfaceSnap?.canLaunchFromPort).toBe(false);
      expect(beginRimLaunch(world)).toEqual({
        ok: false,
        reason: 'out-of-range',
        portId: surfaceSnap?.nearestPortId ?? undefined,
      });

      const launchRes = beginRimLaunch(world, { fastEngage: true });
      expect(launchRes.ok).toBe(true);
      expect(getSystemSpaceState(world)?.phase).toBe('launching');

      const launchTicks = Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S * 60) + 2;
      stepTicks(world, launchTicks);

      const orbital = getSystemSpaceState(world);
      expect(orbital).not.toBeNull();
      if (!orbital) return;
      expect(orbital.phase).toBe('orbital');
      expect(orbital.inOrbitalSpace).toBe(true);
      expect(orbital.trajectoryCount).toBe(SYSTEM_SPACE_TRAJECTORY_SAMPLES);
      if (preset.expectPlates) {
        expect(orbital.shadowPlates).not.toBeNull();
      } else {
        expect(orbital.shadowPlates).toBeNull();
      }

      // Spin-matched tangential release velocity stays at ring.spinMps magnitude relative to ring center.
      const frame = createRingStarFrame();
      updateRingStarFrame(spec, world.clock.timeS, frame);
      const vRelCenter = Math.hypot(
        orbital.shipStarVel.x - frame.centerVel.x,
        orbital.shipStarVel.y - frame.centerVel.y,
        orbital.shipStarVel.z - frame.centerVel.z,
      );
      expect(vRelCenter).toBeGreaterThan(spec.spinMps * 0.9);

      // Verify exact Float64 straight-line inertial coast with zero controls.
      const px0 = orbital.shipStarPos.x;
      const py0 = orbital.shipStarPos.y;
      const pz0 = orbital.shipStarPos.z;
      const vx0 = orbital.shipStarVel.x;
      const vy0 = orbital.shipStarVel.y;
      const vz0 = orbital.shipStarVel.z;
      stepTicks(world, 60, 1 / 60);
      const after1s = getSystemSpaceState(world);
      expect(after1s).not.toBeNull();
      if (!after1s) return;
      expect(after1s.shipStarPos.x - px0).toBeCloseTo(vx0, 3);
      expect(after1s.shipStarPos.y - py0).toBeCloseTo(vy0, 3);
      expect(after1s.shipStarPos.z - pz0).toBeCloseTo(vz0, 3);
    }
  });

  it('supports assisted whole-ring flight controls, Builders Gate jump requests, and spin-matching return docking', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'orbital' });
    const world = createWorld([SYSTEM_SPACE_FLAG]);
    const ports = rimPortsForRing(spec);
    const gatePort = ports.find((p) => p.hasBuildersGate);
    expect(gatePort).toBeDefined();
    if (!gatePort) return;
    setRing(world, spec, gatePort.pos, [0, 0]);
    stepTicks(world, 1);

    expect(getSystemSpaceState(world)?.canLaunchFromPort).toBe(true);
    expect(beginRimLaunch(world).ok).toBe(true);
    stepTicks(world, Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S * 60) + 2);

    // Pull outward with assisted boost controls to inspect the whole ring.
    setOrbitalControls(world, { strafe: 1, boost: true });
    stepTicks(world, 30);
    setOrbitalControls(world, { strafe: 0, boost: false, matchRingSpin: true });
    stepTicks(world, 120);

    const orb = getSystemSpaceState(world);
    expect(orb?.phase).toBe('orbital');
    expect(requestInterRingJump(world, 'pale-span')).toEqual({
      ok: true,
      targetRingName: 'pale-span',
      gatePortId: gatePort.id,
    });
    expect(getSystemSpaceState(world)?.jumpRequestCount).toBe(1);

    // Initiate return entry back to rim port and verify clean docking + teleport to dockPos.
    expect(beginReturnEntry(world, gatePort.id)).toEqual({ ok: true, portId: gatePort.id });
    expect(getSystemSpaceState(world)?.phase).toBe('returning');

    stepTicks(world, Math.ceil(SYSTEM_SPACE_RETURN_DURATION_S * 60) + 2);
    const docked = getSystemSpaceState(world);
    expect(docked?.phase).toBe('on-ring');
    expect(docked?.inOrbitalSpace).toBe(false);
    expect(docked?.guidance.spinMatched).toBe(true);
    expect(docked?.guidance.relativeSpeedMps).toBeLessThan(1.0);
    expect(world.view.pos.ts0).toBe(gatePort.dockPos.ts0);
    expect(world.view.pos.u).toBeCloseTo(gatePort.dockPos.u, 6);
    expect(world.view.pos.h).toBeCloseTo(gatePort.dockPos.h, 6);

    // Verify helper abort resets cleanly too.
    beginRimLaunch(world, { fastEngage: true });
    expect(getSystemSpaceState(world)?.phase).toBe('launching');
    abortSystemSpaceToSurface(world);
    expect(getSystemSpaceState(world)?.phase).toBe('on-ring');
    expect(ringPosToStarPosVelInto).toBeDefined();
    teleport(world, gatePort.pos, [0, 0]);
  });

  it('meets <= 0.15 ms/tick active CPU budget via measureBudget with zero per-frame allocations', async () => {
    const { spec } = ringSpecFromName('pale-span', { ringClass: 'great' });
    const world = createWorld([SYSTEM_SPACE_FLAG]);
    setRing(world, spec, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    beginRimLaunch(world, { fastEngage: true });
    stepTicks(world, Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S * 60) + 5);

    const snapRef = getSystemSpaceState(world);
    const activeN = 1_000;
    // Real active budget: <= 0.15 ms/tick; CI assertion uses 10x ceiling per Rule 9.
    const activeBudget = await measureBudget(
      () => {
        for (let i = 0; i < activeN; i++) {
          systemSpaceSystem.tick(world, 1 / 60);
        }
      },
      { rounds: 3 },
    );
    const activeMs = activeBudget.normalisedMs / activeN;
    console.info(
      `[sim-system-space] active=${(activeMs * 1000).toFixed(3)}us/tick (factor=${activeBudget.runnerFactor.toFixed(2)}, budget=150us)`,
    );
    expect(getSystemSpaceState(world)).toBe(snapRef);
    expect(activeMs).toBeLessThan(1.5);
  });

  it('enforces gate proximity on-ring, resets orbital state & view mode across ring switches and flag disable, and guards non-finite orbit math (#1573)', () => {
    const { spec: specA } = ringSpecFromName('amber-hollow', { ringClass: 'orbital' });
    const { spec: specB } = ringSpecFromName('salt-reef', { ringClass: 'small' });
    const portsA = rimPortsForRing(specA);
    const gatePort = portsA.find((p) => p.hasBuildersGate);
    const nonGatePort = portsA.find((p) => !p.hasBuildersGate);
    expect(gatePort).toBeDefined();
    expect(nonGatePort).toBeDefined();
    if (!gatePort || !nonGatePort) return;

    // 1. On-ring inter-ring jump requires being within engage range of a gate-equipped port.
    const world = createWorld([SYSTEM_SPACE_FLAG]);
    setRing(world, specA, { ts0: gatePort.pos.ts0, s: gatePort.pos.s, u: 0, h: 10 }, [0, 0]);
    stepTicks(world, 1);
    expect(requestInterRingJump(world, 'pale-span')).toEqual({
      ok: false,
      reason: 'no-gate-in-range',
    });

    // Standing right on a non-gate port must also be rejected!
    teleport(world, nonGatePort.pos, [0, 0]);
    stepTicks(world, 1);
    expect(requestInterRingJump(world, 'pale-span')).toEqual({
      ok: false,
      reason: 'no-gate-in-range',
    });

    // Standing on a gate-equipped port succeeds.
    teleport(world, gatePort.pos, [0, 0]);
    stepTicks(world, 1);
    expect(requestInterRingJump(world, 'pale-span')).toEqual({
      ok: true,
      targetRingName: 'pale-span',
      gatePortId: gatePort.id,
    });

    // 2. Switching rings mid-orbit hides stale snapshot, restores walk mode, clears controls & allows new launch.
    expect(beginRimLaunch(world).ok).toBe(true);
    setOrbitalControls(world, { forward: 1, boost: true });
    stepTicks(world, Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S * 60) + 2);
    expect(getSystemSpaceState(world)?.phase).toBe('orbital');
    expect(world.view.mode).toBe('fly');

    setRing(world, specB, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    expect(getSystemSpaceState(world)).toBeNull();
    // Cannot return-dock on specB using specA's orbital phase!
    expect(beginReturnEntry(world)).toEqual({ ok: false, reason: 'not-in-space' });
    expect(world.view.mode).toBe('walk');
    stepTicks(world, 1);
    const snapB = getSystemSpaceState(world);
    expect(snapB?.phase).toBe('on-ring');
    expect(snapB?.inOrbitalSpace).toBe(false);
    expect(snapB?.jumpRequestCount).toBe(0);
    // Launch on specB must succeed immediately instead of returning 'already-launched'.
    expect(beginRimLaunch(world, { fastEngage: true }).ok).toBe(true);
    expect(world.view.mode).toBe('fly');

    // 3. Disabling ?flags=system-space mid-launch tears down orbital state & restores walk mode.
    (world.flags as Set<string>).delete(SYSTEM_SPACE_FLAG);
    stepTicks(world, 1);
    expect(world.view.mode).toBe('walk');
    expect(getSystemSpaceState(world)).toBeNull();
    (world.flags as Set<string>).add(SYSTEM_SPACE_FLAG);
    stepTicks(world, 1);
    expect(getSystemSpaceState(world)?.phase).toBe('on-ring');
    expect(getSystemSpaceState(world)?.inOrbitalSpace).toBe(false);

    // 4. abortSystemSpaceToSurface restores saved walk mode too.
    expect(beginRimLaunch(world, { fastEngage: true }).ok).toBe(true);
    expect(world.view.mode).toBe('fly');
    abortSystemSpaceToSurface(world);
    expect(world.view.mode).toBe('walk');

    // 5. Non-finite orbit math inputs yield finite results without NaNs.
    expect(smootherstep01(Number.NaN)).toBe(0);
    const frame = createRingStarFrame();
    updateRingStarFrame(specA, Number.NaN, frame);
    expect(Number.isFinite(frame.ringPhaseRad)).toBe(true);
    expect(Number.isFinite(frame.center.x)).toBe(true);

    const outPos = { x: 0, y: 0, z: 0 };
    const outVel = { x: 0, y: 0, z: 0 };
    ringPosToStarPosVelInto(
      specA,
      frame,
      { ts0: Number.POSITIVE_INFINITY, s: Number.NaN, u: Number.NaN, h: Number.NEGATIVE_INFINITY },
      outPos,
      outVel,
    );
    expect(Number.isFinite(outPos.x)).toBe(true);
    expect(Number.isFinite(outVel.z)).toBe(true);

    const ringOut = { ts0: 0, s: 0, u: 0, h: 0 };
    starPosToRingPosInto(
      specA,
      frame,
      { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NaN },
      ringOut,
    );
    expect(Number.isFinite(ringOut.ts0)).toBe(true);
    expect(Number.isFinite(ringOut.s)).toBe(true);
    expect(Number.isFinite(ringOut.h)).toBe(true);

    const { spec: greatSpec } = ringSpecFromName('pale-span', { ringClass: 'great' });
    const plates = { count: 0, plateRadiusM: 0, angularLength: 0, phaseRad: 0 };
    expect(updateShadowPlatesInto(greatSpec, Number.NaN, plates)).toBe(true);
    expect(Number.isFinite(plates.phaseRad)).toBe(true);

    // 6. Extreme clockTimeS, luminosity, ts0=1e308, huge port distances, prototype condition, and nullish API calls stay finite.
    const extremeOrb = {
      ...specA,
      condition: 'constructor' as unknown as typeof specA.condition,
      widthM: Number.NaN,
      rimWallHeightM: Number.NaN,
      star: { ...specA.star, luminositySun: 1e308 },
    };
    updateRingStarFrame(extremeOrb, 1e308, frame);
    expect(Number.isFinite(frame.ringPhaseRad)).toBe(true);
    expect(Number.isFinite(frame.center.x)).toBe(true);
    expect(Number.isFinite(frame.centerVel.x)).toBe(true);
    expect(Number.isFinite(frame.starRadiusM)).toBe(true);
    expect(updateShadowPlatesInto(greatSpec, 1e308, plates)).toBe(true);
    expect(Number.isFinite(plates.phaseRad)).toBe(true);

    ringPosToStarPosVelInto(specA, frame, { ts0: 1e308, s: 10, u: 0, h: 10 }, outPos, outVel);
    expect(Number.isFinite(outPos.x)).toBe(true);
    expect(Number.isFinite(outVel.x)).toBe(true);

    const extremePorts = rimPortsForRing(extremeOrb);
    expect(extremePorts.length).toBeGreaterThanOrEqual(4);
    expect(extremePorts[0]?.conditionFactor).toBe(0.9);
    expect(Number.isFinite(extremePorts[0]?.pos.u)).toBe(true);
    expect(Number.isFinite(extremePorts[0]?.pos.h)).toBe(true);

    const nearestOut = {
      port: null as ReturnType<typeof rimPortsForRing>[number] | null,
      distM: 0,
    };
    nearestRimPortInto(specA, { ts0: 0, s: 0, u: 1e200, h: 0 }, nearestOut);
    expect(nearestOut.port).not.toBeNull();
    expect(Number.isFinite(nearestOut.distM)).toBe(true);

    expect(rimPortsForRing(null as never)).toEqual([]);
    expect(getSystemSpaceState(null as never)).toBeNull();
    expect(() => setOrbitalControls(world, null as never)).not.toThrow();
    expect(beginRimLaunch(null as never, null as never)).toEqual({ ok: false, reason: 'disabled' });
    expect(beginRimLaunch(world, null as never).ok).toBe(true);
    abortSystemSpaceToSurface(world);
    expect(requestInterRingJump(world, null as unknown as string)).toEqual({
      ok: false,
      reason: 'invalid-target',
    });
    expect(() => abortSystemSpaceToSurface(null as never)).not.toThrow();
  });
});
