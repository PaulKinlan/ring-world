import {
  CIRC_QUANTUM_M,
  deltaPosS,
  INPUT_BUTTONS,
  type InputState,
  normalisePos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { groundFor, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { startPath } from '../core/path.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { dismountCraft, mountCraft, setCraftGround } from '../craft/state.ts';
import { CRAFT_FLAG } from '../craft/types.ts';
import { wadeSpeedFactor } from '../water/controller.ts';
import { getWaterState, setWorldWater } from '../water/state.ts';
import {
  createFlatGround,
  createHeightFieldGround,
  EYE_HEIGHT_M,
  isFiniteRingPos,
  localToRingPos,
  RUN_SPEED_MPS,
  ringPosToLocal,
  WALK_SPEED_MPS,
  wrapPlayerAbsS,
  wrapPlayerDeltaS,
} from './capsule.ts';
import { resolvePlacement } from './place.ts';
import {
  defaultGroundForRing,
  getPlayerGround,
  getPlayerState,
  getTraversalFeelState,
  isFullRingSpec,
  placePlayer,
  system as playerSystem,
  setPlayerGround,
  setTraversalFeelWalkPace,
} from './system.ts';

function ringWithGravity(gravityG: number, circumferenceM = 16 * CIRC_QUANTUM_M): RingSpec {
  return { ...testRing(circumferenceM), gravityG };
}

describe('player system', () => {
  it('is auto-discovered by discoverSystems after clock and fly', () => {
    const names = discoverSystems().map((s) => s.name);
    expect(names[0]).toBe('clock');
    expect(names).toContain('fly');
    expect(names).toContain('player');
    expect(names.indexOf('fly')).toBeLessThan(names.indexOf('player'));
  });

  it('walks, runs, strafes and respects yaw in walk mode', () => {
    const ring = ringWithGravity(1);
    const C = ring.circumferenceM;
    const w = createWorld();
    setRing(w, ring, { ts0: 10, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, createFlatGround(C, 0));
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    // Walk forward (+s at yaw 0) for 1 second.
    for (let t = 0; t < 60; t++) stepWorld(w, systems, input({ moveY: 1 }), consumed);
    expect(deltaPosS({ ts0: 10, s: 0, u: 0, h: 0 }, w.view.pos, C)).toBeCloseTo(WALK_SPEED_MPS, 4);
    expect(w.view.pos.h).toBeCloseTo(EYE_HEIGHT_M, 3);

    // Run diagonally: speed capped at RUN_SPEED_MPS (not sqrt(2) * RUN_SPEED_MPS).
    const beforeRun = { ...w.view.pos };
    for (let t = 0; t < 60; t++) {
      stepWorld(w, systems, input({ moveX: 1, moveY: 1, buttons: INPUT_BUTTONS.run }), consumed);
    }
    const ds = deltaPosS(beforeRun, w.view.pos, C);
    const du = w.view.pos.u - beforeRun.u;
    expect(Math.hypot(ds, du)).toBeCloseTo(RUN_SPEED_MPS, 3);
    expect(ds).toBeCloseTo(du, 3);

    // Turn 90 degrees (+u) and walk forward -> moves along +u.
    w.view.yaw = Math.PI / 2;
    const beforeTurn = { ...w.view.pos };
    for (let t = 0; t < 60; t++) stepWorld(w, systems, input({ moveY: 1 }), consumed);
    expect(Math.abs(deltaPosS(beforeTurn, w.view.pos, C))).toBeLessThan(1e-4);
    expect(w.view.pos.u - beforeTurn.u).toBeCloseTo(WALK_SPEED_MPS, 4);
  });

  it('cooperates with fly system on flyToggle without double-toggling or camera pop', () => {
    const ring = ringWithGravity(1);
    const C = ring.circumferenceM;
    const w = createWorld(); // starts in walk mode
    setRing(w, ring, { ts0: 5, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, createFlatGround(C, 0));
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    // Prime input and walk a few ticks.
    stepWorld(w, systems, input(), consumed);
    for (let t = 0; t < 10; t++) stepWorld(w, systems, input({ moveY: 1 }), consumed);
    expect(w.view.mode).toBe('walk');
    const hWalking = w.view.pos.h;
    expect(hWalking).toBeCloseTo(EYE_HEIGHT_M, 3);

    // Press flyToggle -> switches cleanly to fly mode (no double toggle!) and flies up.
    stepWorld(w, systems, input({ buttons: INPUT_BUTTONS.flyToggle }), consumed);
    expect(w.view.mode).toBe('fly');
    expect(w.view.pos.h).toBeCloseTo(hWalking, 3);

    // Fly up 20 m.
    for (let t = 0; t < 120; t++) {
      stepWorld(w, systems, input({ buttons: INPUT_BUTTONS.jump }), consumed);
    }
    expect(w.view.pos.h).toBeGreaterThan(15);

    // Release and press flyToggle again -> returns to walk mode and falls back to ground!
    stepWorld(w, systems, input(), consumed);
    stepWorld(w, systems, input({ buttons: INPUT_BUTTONS.flyToggle }), consumed);
    expect(w.view.mode).toBe('walk');
    const hAtSwitch = w.view.pos.h;
    expect(hAtSwitch).toBeGreaterThan(15);

    // Let gravity pull the player back down to eye height on flat ground.
    for (let t = 0; t < 240; t++) stepWorld(w, systems, input(), consumed);
    expect(w.view.pos.h).toBeCloseTo(EYE_HEIGHT_M, 3);
    expect(getPlayerState(w)?.grounded).toBe(true);
  });

  it('recovers smoothly if switching from fly mode while underground', () => {
    const ring = ringWithGravity(1);
    const w = createWorld(['fly']);
    setRing(w, ring, { ts0: 0, s: 10, u: 0, h: -20 }, [0, 0]);
    setPlayerGround(w, createFlatGround(ring.circumferenceM, 5));
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    stepWorld(w, systems, input(), consumed);
    setMode(w, 'walk');
    stepWorld(w, systems, input(), consumed);
    expect(w.view.pos.h).toBeGreaterThanOrEqual(5 + EYE_HEIGHT_M - 1e-3);
  });

  it('placePlayer applies safePlacement and sets fly vs walk mode accordingly', () => {
    const ring = ringWithGravity(1);
    const C = ring.circumferenceM;
    const ground = createFlatGround(C, 10);
    const w = createWorld();
    setRing(w, ring, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    setPlayerGround(w, ground);

    // alt= clear above ground -> fly mode at requested alt.
    const inAir = placePlayer(w, ground, { ts0: 3, s: 5, u: 2, h: 0 }, [0.5, 0], { altM: 80 });
    expect(inAir.mode).toBe('fly');
    expect(w.view.mode).toBe('fly');
    expect(w.view.pos.h).toBe(80);

    // alt= below ground -> walk mode on ground, camera at eye height above ground.
    const onGround = placePlayer(w, ground, { ts0: 3, s: 5, u: 2, h: 0 }, [0.5, 0], { altM: 2 });
    expect(onGround.mode).toBe('walk');
    expect(w.view.mode).toBe('walk');
    expect(w.view.pos.h).toBeCloseTo(10 + EYE_HEIGHT_M, 4);
    expect(getPlayerState(w)?.grounded).toBe(true);
  });

  it('leaves the player airborne when the whole search area has been dug out', () => {
    const w = createWorld();
    const target = { ts0: 3, s: 5, u: 2, h: 0 };
    setRing(w, ringWithGravity(1), target, [0, 0]);
    const placed = placePlayer(
      w,
      { heightAt: () => 15, sweepCapsule: (_from, to) => ({ pos: to }) },
      target,
      [0, 0],
    );
    expect(placed.mode).toBe('fly');
    expect(placed.exact).toBe(false);
    expect(w.view.pos.h).toBeGreaterThan(15);
    expect(getPlayerState(w)?.grounded).toBe(false);
  });

  it('pauses walking during followPath and syncs cleanly after teleport', () => {
    const ring = ringWithGravity(1);
    const C = ring.circumferenceM;
    const w = createWorld();
    setRing(w, ring, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, createFlatGround(C, 0));
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    startPath(w, [
      { atS: 0, pos: { ts0: 0, s: 10, u: 0, h: 50 }, look: [0, 0] },
      { atS: 0.1, pos: { ts0: 0, s: 20, u: 0, h: 50 }, look: [0, 0] },
    ]);
    stepWorld(w, systems, input({ moveY: 1 }), consumed);
    expect(w.view.pos.h).toBeCloseTo(50, 6);

    teleport(w, { ts0: 4, s: 12, u: 8, h: EYE_HEIGHT_M }, [0, 0]);
    stepWorld(w, systems, input(), consumed);
    expect(w.view.pos.ts0).toBe(4);
    expect(w.view.pos.s).toBeCloseTo(12, 4);
    expect(w.view.pos.u).toBeCloseTo(8, 4);
    expect(w.view.pos.h).toBeCloseTo(EYE_HEIGHT_M, 3);
  });

  it('jumps with 1/g apex through the full sim stepWorld loop', () => {
    function apexForG(gravityG: number): number {
      const ring = ringWithGravity(gravityG);
      const w = createWorld();
      setRing(w, ring, { ts0: 0, s: 5, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
      setPlayerGround(w, createFlatGround(ring.circumferenceM, 0));
      const systems = discoverSystems();
      const consumed = { x: 0, y: 0 };
      stepWorld(w, systems, input(), consumed); // settle & prime
      const baseH = w.view.pos.h;
      let maxRise = 0;
      for (let t = 0; t < 200; t++) {
        stepWorld(w, systems, input({ buttons: t === 0 ? INPUT_BUTTONS.jump : 0 }), consumed);
        const rise = w.view.pos.h - baseH;
        if (rise > maxRise) maxRise = rise;
      }
      return maxRise;
    }

    expect(apexForG(1.0)).toBeCloseTo(1.0, 2);
    expect(apexForG(0.5)).toBeCloseTo(2.0, 2);
  });

  it('is deterministic across identical scripted walk/run/jump runs', () => {
    function runWalk(ticks: number) {
      const ring = ringWithGravity(0.8);
      const C = ring.circumferenceM;
      const ground = createHeightFieldGround(
        (ts0, s, u) => Math.sin((ts0 * TILE_BASE_M + s) * 0.1) * 1.5 + Math.cos(u * 0.1) * 0.5,
        C,
      );
      const w = createWorld();
      setRing(w, ring, { ts0: 0, s: 5, u: 0, h: 10 }, [0, 0]);
      setPlayerGround(w, ground);
      const systems = discoverSystems();
      const acc: InputState = input();
      const consumed = { x: 0, y: 0 };
      for (let t = 0; t < ticks; t++) {
        const phase = Math.floor(t / 45) % 5;
        acc.moveY = phase < 3 ? 1 : phase === 3 ? -1 : 0;
        acc.moveX = phase === 1 ? 0.5 : phase === 4 ? -0.5 : 0;
        acc.buttons =
          (t % 73 === 0 ? INPUT_BUTTONS.jump : 0) | (phase === 2 ? INPUT_BUTTONS.run : 0);
        acc.lookAccumX += ((t * 17) % 7) - 3;
        stepWorld(w, systems, { ...acc }, consumed);
      }
      return w;
    }

    const a = runWalk(1000);
    const b = runWalk(1000);
    expect(a.view.pos).toEqual(b.view.pos);
    expect(a.view.yaw).toBe(b.view.yaw);
  });

  it('controller tick stays far inside its 0.3 ms budget', { retry: 0 }, async () => {
    const ring = ringWithGravity(1);
    const C = ring.circumferenceM;
    const hillyGround = createHeightFieldGround(
      (ts0, s, u) => Math.sin((ts0 * TILE_BASE_M + s) * 0.05) * 4 + Math.cos(u * 0.05) * 2,
      C,
    );
    const w = createWorld();
    setRing(w, ring, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(w, hillyGround);
    const systems = [playerSystem];
    const consumed = { x: 0, y: 0 };
    const acc = input();

    // Warm up JIT.
    for (let t = 0; t < 2000; t++) {
      acc.moveY = 1;
      acc.moveX = (t & 1) === 0 ? 0.2 : -0.2;
      acc.buttons = (t % 90 === 0 ? INPUT_BUTTONS.jump : 0) | INPUT_BUTTONS.run;
      stepWorld(w, systems, acc, consumed);
    }

    const n = 2_000;
    let tick = 2000;
    const m = await measureBudget(
      () => {
        for (let t = 0; t < n; t++) {
          acc.moveY = 1;
          acc.moveX = (tick & 1) === 0 ? 0.2 : -0.2;
          acc.buttons = (tick % 90 === 0 ? INPUT_BUTTONS.jump : 0) | INPUT_BUTTONS.run;
          tick++;
          stepWorld(w, systems, acc, consumed);
        }
      },
      { rounds: 3, warmups: 0, pauseMs: 5 },
    );
    const perTickMs = m.normalisedMs / n;
    console.log(
      `player controller tick (hilly ground): ${(perTickMs * 1000).toFixed(2)} us after runner factor ${m.runnerFactor.toFixed(2)}`,
    );
    // Budget 0.3 ms (task player-controller); fails only at 10x = 3 ms (AGENTS.md rule 9).
    expect(perTickMs).toBeLessThan(3);
  });

  it('walks on generated worldgen terrain and refreshes default ground across ring switches', () => {
    const specA = ringSpecFromName('tessaly-dawn').spec;
    const specB = ringSpecFromName('amber-hollow').spec;
    const groundA = groundFor(ringContext(specA));
    const groundB = groundFor(ringContext(specB));

    const w = createWorld();
    const systems = [playerSystem];
    const consumed = { x: 0, y: 0 };

    // Ring A: place via defaultGroundForRing (does not pin customGround) and walk 30 ticks.
    setRing(w, specA, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    const placedA = placePlayer(
      w,
      defaultGroundForRing(specA),
      { ts0: 0, s: 0, u: 0, h: 0 },
      [0, 0],
      { maxSearchRadiusM: Math.max(512, specA.widthM * 0.48) },
    );
    expect(placedA.mode).toBe('walk');
    const startA = { ...w.view.pos };

    for (let t = 0; t < 30; t++) {
      stepWorld(w, systems, input({ moveY: 1 }), consumed);
    }
    const movedA = deltaPosS(startA, w.view.pos, specA.circumferenceM);
    expect(movedA).toBeGreaterThan(0.3);
    const groundHA = groundA.heightAt(w.view.pos.ts0, w.view.pos.s, w.view.pos.u);
    expect(groundHA).toBeGreaterThan(0);
    expect(getPlayerState(w)?.grounded).toBe(true);
    expect(Math.abs(w.view.pos.h - (groundHA + EYE_HEIGHT_M))).toBeLessThan(0.15);

    // Switch to Ring B via setRing + placePlayer(defaultGroundForRing(specB)) and walk 30 ticks.
    setRing(w, specB, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    const placedB = placePlayer(
      w,
      defaultGroundForRing(specB),
      { ts0: 0, s: 0, u: 0, h: 0 },
      [0, 0],
      { maxSearchRadiusM: Math.max(512, specB.widthM * 0.48) },
    );
    expect(placedB.mode).toBe('walk');
    const startB = { ...w.view.pos };

    for (let t = 0; t < 30; t++) {
      stepWorld(w, systems, input({ moveY: 1 }), consumed);
    }
    const movedB = deltaPosS(startB, w.view.pos, specB.circumferenceM);
    expect(movedB).toBeGreaterThan(0.3);
    const groundHB = groundB.heightAt(w.view.pos.ts0, w.view.pos.s, w.view.pos.u);
    expect(groundHB).toBeGreaterThan(0);
    expect(getPlayerState(w)?.grounded).toBe(true);
    expect(Math.abs(w.view.pos.h - (groundHB + EYE_HEIGHT_M))).toBeLessThan(0.15);

    // Switch back to Ring A via setRing alone (without calling placePlayer) at Ring A's walkable
    // spot + 0.05 m above terrain to verify activeGround(world) switches automatically.
    const dropPosA = {
      ...placedA.pos,
      h: groundA.heightAt(placedA.pos.ts0, placedA.pos.s, placedA.pos.u) + EYE_HEIGHT_M + 0.05,
    };
    setRing(w, specA, dropPosA, [0, 0]);
    for (let t = 0; t < 20; t++) {
      stepWorld(w, systems, input(), consumed);
    }
    const settledHA = groundA.heightAt(w.view.pos.ts0, w.view.pos.s, w.view.pos.u);
    expect(getPlayerState(w)?.grounded).toBe(true);
    expect(Math.abs(w.view.pos.h - (settledHA + EYE_HEIGHT_M))).toBeLessThan(0.1);
  });

  it('walks smoothly across amber-reach convex bank lip without rising or stalling (issue #399)', () => {
    const spec = ringSpecFromName('amber-reach', presets.small).spec;
    const ground = groundFor(ringContext(spec));
    const C = spec.circumferenceM;
    const startP = normalisePos({ ts0: 0, s: 10476000 + 33.5, u: 7875, h: 0 }, C);
    const startGroundH = ground.heightAt(startP.ts0, startP.s, startP.u);

    const w = createWorld();
    setRing(w, spec, { ...startP, h: startGroundH + EYE_HEIGHT_M }, [Math.PI, 0]);
    const systems = [playerSystem];
    const consumed = { x: 0, y: 0 };

    let prev = { ...w.view.pos };
    let minPerSec = Infinity;
    let maxRiseOverStartM = 0;
    const startEyeH = w.view.pos.h;

    for (let sec = 0; sec < 7; sec++) {
      for (let t = 0; t < 60; t++) {
        stepWorld(w, systems, input({ moveY: 1 }), consumed);
        maxRiseOverStartM = Math.max(maxRiseOverStartM, w.view.pos.h - startEyeH);
      }
      const cur = w.view.pos;
      minPerSec = Math.min(minPerSec, Math.hypot(deltaPosS(prev, cur, C), cur.u - prev.u));
      prev = { ...cur };
    }

    expect(maxRiseOverStartM).toBeLessThan(0.01);
    expect(minPerSec).toBeGreaterThan(0.95);
  });

  it('ignores non-finite movement inputs without poisoning capsule or view.pos (#581)', () => {
    const spec = ringSpecFromName('player-nan', presets.small).spec;
    const ground = createFlatGround(spec.circumferenceM, 0);
    const w = createWorld();
    setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, ground);
    const systems = [playerSystem];
    const consumed = { x: 0, y: 0 };

    stepWorld(w, systems, input({ moveX: Number.NaN, moveY: Number.POSITIVE_INFINITY }), consumed);
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(Number.isFinite(w.view.pos.u)).toBe(true);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);

    const before = { ...w.view.pos };
    for (let t = 0; t < 30; t++) {
      stepWorld(w, systems, input({ moveY: 1 }), consumed);
    }
    expect(deltaPosS(before, w.view.pos, spec.circumferenceM)).toBeGreaterThan(0.5);
  });

  it('pauses capsule sweep while craft owns view under ?flags=craft and resumes on dismount (#798)', () => {
    const spec = ringSpecFromName('player-craft-pause', presets.small).spec;
    const baseGround = createFlatGround(spec.circumferenceM, 0);
    const sweepSpy = vi.fn(baseGround.sweepCapsule);
    const spyGround = {
      heightAt: baseGround.heightAt,
      sweepCapsule: sweepSpy,
    };

    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, spyGround);
    setCraftGround(w, baseGround);

    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    mountCraft(w, 'flycycle');
    sweepSpy.mockClear();
    for (let t = 0; t < 15; t++) {
      stepWorld(w, systems, input({ moveY: 1 }), consumed);
    }
    expect(sweepSpy).not.toHaveBeenCalled();

    dismountCraft(w);
    stepWorld(w, systems, input({ moveY: 1 }), consumed);
    expect(sweepSpy).toHaveBeenCalled();
  });

  it('guards non-positive/non-finite ring circumference, dtS, and corrupted view.pos (#900)', () => {
    const spec = testRing(0);
    const w = createWorld();
    w.ring = spec;
    w.view.pos.s = 10;
    w.view.pos.h = EYE_HEIGHT_M;
    w.view.prev.s = 10;
    w.view.prev.h = EYE_HEIGHT_M;
    const consumed = { x: 0, y: 0 };
    stepWorld(w, [playerSystem], input({ moveY: 1 }), consumed);
    expect(Number.isFinite(w.view.pos.ts0)).toBe(true);
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);

    const goodSpec = ringSpecFromName('player-bad-teleport', presets.small).spec;
    setRing(w, goodSpec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, createFlatGround(goodSpec.circumferenceM, 0));
    playerSystem.tick(w, 1 / 60);

    // Corrupted non-finite view.pos on direct mutation/external set must recover instead of poisoning capsule.
    w.view.pos.h = Number.NaN;
    w.view.prev.h = Number.NaN;
    playerSystem.tick(w, 1 / 60);
    expect(Number.isFinite(w.view.pos.ts0)).toBe(true);
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(Number.isFinite(w.view.pos.u)).toBe(true);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);
    w.view.pos.s = Number.NaN;
    w.view.prev.s = Number.NaN;
    playerSystem.tick(w, 1 / 60);
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    const st = getPlayerState(w);
    expect(st && Number.isFinite(st.localS) && Number.isFinite(st.localH)).toBe(true);

    // Bad dtS must no-op safely.
    const snapBefore = { ...w.view.pos };
    playerSystem.tick(w, Number.NaN);
    expect(w.view.pos).toEqual(snapBefore);
  });

  it('guards degenerate RingSpec, resets runtime on ring-detach, and prevents move/capsule float64 overflow (#1790)', () => {
    const spec = ringSpecFromName('player-guard-1790', presets.small).spec;
    const badCirc = { ...spec, circumferenceM: 0 };
    const badWidth = { ...spec, widthM: 0 };

    // 1. Degenerate full RingSpecs never throw in defaultGroundForRing / isFullRingSpec.
    expect(isFullRingSpec(badCirc)).toBe(false);
    expect(isFullRingSpec(badWidth)).toBe(false);
    expect(() => defaultGroundForRing(badCirc)).not.toThrow();
    expect(() => defaultGroundForRing(badWidth)).not.toThrow();
    expect(defaultGroundForRing(badCirc).heightAt(0, 10, 0)).toBe(0);

    // 2. Dormant world stays zero-alloc on null ring; active runtime resets velocity & ring tracking on ring->null->ring.
    const dormant = createWorld();
    playerSystem.tick(dormant, 1 / 60);
    expect(getPlayerState(dormant)).toBeNull();

    const w = createWorld();
    const ground = createFlatGround(spec.circumferenceM, 0);
    setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, ground);
    const consumed = { x: 0, y: 0 };
    stepWorld(w, [playerSystem], input(), consumed); // settle & prime input edge detection
    stepWorld(w, [playerSystem], input({ moveY: 1, buttons: INPUT_BUTTONS.jump }), consumed);
    expect(Math.abs(getPlayerState(w)?.velH ?? 0)).toBeGreaterThan(0);

    w.ring = null;
    playerSystem.tick(w, 1 / 60);
    expect(getPlayerState(w)?.velS).toBe(0);
    expect(getPlayerState(w)?.velU).toBe(0);
    expect(getPlayerState(w)?.velH).toBe(0);
    expect(getPlayerState(w)?.grounded).toBe(false);

    // Re-attaching the same ring after null resets smoothly at the new view position.
    setRing(w, spec, { ts0: 2, s: 15, u: 3, h: EYE_HEIGHT_M }, [0, 0]);
    stepWorld(w, [playerSystem], input(), consumed);
    expect(w.view.pos.ts0).toBe(2);
    expect(w.view.pos.s).toBeCloseTo(15, 4);
    expect(w.view.pos.u).toBeCloseTo(3, 4);

    // 3. Extreme moveX/moveY (1e308) preserves finite movement direction without Infinity*0 = NaN.
    const beforeS = w.view.pos.s;
    stepWorld(w, [playerSystem], input({ moveY: 1e308, moveX: -1e308 }), consumed);
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(Number.isFinite(w.view.pos.u)).toBe(true);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);
    expect(w.view.pos.s).toBeGreaterThan(beforeS);

    // 4. localToRingPos & ringPosToLocal remain finite on float64 sum/difference overflow.
    const outPos = localToRingPos(
      { ts0: 0, s: 1e308, u: 1e308, h: 1e308 },
      1e308,
      1e308,
      1e308,
      spec.circumferenceM,
    );
    expect(Number.isFinite(outPos.ts0)).toBe(true);
    expect(Number.isFinite(outPos.s)).toBe(true);
    expect(Number.isFinite(outPos.u)).toBe(true);
    expect(Number.isFinite(outPos.h)).toBe(true);

    const outLocal: [number, number, number] = [0, 0, 0];
    ringPosToLocal(
      { ts0: -1e308, s: 0, u: -1e308, h: -1e308 },
      { ts0: 1e308, s: 0, u: 1e308, h: 1e308 },
      0,
      outLocal,
    );
    expect(Number.isFinite(outLocal[0])).toBe(true);
    expect(Number.isFinite(outLocal[1])).toBe(true);
    expect(Number.isFinite(outLocal[2])).toBe(true);
  });

  it('wraps extreme ts0=1e308 deltas finitely and guards nullish/array worlds, positions, and options', () => {
    const { spec } = ringSpecFromName('player-overflow-guards', presets.small);
    const C = spec.circumferenceM;

    const a = { ts0: 1e308, s: 10, u: 0, h: 2 };
    const b = { ts0: 1e308, s: 34, u: 3, h: 5 };
    expect(Number.isFinite(wrapPlayerAbsS(a, C))).toBe(true);
    expect(wrapPlayerDeltaS(a, b, C)).toBeCloseTo(24, 6);

    const local: [number, number, number] = [0, 0, 0];
    ringPosToLocal(a, b, C, local);
    expect(local[0]).toBeCloseTo(24, 6);
    expect(local[1]).toBe(3);
    expect(local[2]).toBe(3);

    const flat = createFlatGround(C, 5);
    const hit = flat.sweepCapsule(
      { ts0: 1e308, s: 10, u: 0, h: 7 },
      { ts0: 1e308, s: 15, u: 0, h: 4 },
      0.35,
      1.8,
    );
    expect(hit.hitNormal).toEqual([0, 0, 1]);
    expect(Number.isFinite(hit.pos.ts0)).toBe(true);
    expect(Number.isFinite(hit.pos.s)).toBe(true);

    const placed = resolvePlacement(flat, a, { circumferenceM: C, widthM: spec.widthM });
    expect(placed.mode).toBe('walk');
    expect(Number.isFinite(placed.pos.ts0)).toBe(true);
    expect(Number.isFinite(placed.pos.s)).toBe(true);

    // Array & nullish guards never throw.
    expect(isFiniteRingPos([] as never)).toBe(false);
    expect(Number.isNaN(wrapPlayerAbsS([] as never, C))).toBe(true);
    expect(Number.isNaN(wrapPlayerDeltaS(null, b, C))).toBe(true);
    expect(localToRingPos(null as never, 1, 2, 3, C, null as never)).toEqual({
      ts0: 0,
      s: 1,
      u: 2,
      h: 3,
    });
    expect(ringPosToLocal(a, b, C, null as never)[0]).toBeCloseTo(24, 6);
    expect(resolvePlacement(flat, [] as never, [] as never).mode).toBe('walk');

    expect(getPlayerState(null as never)).toBeNull();
    expect(getPlayerGround(null as never, spec)).toBeDefined();
    expect(getTraversalFeelState(null as never).enabled).toBe(false);
    expect(() => setPlayerGround(null as never, flat)).not.toThrow();
    expect(() => setTraversalFeelWalkPace(null as never, 3)).not.toThrow();
    expect(() => playerSystem.tick(null as never, 1 / 60)).not.toThrow();
    expect(() => playerSystem.tick({ ring: spec } as never, 1 / 60)).not.toThrow();
    expect(placePlayer(null as never, flat, a, [0, 0], [] as never).mode).toBe('walk');
  });

  it('walks continuously across curved real-ring terrain and wades at full wadeSpeedFactor without stalling (#4785)', () => {
    const systems = discoverSystems();
    const cases: readonly (readonly [string, Parameters<typeof ringSpecFromName>[1], number])[] = [
      ['amber-reach', presets.orbital, 0],
      ['amber-reach', presets.orbital, Math.PI],
      ['amber-hollow', presets.bishop, 0],
      ['amber-hollow', presets.bishop, (270 * Math.PI) / 180],
      ['nurril-kaszu-kolpir', {}, Math.PI],
    ];

    for (const [name, over, yaw] of cases) {
      const { spec } = ringSpecFromName(name, over);
      const ground = defaultGroundForRing(spec);

      const flagSets: readonly (readonly string[])[] = [
        ['traversal-feel', 'sim-water'],
        ['sim-water'],
      ];
      for (const flags of flagSets) {
        const world = createWorld(flags);
        setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 0 }, [yaw, 0]);
        const placed = placePlayer(world, ground, { ts0: 0, s: 0, u: 0, h: 0 }, [yaw, 0], {
          maxSearchRadiusM: Math.max(512, spec.widthM * 0.48),
        });
        expect(placed.mode).toBe('walk');

        const start = { ...world.view.pos };
        let prev = { ...start };
        let dryStallTicks = 0;
        const minExpectedSpd = flags.includes('traversal-feel') ? 0.8 : 0.4;
        const inp = input({ moveY: 1 });
        for (let t = 1; t <= 180; t++) {
          stepWorld(world, systems, inp, { x: 0, y: 0 }, 1 / 60);
          const cur = world.view.pos;
          const cap = getPlayerState(world);
          const ws = getWaterState(world);
          const spd = Math.hypot(deltaPosS(prev, cur, spec.circumferenceM), cur.u - prev.u) * 60;
          if (
            t > 20 &&
            ws.mode === 'dry' &&
            cap?.grounded &&
            cap.groundNormal[2] >= 0.72 &&
            spd < minExpectedSpd
          ) {
            dryStallTicks++;
          }
          prev = { ...cur };
        }
        const totalDist = Math.hypot(
          deltaPosS(start, world.view.pos, spec.circumferenceM),
          world.view.pos.u - start.u,
        );
        expect(dryStallTicks, `${name} yaw=${yaw} flags=${flags.join(',')}`).toBe(0);
        expect(totalDist, `${name} yaw=${yaw} flags=${flags.join(',')}`).toBeGreaterThan(
          flags.includes('traversal-feel') ? 8.5 : 3.0,
        );
      }
    }

    // Wading with traversal-feel + sim-water must apply wadeSpeedFactor(depth) once rather than
    // compounding it every tick via rt.feel.vel sync.
    const { spec } = ringSpecFromName('wade-feel-check', presets.small);
    const flat = createFlatGround(spec.circumferenceM, 0);
    const world = createWorld(['traversal-feel', 'sim-water']);
    setRing(world, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(world, flat);
    setWorldWater(world, {
      waterAt: () => ({ kind: 'sea', surfaceM: 1.2, depthM: 1.2, flowS: 0, flowU: 0 }),
    });
    const inp = input({ moveY: 1 });
    let prev = { ...world.view.pos };
    let steadySpd = 0;
    for (let t = 1; t <= 90; t++) {
      stepWorld(world, systems, inp, { x: 0, y: 0 }, 1 / 60);
      steadySpd = deltaPosS(prev, world.view.pos, spec.circumferenceM) * 60;
      prev = { ...world.view.pos };
    }
    const expectedWadeSpd = 4.0 * wadeSpeedFactor(1.2);
    expect(getWaterState(world).mode).toBe('wade');
    expect(steadySpd).toBeCloseTo(expectedWadeSpd, 1);
  });

  it('recovers a Walk capsule that ends up underneath default terrain and prevents grounded ceiling pushdown (#5785)', () => {
    const { spec } = ringSpecFromName('under-terrain-guard', presets.small);
    const world = createWorld([]);
    const systems = discoverSystems();
    const startH = defaultGroundForRing(spec).heightAt(0, 16, 0);
    setRing(world, spec, { ts0: 0, s: 16, u: 0, h: startH + EYE_HEIGHT_M }, [0, 0]);
    stepWorld(world, systems, input({}), { x: 0, y: 0 }, 1 / 60);

    // Force capsule 5 m below default heightfield terrain: next Walk tick must lift cleanly onto surface.
    const cap = getPlayerState(world) as {
      localH: number;
      velH: number;
      grounded: boolean;
    } | null;
    expect(cap).not.toBeNull();
    if (!cap) return;
    cap.localH -= 5;
    cap.velH = -12;
    cap.grounded = false;
    stepWorld(world, systems, input({}), { x: 0, y: 0 }, 1 / 60);

    const groundH = defaultGroundForRing(spec).heightAt(
      world.view.pos.ts0,
      world.view.pos.s,
      world.view.pos.u,
    );
    expect(world.view.pos.h - EYE_HEIGHT_M).toBeGreaterThanOrEqual(groundH - 0.05);
    expect(cap.velH).toBeGreaterThanOrEqual(0);
    expect(cap.grounded).toBe(true);

    // Grounded walk into a downward-sloping ceiling/overhang must never push capsule feet
    // downward through a thin floor shell at h = 0.
    const overhangWorld = createWorld([]);
    setRing(overhangWorld, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(overhangWorld, {
      heightAt: () => 0,
      sweepCapsule: (from, to) => {
        if (to.s > 10.01) {
          return {
            pos: { ts0: from.ts0, s: from.s, u: from.u, h: from.h },
            hitNormal: [-0.4, 0, -0.92],
          };
        }
        if (from.h >= -1e-3 && to.h <= 0) {
          return {
            pos: { ts0: to.ts0, s: to.s, u: to.u, h: 0 },
            hitNormal: [0, 0, 1],
          };
        }
        return { pos: to };
      },
    });
    stepWorld(overhangWorld, systems, input({}), { x: 0, y: 0 }, 1 / 60);
    const beforeH = overhangWorld.view.pos.h;
    for (let t = 0; t < 20; t++) {
      stepWorld(overhangWorld, systems, input({ moveY: 1 }), { x: 0, y: 0 }, 1 / 60);
    }
    expect(overhangWorld.view.pos.h).toBeGreaterThanOrEqual(beforeH - 1e-3);
  });
});
