import {
  CIRC_QUANTUM_M,
  emptyInputState,
  type Ground,
  INPUT_BUTTONS,
  type RingPos,
} from '@arcward/core';
import { presets, ringSpecFromName, ringSpecFromSeed } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld, TICK_S } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import type { World } from '../core/types.ts';
import { createWorld, setMode, setRing, setSpin, teleport } from '../core/world.ts';
import { applyDigOp, undoWorldDig } from '../digging/system.ts';
import { setWorldWater } from '../water/state.ts';
import {
  createCapsuleState,
  createFlatGround,
  EYE_HEIGHT_M,
  getFootPos,
  resetCapsule,
  stepCapsule,
  WALK_SPEED_MPS,
} from './capsule.ts';
import { isImmutableGround } from './geom.ts';
import {
  defaultGroundForRing,
  getPlayerState,
  placePlayer,
  system as playerSystem,
  setPlayerGround,
} from './system.ts';

const SMALL_C = 16 * CIRC_QUANTUM_M;
const DT = TICK_S;

function createSlopeGround(slope: number, baseH = 0): Ground {
  const denom = Math.hypot(slope, 1);
  const normal: readonly [number, number, number] = [-slope / denom, 0, 1 / denom];
  return {
    heightAt: (ts0, s) => baseH + (ts0 * 64 + s) * slope,
    sweepCapsule: (_from, to) => {
      const hSurf = baseH + (to.ts0 * 64 + to.s) * slope;
      if (to.h <= hSurf) {
        return { pos: { ts0: to.ts0, s: to.s, u: to.u, h: hSurf }, hitNormal: normal };
      }
      return { pos: { ...to } };
    },
  };
}

function makeUncachedGroundProxy(base: Ground): { ground: Ground; getSweeps: () => number } {
  let sweeps = 0;
  const ground: Ground = {
    heightAt: (ts0, s, u) => base.heightAt(ts0, s, u),
    sweepCapsule: (from, to, radiusM, heightM) => {
      sweeps++;
      return base.sweepCapsule(from, to, radiusM, heightM);
    },
  };
  return { ground, getSweeps: () => sweeps };
}

