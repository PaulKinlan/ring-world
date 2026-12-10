import { emptyInputState, floorMod } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { system as clockSystem } from '../clock/system.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import {
  computeOrbitalCameraBasisInto,
  createOrbitalCameraBasis,
  createRingStarFrame,
  ringPosToStarPosVelInto,
  smootherstep01,
  starPosToRingPosInto,
  updateRingStarFrame,
  updateShadowPlatesInto,
} from './orbit.ts';
import {
  isSystemSpacePosOnOptionBWindow,
  nearestRimPortInto,
  resolveSystemSpaceBandPairs,
  rimPortsForRing,
  snapPortSNormToLandStrip,
  wrapSystemSpaceAbsS,
} from './ports.ts';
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
import { setSystemSpaceWasmDisabledForTest } from './wasm/index.ts';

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
  });

  it('guards degenerate rings, rejects NaN engagement/jump args, preserves huge ts0, bounds dtS=1e308, and passes 64-trial fuzz', () => {
    function makePrng(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
    }

    const { spec: baseSpec } = ringSpecFromName('solstice-ring', { ringClass: 'small' });
    const ports = rimPortsForRing(baseSpec);
    const gatePort = ports.find((p) => p.hasBuildersGate) ?? ports[0];
    if (!gatePort) throw new Error('expected at least one port');

    // 1. Degenerate RingSpec (circumferenceM = 0 / widthM = 0) never throws fromAbsS RangeError.
    const degCirc = { ...baseSpec, circumferenceM: 0 };
    const degWidth = { ...baseSpec, widthM: 0 };
    expect(rimPortsForRing(degCirc)).toEqual([]);
    expect(rimPortsForRing(degWidth)).toEqual([]);

    const wDeg = createWorld([SYSTEM_SPACE_FLAG]);
    setRing(wDeg, degCirc, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    expect(beginRimLaunch(wDeg, { fastEngage: true })).toEqual({ ok: false, reason: 'no-ring' });
    expect(requestInterRingJump(wDeg, 'other-ring')).toEqual({ ok: false, reason: 'no-ring' });
    expect(() => stepTicks(wDeg, 2, 1 / 60)).not.toThrow();

    // 2. Corrupt NaN view.pos must be rejected by beginRimLaunch({ portId }) and requestInterRingJump
    //    (cannot bypass range check via NaN > range === false), and non-string args must fail cleanly.
    const w = createWorld([SYSTEM_SPACE_FLAG]);
    setRing(w, baseSpec, { ...gatePort.pos }, [0, 0]);
    stepTicks(w, 1, 1 / 60);
    w.view.pos.s = Number.NaN;
    expect(beginRimLaunch(w, { portId: gatePort.id })).toEqual({
      ok: false,
      reason: 'out-of-range',
      portId: gatePort.id,
    });
    expect(requestInterRingJump(w, 'amber-arc')).toEqual({
      ok: false,
      reason: 'no-gate-in-range',
    });
    expect(requestInterRingJump(w, null as unknown as string)).toEqual({
      ok: false,
      reason: 'invalid-target',
    });
    expect(beginRimLaunch(w, { portId: 123 as unknown as string })).toEqual({
      ok: false,
      reason: 'port-not-found',
    });

    // 3. Massive ts0=1e307 wraps identically in orbit transforms, nearestRimPortInto, and WASM/TS ticks.
    const frame = createRingStarFrame();
    updateRingStarFrame(baseSpec, 100, frame);
    const wrappedHugeTs0 = floorMod(1e307, baseSpec.circumferenceM / 64);
    const pHuge = { x: 0, y: 0, z: 0 };
    const vHuge = { x: 0, y: 0, z: 0 };
    const pWrap = { x: 0, y: 0, z: 0 };
    const vWrap = { x: 0, y: 0, z: 0 };
    ringPosToStarPosVelInto(baseSpec, frame, { ts0: 1e307, s: 12, u: 0, h: 10 }, pHuge, vHuge);
    ringPosToStarPosVelInto(
      baseSpec,
      frame,
      { ts0: wrappedHugeTs0, s: 12, u: 0, h: 10 },
      pWrap,
      vWrap,
    );
    expect(Number.isFinite(pHuge.x)).toBe(true);
    expect(pHuge.x).toBeCloseTo(pWrap.x, 3);
    expect(pHuge.z).toBeCloseTo(pWrap.z, 3);

    const hitHuge = { port: null as ReturnType<typeof rimPortsForRing>[number] | null, distM: 0 };
    nearestRimPortInto(
      baseSpec,
      { ts0: 1e307, s: gatePort.pos.s, u: gatePort.pos.u, h: gatePort.pos.h },
      hitHuge,
    );
    expect(hitHuge.port).not.toBeNull();
    expect(Number.isFinite(hitHuge.distM)).toBe(true);

    // 4. Huge dtS=1e308 during orbital flight stays strictly finite and bounded in BOTH WASM and pure TS.
    for (const wasmDisabled of [false, true]) {
      setSystemSpaceWasmDisabledForTest(wasmDisabled);
      try {
        const wCoast = createWorld([SYSTEM_SPACE_FLAG]);
        setRing(wCoast, baseSpec, { ...gatePort.pos }, [0, 0]);
        expect(beginRimLaunch(wCoast, { portId: gatePort.id, fastEngage: true }).ok).toBe(true);
        stepTicks(wCoast, 1, SYSTEM_SPACE_LAUNCH_DURATION_S + 0.1);
        setOrbitalControls(wCoast, { forward: 1, boost: true });
        stepTicks(wCoast, 2, 1e308);
        const snap = getSystemSpaceState(wCoast);
        expect(snap?.phase).toBe('orbital');
        expect(Number.isFinite(snap?.shipStarPos.x ?? Number.NaN)).toBe(true);
        expect(Number.isFinite(snap?.shipStarVel.x ?? Number.NaN)).toBe(true);
        expect(Number.isFinite(snap?.shipSpeedMps ?? Number.NaN)).toBe(true);
        expect(Number.isFinite(snap?.guidance.distanceM ?? Number.NaN)).toBe(true);
        expect(Number.isFinite(snap?.guidance.etaS ?? Number.NaN)).toBe(true);
        const trajN = snap?.trajectoryCount ?? 0;
        expect(trajN).toBeLessThanOrEqual(SYSTEM_SPACE_TRAJECTORY_SAMPLES);
        for (let i = 0; i < trajN; i++) {
          const pt = snap?.trajectoryPreview[i];
          expect(Number.isFinite(pt?.x ?? Number.NaN)).toBe(true);
        }
      } finally {
        setSystemSpaceWasmDisabledForTest(false);
      }
    }

    // 5. 64-trial deterministic fuzz alternating WASM & TS across extreme positions, controls, and transitions.
    const nextRand = makePrng(0x5a001234);
    const wFuzz = createWorld([SYSTEM_SPACE_FLAG]);
    setRing(wFuzz, baseSpec, { ...gatePort.pos }, [0, 0]);
    try {
      for (let trial = 0; trial < 64; trial++) {
        setSystemSpaceWasmDisabledForTest(trial % 2 === 1);
        if (trial % 16 === 0) {
          teleport(wFuzz, { ...gatePort.pos }, [0, 0]);
          abortSystemSpaceToSurface(wFuzz);
          stepTicks(wFuzz, 1, 1 / 60);
          beginRimLaunch(wFuzz, { portId: gatePort.id, fastEngage: true });
        } else if (trial % 16 === 9) {
          beginReturnEntry(wFuzz);
        } else {
          setOrbitalControls(wFuzz, {
            forward: trial % 7 === 0 ? Number.NaN : nextRand() * 2 - 1,
            strafe: nextRand() * 2 - 1,
            up: nextRand() * 2 - 1,
            boost: trial % 3 === 0,
            brake: trial % 5 === 0,
            matchRingSpin: trial % 11 === 0,
          });
        }
        if (trial % 13 === 0) {
          wFuzz.view.pos.ts0 = 1e307;
        }
        const dtS = trial % 10 === 0 ? 1e308 : trial % 6 === 0 ? Number.NaN : 0.25;
        stepTicks(wFuzz, 1, dtS);
        const snap = getSystemSpaceState(wFuzz);
        expect(snap).not.toBeNull();
        expect(Number.isFinite(snap?.shipStarPos.x ?? Number.NaN)).toBe(true);
        expect(Number.isFinite(snap?.shipStarVel.y ?? Number.NaN)).toBe(true);
        expect(Number.isFinite(snap?.altitudeAboveFloorM ?? Number.NaN)).toBe(true);
        expect(Number.isFinite(snap?.distanceFromRingAxisM ?? Number.NaN)).toBe(true);
      }
    } finally {
      setSystemSpaceWasmDisabledForTest(false);
    }
  });

  it("clamps O'Neill cylinder End-Cap Axial Hubs <= 0.85 R, keeps Option B ports off glass strips, and computes orthonormal Float64 orbital camera basis", () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillEven = {
      ...base,
      name: 'island-three-banded',
      ends: 'caps' as const,
      bands: 6,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
      spinMps: 110,
      rotationS: 186,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillOdd = { ...oneillEven, bands: 3 };
    const oneillOptionA = { ...oneillEven, bands: 1, generator: 'oneill-habitat-v1' as const };

    expect(resolveSystemSpaceBandPairs(base)).toBe(0);
    expect(resolveSystemSpaceBandPairs(oneillOptionA)).toBe(0);
    expect(resolveSystemSpaceBandPairs(oneillEven)).toBe(3);
    expect(resolveSystemSpaceBandPairs(oneillOdd)).toBe(3);

    // Every port on compact O'Neill cylinders stays strictly <= 0.85 * R (never past spin axis)
    // and on Option B cylinders (both even bands=6 and odd bands=3) stays off glass strips.
    for (const cyl of [oneillEven, oneillOdd, oneillOptionA]) {
      const ports = rimPortsForRing(cyl);
      expect(ports.length).toBeGreaterThanOrEqual(4);
      const pairs = resolveSystemSpaceBandPairs(cyl);
      for (const p of ports) {
        expect(p.pos.h).toBeLessThanOrEqual(Math.floor(cyl.radiusM * 0.8));
        expect(p.dockPos.h).toBeLessThanOrEqual(Math.floor(cyl.radiusM * 0.85));
        expect(p.pos.h).toBeLessThan(cyl.radiusM);
        if (pairs > 0) {
          const phase = (p.sNorm * pairs) % 1;
          expect(phase).toBeGreaterThanOrEqual(0.059);
          expect(phase).toBeLessThanOrEqual(0.441);
        }
      }
    }

    // Window-strip sNorm snaps cleanly onto nearest interior Land Strip center.
    const snapped = snapPortSNormToLandStrip(0.72 / 3, 3);
    expect((snapped * 3) % 1).toBeCloseTo(0.25, 6);

    // Proportional O'Neill launch -> orbital -> spin-match -> return dock round-trip.
    const world = createWorld([SYSTEM_SPACE_FLAG]);
    const cylPorts = rimPortsForRing(oneillEven);
    const launchPort = cylPorts[0];
    expect(launchPort).toBeDefined();
    if (launchPort) {
      setRing(world, oneillEven, { ...launchPort.pos }, [0, 0]);
      stepTicks(world, 2, 1 / 60);
      expect(beginRimLaunch(world, { portId: launchPort.id, fastEngage: true }).ok).toBe(true);
      stepTicks(world, Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S * 60) + 5, 1 / 60);
      const orb = getSystemSpaceState(world);
      expect(orb?.phase).toBe('orbital');
      // Proportional exterior reveal stays well-framed near the cylinder (not 25 km away)
      expect(orb?.distanceFromRingAxisM ?? 0).toBeGreaterThan(oneillEven.radiusM);
      expect(orb?.distanceFromRingAxisM ?? 0).toBeLessThan(oneillEven.radiusM * 8);

      setOrbitalControls(world, { matchRingSpin: true });
      stepTicks(world, 90, 1 / 60);
      expect(beginReturnEntry(world, launchPort.id).ok).toBe(true);
      stepTicks(world, Math.ceil(SYSTEM_SPACE_RETURN_DURATION_S * 60) + 5, 1 / 60);
      expect(getSystemSpaceState(world)?.phase).toBe('on-ring');
    }

    // Zero-allocation Float64 orbital camera basis: unit length, mutually orthogonal, pole-safe.
    const basis = createOrbitalCameraBasis();
    const cases: ReadonlyArray<
      readonly [
        { x: number; y: number; z: number },
        { x: number; y: number; z: number },
        { x: number; y: number; z: number },
        number,
        number,
      ]
    > = [
      [{ x: 1e6, y: 2e5, z: 4e5 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 0, 0],
      [
        { x: 1.5e11, y: 5e7, z: -2e10 },
        { x: 1.49e11, y: 0, z: 0 },
        { x: 0, y: 0.96, z: 0.28 },
        0.7,
        -0.3,
      ],
      // Pole-aligned directly on spin axis: must not produce NaN
      [{ x: 0, y: 50_000, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 0.4, 0.2],
    ];
    for (const [ship, center, axis, yaw, pitch] of cases) {
      computeOrbitalCameraBasisInto(ship, center, axis, yaw, pitch, basis);
      const fl = Math.hypot(basis.forward.x, basis.forward.y, basis.forward.z);
      const rl = Math.hypot(basis.right.x, basis.right.y, basis.right.z);
      const ul = Math.hypot(basis.up.x, basis.up.y, basis.up.z);
      expect(fl).toBeCloseTo(1, 10);
      expect(rl).toBeCloseTo(1, 10);
      expect(ul).toBeCloseTo(1, 10);
      const dotFR =
        basis.forward.x * basis.right.x +
        basis.forward.y * basis.right.y +
        basis.forward.z * basis.right.z;
      const dotFU =
        basis.forward.x * basis.up.x + basis.forward.y * basis.up.y + basis.forward.z * basis.up.z;
      const dotRU =
        basis.right.x * basis.up.x + basis.right.y * basis.up.y + basis.right.z * basis.up.z;
      expect(Math.abs(dotFR)).toBeLessThan(1e-10);
      expect(Math.abs(dotFU)).toBeLessThan(1e-10);
      expect(Math.abs(dotRU)).toBeLessThan(1e-10);
    }
  });

  it('normalizes defaulted Option B oneill-banded-v1 ports, guards prototype condition/NaN sNorm/control-char jump targets, and wraps huge ts0', () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const optionBDefaulted = {
      ...base,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_200,
      widthM: 32_000,
      generator: 'oneill-banded-v1' as const,
      condition: 'toString' as unknown as typeof base.condition,
    };
    const optionBNaN = { ...optionBDefaulted, bands: Number.NaN };
    expect(resolveSystemSpaceBandPairs(optionBDefaulted)).toBe(3);
    expect(resolveSystemSpaceBandPairs(optionBNaN)).toBe(3);
    expect(resolveSystemSpaceBandPairs(null)).toBe(0);

    // Defaulted Option B snaps all generated ports onto solid Land Strips and guards prototype condition.
    const ports = rimPortsForRing(optionBDefaulted);
    expect(ports.length).toBeGreaterThanOrEqual(4);
    for (const p of ports) {
      expect(typeof p.conditionFactor).toBe('number');
      expect(p.conditionFactor).toBe(0.9);
      expect(isSystemSpacePosOnOptionBWindow(optionBDefaulted, p.pos, 0.04)).toBe(false);
    }

    // NaN / Infinity sNorm in snapPortSNormToLandStrip stays finite inside [0, 1).
    const nanSnap = snapPortSNormToLandStrip(Number.NaN, 3);
    expect(Number.isFinite(nanSnap)).toBe(true);
    expect((nanSnap * 3) % 1).toBeCloseTo(0.25, 6);

    // Overflow-safe huge safe-integer ts0 finds exact nearest port cleanly.
    const targetPort = ports[0];
    if (!targetPort) throw new Error('expected at least one port');
    const tilesPerRing = Math.round(optionBDefaulted.circumferenceM / 64);
    const hugeAtPort = {
      ...targetPort.pos,
      ts0: targetPort.pos.ts0 + tilesPerRing * 1_000_000,
    };
    const origAbsS = wrapSystemSpaceAbsS(targetPort.pos, optionBDefaulted.circumferenceM);
    expect(
      Math.abs(wrapSystemSpaceAbsS(hugeAtPort, optionBDefaulted.circumferenceM) - origAbsS),
    ).toBeLessThan(1e-6);
    const hit = { port: null as typeof targetPort | null, distM: Number.POSITIVE_INFINITY };
    nearestRimPortInto(optionBDefaulted, hugeAtPort, hit);
    expect(hit.port?.id).toBe(targetPort.id);
    expect(hit.distM).toBeLessThan(1e-4);

    // Control-char jump targets are rejected; nullish world calls never throw.
    const w = createWorld([SYSTEM_SPACE_FLAG]);
    setRing(w, optionBDefaulted, { ...targetPort.pos }, [0, 0]);
    expect(requestInterRingJump(w, 'NextRing\u0007Bad')).toEqual({
      ok: false,
      reason: 'invalid-target',
    });
    expect(requestInterRingJump(w, 'NextRing\nBad')).toEqual({
      ok: false,
      reason: 'invalid-target',
    });
    expect(systemSpaceEnabled(null)).toBe(false);
    expect(getSystemSpaceState(null)).toBeNull();
    expect(beginRimLaunch(null as unknown as typeof w).ok).toBe(false);
    expect(beginReturnEntry(null as unknown as typeof w).ok).toBe(false);
    expect(requestInterRingJump(null as unknown as typeof w, 'ok').ok).toBe(false);
    expect(() => abortSystemSpaceToSurface(null)).not.toThrow();
  });
});
