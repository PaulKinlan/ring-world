import {
  CIRC_QUANTUM_M,
  deltaPosS,
  floorMod,
  INPUT_BUTTONS,
  type InputState,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { createWater, groundFor, heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { startPath } from '../core/path.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import {
  createFlatGround,
  createHeightFieldGround,
  EYE_HEIGHT_M,
  RUN_SPEED_MPS,
  WALK_SPEED_MPS,
} from './capsule.ts';
import {
  defaultGroundForRing,
  getPlayerState,
  placePlayer,
  system as playerSystem,
  setPlayerGround,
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

  it('controller tick stays far inside its 0.3 ms budget', { retry: 0 }, () => {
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

    const n = 10_000;
    const t0 = performance.now();
    for (let t = 0; t < n; t++) {
      acc.moveY = 1;
      acc.moveX = (t & 1) === 0 ? 0.2 : -0.2;
      acc.buttons = (t % 90 === 0 ? INPUT_BUTTONS.jump : 0) | INPUT_BUTTONS.run;
      stepWorld(w, systems, acc, consumed);
    }
    const perTickMs = (performance.now() - t0) / n;
    console.log(`player controller tick (hilly ground): ${(perTickMs * 1000).toFixed(2)} us`);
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

  it('walks smoothly over the amber-reach river convex bank lip without stalling (#399)', () => {
    const { spec } = ringSpecFromName('amber-reach', presets.small);
    const ctx = ringContext(spec);
    const water = createWater(ctx);
    const C = spec.circumferenceM;

    const toRing = (absS: number): [number, number] => {
      const s = floorMod(absS, C);
      const ts0 = Math.floor(s / TILE_BASE_M);
      return [ts0, s - ts0 * TILE_BASE_M];
    };

    // River from #399: amber-reach (small) at s = 10,476,000 m, u = 7,875 m.
    const riverS = 10_476_000;
    const riverU = 7875;
    const [rTs0, rS] = toRing(riverS);
    const wb = water.waterAt(rTs0, rS, riverU);
    const flow = Math.hypot(wb.flowS, wb.flowU);
    expect(wb.kind).toBe('river');
    expect(flow).toBeGreaterThan(0.3);

    const nS = -wb.flowU / flow;
    const nU = wb.flowS / flow;
    let d = 0;
    for (; d < 100; d += 0.5) {
      const [t, s] = toRing(riverS + nS * d);
      if (water.waterAt(t, s, riverU + nU * d).kind === 'none') break;
    }

    // Start 3 m up the dry bank, facing straight toward the river.
    const startAbsS = riverS + nS * (d + 3);
    const startU = riverU + nU * (d + 3);
    const [ts0, s] = toRing(startAbsS);
    const startGroundH = heightAt(ctx, ts0, s, startU);

    const w = createWorld();
    setRing(w, spec, { ts0, s, u: startU, h: startGroundH + EYE_HEIGHT_M }, [
      Math.atan2(-nU, -nS),
      0,
    ]);
    setPlayerGround(w, groundFor(ctx));
    const systems = [playerSystem];
    const consumed = { x: 0, y: 0 };

    const origin = { ts0, s, u: startU, h: 0 };
    let distAt2s = 0;
    let distAt4s = 0;
    let maxFootRiseM = 0;
    for (let tick = 1; tick <= 240; tick++) {
      stepWorld(w, systems, input({ moveY: 1 }), consumed);
      const p = w.view.pos;
      const ds = deltaPosS(origin, p, C);
      const du = p.u - origin.u;
      const dist = Math.hypot(ds, du);
      const footRise = p.h - EYE_HEIGHT_M - startGroundH;
      if (tick <= 180 && footRise > maxFootRiseM) maxFootRiseM = footRise;
      if (tick === 120) distAt2s = dist;
      if (tick === 240) distAt4s = dist;
    }

    // Before #399 fix: 2.0 s..4.0 s covered only ~0.24 m (stalled on the convex lip with h rising ~2 cm).
    // After fix: walks across the convex lip at ~1.4 m/s (~2.2–2.8 m in 2 s..4 s).
    expect(distAt2s).toBeGreaterThan(2.3);
    expect(distAt4s - distAt2s).toBeGreaterThan(2.0);
    expect(maxFootRiseM).toBeLessThan(0.02);
  });
});