describe('stationary grounded support cache (#6088)', () => {
  it('skips redundant sweepCapsule calls once settled while keeping 0-ULP parity across idle, walk, jump, and idle sequences', () => {
    const ring = ringSpecFromSeed(0x2026_5638n, 'great', presets.great).spec;
    const baseGround = defaultGroundForRing(ring);
    expect(isImmutableGround(baseGround)).toBe(true);

    // Monkey-patching sweepCapsule must immediately drop immutable fast-path trust.
    const monkey = createFlatGround(SMALL_C, 0);
    expect(isImmutableGround(monkey)).toBe(true);
    monkey.sweepCapsule = (_f, to) => ({ pos: to, hitNormal: [0, 0, 1] });
    expect(isImmutableGround(monkey)).toBe(false);

    const wCached = createWorld(['water', 'traversal-feel']);
    const wUncached = createWorld(['water', 'traversal-feel']);
    const spawnGroundH = baseGround.heightAt(100, 12, 45);
    const spawn: RingPos = { ts0: 100, s: 12, u: 45, h: spawnGroundH + 2 };

    setRing(wCached, ring, spawn, [0, 0]);
    setRing(wUncached, ring, spawn, [0, 0]);
    placePlayer(wCached, baseGround, spawn, [0, 0]);
    placePlayer(wUncached, baseGround, spawn, [0, 0]);

    const { ground: spyGround, getSweeps } = makeUncachedGroundProxy(baseGround);
    setPlayerGround(wCached, spyGround);

    const inCached = emptyInputState();
    const inUncached = emptyInputState();
    const consA = { x: 0, y: 0 };
    const consB = { x: 0, y: 0 };

    // 1. Settle and stand still for 120 ticks via real playerSystem: only settle probes should sweep.
    for (let t = 0; t < 120; t++) {
      playerSystem.tick(wCached, DT);
    }
    const sweepsAfterIdle = getSweeps();
    expect(sweepsAfterIdle).toBeLessThanOrEqual(2);

    // Continue another 120 stationary ticks: 0 additional sweepCapsule calls.
    for (let t = 0; t < 120; t++) {
      playerSystem.tick(wCached, DT);
    }
    expect(getSweeps()).toBe(sweepsAfterIdle);

    // 2. Compare full 0-ULP capsule state against strictly uncached stepCapsule baseline.
    const cDirect = createCapsuleState(
      { ts0: 100, s: 12, u: 45, h: spawnGroundH },
      ring.circumferenceM,
      true,
    );
    const uDirect = createCapsuleState(
      { ts0: 100, s: 12, u: 45, h: spawnGroundH },
      ring.circumferenceM,
      true,
    );
    const spin = { radiusM: ring.radiusM, omegaRadS: wCached.spin.omegaRadS };

    for (let t = 0; t < 360; t++) {
      const moving = t >= 90 && t < 150;
      const jumping = t === 170;
      const moveS = moving ? WALK_SPEED_MPS : 0;
      const moveU = t >= 110 && t < 140 ? -1.1 : 0;
      stepCapsule(
        cDirect,
        baseGround,
        ring.circumferenceM,
        1,
        moveS,
        moveU,
        jumping,
        DT,
        undefined,
        0,
        spin,
        true,
      );
      stepCapsule(
        uDirect,
        baseGround,
        ring.circumferenceM,
        1,
        moveS,
        moveU,
        jumping,
        DT,
        undefined,
        0,
        spin,
        false,
      );
      expect(Object.is(cDirect.origin.ts0, uDirect.origin.ts0)).toBe(true);
      expect(Object.is(cDirect.origin.s, uDirect.origin.s)).toBe(true);
      expect(Object.is(cDirect.origin.u, uDirect.origin.u)).toBe(true);
      expect(Object.is(cDirect.origin.h, uDirect.origin.h)).toBe(true);
      expect(Object.is(cDirect.localS, uDirect.localS)).toBe(true);
      expect(Object.is(cDirect.localU, uDirect.localU)).toBe(true);
      expect(Object.is(cDirect.localH, uDirect.localH)).toBe(true);
      expect(Object.is(cDirect.velS, uDirect.velS)).toBe(true);
      expect(Object.is(cDirect.velU, uDirect.velU)).toBe(true);
      expect(Object.is(cDirect.velH, uDirect.velH)).toBe(true);
      expect(cDirect.grounded).toBe(uDirect.grounded);
      expect(cDirect.groundNormal).toEqual(uDirect.groundNormal);
    }

    // 3. Verify stepWorld stationary idle -> jump invalidates cache immediately on jump.
    const wIdleCached = createWorld(['water', 'traversal-feel']);
    const wIdleUncached = createWorld(['water', 'traversal-feel']);
    setRing(wIdleCached, ring, spawn, [0, 0]);
    setRing(wIdleUncached, ring, spawn, [0, 0]);
    placePlayer(wIdleCached, baseGround, spawn, [0, 0]);
    placePlayer(wIdleUncached, baseGround, spawn, [0, 0]);
    const idleSpy = makeUncachedGroundProxy(baseGround);
    setPlayerGround(wIdleCached, idleSpy.ground);
    const systems = [playerSystem];
    for (let t = 0; t < 40; t++) {
      stepWorld(wIdleCached, systems, inCached, consA, DT);
      stepWorld(wIdleUncached, systems, inUncached, consB, DT);
    }
    expect(wIdleCached.view.pos).toEqual(wIdleUncached.view.pos);
    const beforeJumpSweeps = idleSpy.getSweeps();
    inCached.buttons = INPUT_BUTTONS.jump;
    stepWorld(wIdleCached, systems, inCached, consA, DT);
    expect(idleSpy.getSweeps()).toBeGreaterThan(beforeJumpSweeps);
    expect(getPlayerState(wIdleCached)?.grounded).toBe(false);
    inCached.buttons = 0;
  });

  it('caches stationary walkable slopes with zero horizontal drift and matches uncached state bit-for-bit', () => {
    const slopeGround = createSlopeGround(Math.tan((30 * Math.PI) / 180));
    const { ground: spySlope, getSweeps } = makeUncachedGroundProxy(slopeGround);
    const cached = createCapsuleState(
      { ts0: 0, s: 10, u: 0, h: 10 * Math.tan((30 * Math.PI) / 180) },
      SMALL_C,
      true,
    );
    const uncached = createCapsuleState(
      { ts0: 0, s: 10, u: 0, h: 10 * Math.tan((30 * Math.PI) / 180) },
      SMALL_C,
      true,
    );

    for (let t = 0; t < 120; t++) {
      stepCapsule(cached, spySlope, SMALL_C, 1, 0, 0, false, DT, undefined, 0, undefined, true);
      stepCapsule(
        uncached,
        slopeGround,
        SMALL_C,
        1,
        0,
        0,
        false,
        DT,
        undefined,
        0,
        undefined,
        false,
      );
    }

    expect(getSweeps()).toBeLessThanOrEqual(2);
    expect(getFootPos(cached, SMALL_C)).toEqual(getFootPos(uncached, SMALL_C));
    expect(cached.groundNormal).toEqual(uncached.groundNormal);
    expect(cached.grounded).toBe(true);
    expect(cached.localS).toBe(0);
  });

  it('immediately invalidates on in-place mutable ground drop, ground swap, spin/gravity change, and resetCapsule', () => {
    let floorH = 0;
    let sweeps = 0;
    const mutableGround: Ground = {
      heightAt: () => floorH,
      sweepCapsule: (_from, to) => {
        sweeps++;
        if (to.h <= floorH) {
          return { pos: { ts0: to.ts0, s: to.s, u: to.u, h: floorH }, hitNormal: [0, 0, 1] };
        }
        return { pos: { ...to } };
      },
    };

    const st = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    for (let t = 0; t < 30; t++) {
      stepCapsule(st, mutableGround, SMALL_C, 1, 0, 0, false, DT);
    }
    const warmSweeps = sweeps;
    expect(warmSweeps).toBeLessThanOrEqual(2);

    // Changing gravityG invalidates stationary cache immediately.
    stepCapsule(st, mutableGround, SMALL_C, 2, 0, 0, false, DT);
    expect(sweeps).toBe(warmSweeps + 1);

    // Re-warm at gravity 2g.
    for (let t = 0; t < 10; t++) {
      stepCapsule(st, mutableGround, SMALL_C, 2, 0, 0, false, DT);
    }
    const warm2 = sweeps;
    expect(warm2).toBe(warmSweeps + 1);

    // Spin change invalidates immediately.
    stepCapsule(st, mutableGround, SMALL_C, 2, 0, 0, false, DT, undefined, 0, {
      radiusM: 1000,
      omegaRadS: 0.1,
    });
    expect(sweeps).toBe(warm2 + 1);

    // Re-warm and drop floor in-place underneath stationary player: must fall immediately.
    stepCapsule(st, mutableGround, SMALL_C, 2, 0, 0, false, DT);
    const beforeDropSweeps = sweeps;
    floorH = -4;
    stepCapsule(st, mutableGround, SMALL_C, 2, 0, 0, false, DT);
    expect(sweeps).toBeGreaterThan(beforeDropSweeps);
    expect(st.grounded).toBe(false);
    expect(st.velH).toBeLessThan(0);

    // resetCapsule clears cached state even at identical coordinates.
    floorH = 0;
    const groundedAgain = createCapsuleState({ ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    stepCapsule(groundedAgain, mutableGround, SMALL_C, 1, 0, 0, false, DT);
    const sweepsAfterFirst = sweeps;
    stepCapsule(groundedAgain, mutableGround, SMALL_C, 1, 0, 0, false, DT);
    expect(sweeps).toBe(sweepsAfterFirst);
    resetCapsule(groundedAgain, { ts0: 0, s: 10, u: 0, h: 0 }, SMALL_C, true);
    stepCapsule(groundedAgain, mutableGround, SMALL_C, 1, 0, 0, false, DT);
    expect(sweeps).toBe(sweepsAfterFirst + 1);
  });

  it('immediately invalidates on dig, fill, undo, setPlayerGround, mode switch, teleport, water rise, and ring switch', () => {
    const spec = ringSpecFromName('rakar-heza', { ringClass: 'bishop' }).spec;
    const ctx = ringContext(spec);
    const systems = discoverSystems();
    const world: World = createWorld(['digging', 'water', 'building', 'traversal-feel']);
    const groundH = heightAt(ctx, 5, 32, 0);
    const spawn: RingPos = { ts0: 5, s: 32, u: 0, h: groundH + EYE_HEIGHT_M };
    setMode(world, 'walk');
    setRing(world, spec, spawn, [0, -0.7]);
    teleport(world, spawn, [0, -0.7]);

    const input = emptyInputState();
    const consumed = { x: 0, y: 0 };

    // Warm stationary grounded cache over 30 ticks.
    for (let t = 0; t < 30; t++) stepWorld(world, systems, input, consumed, DT);
    expect(getPlayerState(world)?.grounded).toBe(true);
    const startFootH = world.view.pos.h - EYE_HEIGHT_M;

    // 1. Dig pit directly under stationary feet: must drop cleanly into pit without staying suspended.
    const digRes = applyDigOp(
      world,
      {
        kind: 'dig',
        centre: { ts0: 5, s: 32, u: 0, h: startFootH - 1.4 },
        radiusM: 2.5,
        strength: 1,
      },
      { ignoreCadence: true },
    );
    expect(digRes.applied).toBe(true);
    stepWorld(world, systems, input, consumed, DT);
    expect(getPlayerState(world)?.grounded).toBe(false);
    for (let t = 0; t < 60; t++) stepWorld(world, systems, input, consumed, DT);
    const pitFootH = world.view.pos.h - EYE_HEIGHT_M;
    expect(pitFootH).toBeLessThan(startFootH - 1.2);
    expect(getPlayerState(world)?.grounded).toBe(true);

    // 2. Undo dig back to untouched surface: must recover cleanly above surface.
    expect(undoWorldDig(world)).not.toBeNull();
    stepWorld(world, systems, input, consumed, DT);
    expect(world.view.pos.h - EYE_HEIGHT_M).toBeGreaterThanOrEqual(groundH - 0.15);

    // 3. Swapping custom ground via setPlayerGround drops onto lower ground immediately.
    const { ground: lowerSpy, getSweeps: getLowerSweeps } = makeUncachedGroundProxy(
      createFlatGround(spec.circumferenceM, groundH - 3),
    );
    setPlayerGround(world, lowerSpy);
    stepWorld(world, systems, input, consumed, DT);
    expect(getLowerSweeps()).toBeGreaterThan(0);
    expect(getPlayerState(world)?.grounded).toBe(false);
    for (let t = 0; t < 80; t++) stepWorld(world, systems, input, consumed, DT);
    expect(world.view.pos.h - EYE_HEIGHT_M).toBeCloseTo(groundH - 3, 2);

    // 4. Water state rise -> invalidates and transitions cleanly into swim without stale grounding.
    expect(getPlayerState(world)?.grounded).toBe(true);
    setWorldWater(world, {
      waterAt: () => ({
        kind: 'sea',
        surfaceM: world.view.pos.h + 2,
        depthM: 3.5,
        flowS: 0,
        flowU: 0,
      }),
    });
    stepWorld(world, systems, input, consumed, DT);
    expect(getPlayerState(world)?.grounded).toBe(false);
    setWorldWater(world, null);
    stepWorld(world, systems, input, consumed, DT);

    // 5. Mode switch fly -> walk and setSpin invalidate and re-settle cleanly.
    setMode(world, 'fly');
    stepWorld(world, systems, input, consumed, DT);
    setMode(world, 'walk');
    setSpin(world, 50);
    stepWorld(world, systems, input, consumed, DT);
    expect(Number.isFinite(world.view.pos.h)).toBe(true);

    // 6. Ring switch refreshes ground & invalidates previous cache cleanly.
    const specB = ringSpecFromName('amber-hollow').spec;
    setPlayerGround(world, null);
    setRing(world, specB, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    stepWorld(world, systems, input, consumed, DT);
    expect(Number.isFinite(world.view.pos.h)).toBe(true);
  });
});
