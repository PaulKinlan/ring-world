import { emptyInputState, INPUT_BUTTONS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  createVolumeStore,
  foundationHeightAt,
  groundWithVolume,
  heightAt,
  raycastVolume,
  sampleVolumeInto,
  type VolumeSample,
  type VolumeStore,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld, TICK_S } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { EYE_HEIGHT_M } from '../player/capsule.ts';
import { defaultGroundForRing, getPlayerGround } from '../player/system.ts';
import { surveyView } from '../survey/survey.ts';
import { sharedRingContext } from '../water/state.ts';
import {
  DEFAULT_MAX_EDIT_HISTORY,
  DIG_AUTHOR_LOCAL,
  DigEditLog,
  exportDigSnapshot,
  replayEdits,
  sanitizeDigAuthor,
  sanitizeDigAuthorKind,
} from './edit-log.ts';
import { digRaycastView, MAX_DIG_REACH_M } from './raycast.ts';
import {
  DIGGING_FLAG,
  diggingEnabled,
  drainDirtyChunks,
  getActiveDigVolume,
  getDiggingState,
  MAX_DIG_RADIUS_M,
  MIN_DIG_CADENCE_TICKS,
  MIN_DIG_RADIUS_M,
  recordDirtyChunks,
  setDigBrush,
  setWorldDigging,
} from './state.ts';
import {
  applyDigAtView,
  applyDigOp,
  system as diggingSystem,
  exportWorldDigSnapshot,
  importWorldDigSnapshot,
  rollbackWorldDigByAuthor,
  rollbackWorldDigByTask,
  undoWorldDig,
} from './system.ts';
import { DiggingWorkerRelay } from './worker-relay.ts';

function smallRing() {
  return ringSpecFromName('dig-test-ring', presets.small).spec;
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function drySpot(ring: ReturnType<typeof smallRing>) {
  const ctx = sharedRingContext(ring);
  for (let ts0 = 0; ts0 < 32; ts0++) {
    for (let u = -2000; u <= 2000; u += 100) {
      const h = heightAt(ctx, ts0, 12, u);
      if (h <= ctx.waterLevelM + 8) continue;
      let gentle = true;
      for (let ds = 0; ds <= 7; ds++) {
        const h0 = heightAt(ctx, ts0, 12 + ds, u);
        const h1 = heightAt(ctx, ts0, 13 + ds, u);
        const hu = heightAt(ctx, ts0, 12 + ds, u + 1);
        if (Math.abs(h1 - h0) > 0.4 || Math.abs(hu - h0) > 0.4) {
          gentle = false;
          break;
        }
      }
      if (gentle) {
        return { ctx, pos: { ts0, s: 12, u, h } satisfies RingPos };
      }
    }
  }
  const h = heightAt(ctx, 0, 12, 0);
  return { ctx, pos: { ts0: 0, s: 12, u: 0, h } satisfies RingPos };
}

function drySeamSpot(ring: ReturnType<typeof smallRing>) {
  const ctx = sharedRingContext(ring);
  for (let u = -4000; u <= 4000; u += 100) {
    const h = heightAt(ctx, 0, 0.2, u);
    const hPrev = heightAt(ctx, ctx.tilesAround0 - 1, TILE_BASE_M - 0.8, u);
    if (h > ctx.waterLevelM + 8 && hPrev > ctx.waterLevelM + 8) {
      return { ctx, u, h };
    }
  }
  return { ctx, u: 0, h: heightAt(ctx, 0, 0.2, 0) };
}

function makeDigWorld(ring: ReturnType<typeof smallRing>, enabled = true) {
  const world = createWorld(enabled ? [DIGGING_FLAG] : []);
  setRing(world, ring, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
  return world;
}

describe('sim-digging system ordering and zero-cost untouched guard', () => {
  it('auto-discovers digging strictly before player', () => {
    const systems = discoverSystems();
    const digIdx = systems.findIndex((s) => s.name === 'digging');
    const playerIdx = systems.findIndex((s) => s.name === 'player');
    expect(digIdx).toBeGreaterThanOrEqual(0);
    expect(playerIdx).toBeGreaterThan(digIdx);
  });

  it('allocates zero chunks and preserves defaultGroundForRing when off or untouched', async () => {
    const ring = smallRing();
    const offWorld = makeDigWorld(ring, false);
    const onWorld = makeDigWorld(ring, true);
    const systems = discoverSystems();
    const input = emptyInputState();
    const consumed = { x: 0, y: 0 };

    expect(diggingEnabled(offWorld)).toBe(false);
    expect(diggingEnabled(onWorld)).toBe(true);

    // Untouched ticks with flag on: zero volume store allocation, default ground preserved.
    const idleN = 1_000;
    const idleM = await measureBudget(
      () => {
        for (let i = 0; i < idleN; i++) {
          diggingSystem.tick(onWorld, TICK_S);
        }
      },
      { rounds: 3, pauseMs: 5 },
    );
    const perTickMs = idleM.normalisedMs / idleN;
    console.log(
      `digging.tick idle: ${(perTickMs * 1000).toFixed(2)} us/tick after runner factor ${idleM.runnerFactor.toFixed(2)} (budget <= 10 us)`,
    );

    // Real budget: <= 0.01 ms (10 us); CI 10x cap: <= 0.1 ms per AGENTS.md rule 9.
    expect(perTickMs).toBeLessThan(0.1);
    expect(getActiveDigVolume(onWorld)).toBeNull();
    expect(getDiggingState(onWorld).store).toBeNull();
    expect(getPlayerGround(onWorld, ring)).toBe(defaultGroundForRing(ring));

    // Full world step with flag off rejects edits and keeps default ground.
    stepWorld(offWorld, systems, input, consumed, TICK_S);
    const denied = applyDigAtView(offWorld);
    expect(denied.applied).toBe(false);
    expect(denied.reason).toBe('disabled');
    expect(getPlayerGround(offWorld, ring)).toBe(defaultGroundForRing(ring));
  });
});

describe('digRaycastView, brush tool clamping, and reach / cadence guards', () => {
  it('misses sky past reach, hits untouched ground, and hits carved pit floor via raycastVolume', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const world = makeDigWorld(ring, true);
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      Math.PI / 2,
    ]);

    // Aiming straight up at sky misses.
    const skyHit = digRaycastView(ctx, null, world.view, MAX_DIG_REACH_M);
    expect(skyHit.hit).toBe(false);

    // Non-finite or non-positive reach misses safely.
    expect(digRaycastView(ctx, null, world.view, Number.NaN).hit).toBe(false);
    expect(digRaycastView(ctx, null, world.view, 0).hit).toBe(false);

    // Aiming straight down hits untouched ground at EYE_HEIGHT_M.
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);
    const groundHit = digRaycastView(ctx, null, world.view, MAX_DIG_REACH_M);
    expect(groundHit.hit).toBe(true);
    expect(groundHit.distM).toBeCloseTo(EYE_HEIGHT_M, 1);

    // Dig a pit directly below; subsequent raycast must penetrate deeper than original ground.
    setDigBrush(world, { kind: 'dig', radiusM: 3, strength: 1 });
    const dug = applyDigAtView(world, { ignoreCadence: true });
    expect(dug.applied).toBe(true);

    const active = must(getActiveDigVolume(world), 'active dig volume');
    const pitHit = digRaycastView(ctx, active.store, world.view, MAX_DIG_REACH_M);
    expect(pitHit.hit).toBe(true);
    expect(pitHit.distM).toBeGreaterThan(groundHit.distM + 1.5);

    // Survey raycast with edited volume agrees with the carved pit depth.
    const surveyPit = surveyView(ctx, world.view, null, active.store);
    expect(surveyPit.kind).toBe('ground');
    if (surveyPit.kind === 'ground') {
      expect(surveyPit.distanceM).toBeGreaterThan(groundHit.distM + 1.5);
    }

    // Live survey system tick (`INPUT_BUTTONS.survey`) also rays through the active edited volume.
    const systems = discoverSystems();
    const input = emptyInputState();
    const consumed = { x: 0, y: 0 };
    // Prime baseline input snapshot on tick 1 so tick 2 sees the rising edge of `surveyPresses`.
    stepWorld(world, systems, input, consumed, TICK_S);
    input.buttons = INPUT_BUTTONS.survey;
    input.surveyPresses = 1;
    stepWorld(world, systems, input, consumed, TICK_S);
    const surveyMsg = world.outbox.find((m) => m.type === 'survey');
    expect(surveyMsg).toBeDefined();
    if (surveyMsg && surveyMsg.type === 'survey' && surveyMsg.kind === 'ground') {
      expect(surveyMsg.distanceM).toBeGreaterThan(groundHit.distM + 1.5);
    }
  });

  it('clamps brush radius/strength, blocks foundation fills, and enforces reach & cadence', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const world = makeDigWorld(ring, true);
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);

    const clampedLow = setDigBrush(world, {
      kind: 'fill',
      radiusM: 0.01,
      strength: -5,
      fillMaterial: ctx.materialIds.foundation,
    });
    expect(clampedLow.radiusM).toBe(MIN_DIG_RADIUS_M);
    expect(clampedLow.strength).toBeGreaterThanOrEqual(0.05);
    expect(clampedLow.fillMaterial).not.toBe(ctx.materialIds.foundation);

    const clampedHigh = setDigBrush(world, { radiusM: 999, strength: 99 });
    expect(clampedHigh.radiusM).toBe(MAX_DIG_RADIUS_M);
    expect(clampedHigh.strength).toBe(1);

    // Direct fill op using foundation material is rejected.
    const badFill = applyDigOp(
      world,
      { kind: 'fill', centre: pos, radiusM: 2, material: ctx.materialIds.foundation, strength: 1 },
      { ignoreCadence: true },
    );
    expect(badFill.applied).toBe(false);
    expect(badFill.reason).toBe('invalid-op');

    // Out-of-reach edit is rejected.
    const far = applyDigOp(
      world,
      {
        kind: 'dig',
        centre: { ts0: pos.ts0, s: pos.s, u: pos.u + MAX_DIG_REACH_M + 5, h: pos.h },
        radiusM: 2,
      },
      { ignoreCadence: true },
    );
    expect(far.applied).toBe(false);
    expect(far.reason).toBe('out-of-reach');

    // Non-finite input is rejected.
    const nanOp = applyDigOp(
      world,
      { kind: 'dig', centre: { ts0: pos.ts0, s: Number.NaN, u: pos.u, h: pos.h }, radiusM: 2 },
      { ignoreCadence: true },
    );
    expect(nanOp.applied).toBe(false);
    expect(nanOp.reason).toBe('invalid-op');

    // Cadence throttling blocks back-to-back edits within MIN_DIG_CADENCE_TICKS.
    world.tick = 10;
    const first = applyDigOp(world, { kind: 'dig', centre: pos, radiusM: 2, strength: 1 });
    expect(first.applied).toBe(true);
    world.tick = 10 + MIN_DIG_CADENCE_TICKS - 1;
    const throttled = applyDigOp(world, { kind: 'dig', centre: pos, radiusM: 2, strength: 1 });
    expect(throttled.applied).toBe(false);
    expect(throttled.reason).toBe('cadence');
    world.tick = 10 + MIN_DIG_CADENCE_TICKS;
    const allowed = applyDigOp(world, {
      kind: 'dig',
      centre: { ts0: pos.ts0, s: pos.s + 1, u: pos.u, h: pos.h },
      radiusM: 2,
      strength: 1,
    });
    expect(allowed.applied).toBe(true);
  });

  it('allows applyDigAtView digAnchor near MAX_DIG_REACH_M without rejecting valid hits', () => {
    const ring = smallRing();
    const { pos } = drySpot(ring);
    const world = makeDigWorld(ring, true);
    // Stand 15.9 m directly above dry ground: ray hit is ~15.9 m (<= 16 m), while digAnchor
    // is nudged +0.25 m into the ground (~16.15 m). applyDigAtView must still succeed.
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + MAX_DIG_REACH_M - 0.1 }, [
      0,
      -Math.PI / 2,
    ]);
    setDigBrush(world, { kind: 'dig', radiusM: 2, strength: 1 });

    const outcome = applyDigAtView(world, { ignoreCadence: true });
    expect(outcome.hit?.hit).toBe(true);
    expect(outcome.hit?.distM).toBeGreaterThan(MAX_DIG_REACH_M - 0.25);
    expect(outcome.hit?.distM).toBeLessThanOrEqual(MAX_DIG_REACH_M);
    expect(outcome.applied).toBe(true);
  });

  it('detaches and re-attaches player volumeGround cleanly across disable/re-enable and ring switches without an intermediate tick', () => {
    const ringA = smallRing();
    const { pos: posA } = drySpot(ringA);
    const world = makeDigWorld(ringA, true);
    teleport(world, { ts0: posA.ts0, s: posA.s, u: posA.u, h: posA.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);

    const firstDig = applyDigOp(
      world,
      { kind: 'dig', centre: posA, radiusM: 3, strength: 1 },
      { ignoreCadence: true },
    );
    expect(firstDig.applied).toBe(true);
    const ground1 = getPlayerGround(world, ringA);
    expect(ground1).not.toBe(defaultGroundForRing(ringA));

    // Disable digging, then immediately re-enable and dig again WITHOUT calling digging.tick().
    setWorldDigging(world, false);
    expect(getPlayerGround(world, ringA)).toBe(defaultGroundForRing(ringA));
    setWorldDigging(world, true);
    const secondDig = applyDigOp(
      world,
      { kind: 'dig', centre: posA, radiusM: 3, strength: 1 },
      { ignoreCadence: true },
    );
    expect(secondDig.applied).toBe(true);
    const ground2 = getPlayerGround(world, ringA);
    expect(ground2).not.toBe(defaultGroundForRing(ringA));
    expect(ground2).not.toBe(ground1);
    expect(ground2.heightAt(posA.ts0, posA.s, posA.u)).toBeLessThan(posA.h - 1.5);

    // Switch rings and immediately dig WITHOUT calling digging.tick().
    const ringB = ringSpecFromName('dig-test-ring-b', presets.small).spec;
    const { pos: posB } = drySpot(ringB);
    setRing(world, ringB, { ts0: posB.ts0, s: posB.s, u: posB.u, h: posB.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);
    const ringBDig = applyDigOp(
      world,
      { kind: 'dig', centre: posB, radiusM: 3, strength: 1 },
      { ignoreCadence: true },
    );
    expect(ringBDig.applied).toBe(true);
    const groundB = getPlayerGround(world, ringB);
    expect(groundB).not.toBe(defaultGroundForRing(ringB));
    expect(groundB).not.toBe(ground2);
    expect(groundB.heightAt(posB.ts0, posB.s, posB.u)).toBeLessThan(posB.h - 1.5);
  });
});

describe('brush modes, ts0 = 0 wrap, foundation clamping, and capsule stepping', () => {
  it('executes dig, fill, flatten, and smooth across chunk edges and ts0 = 0', async () => {
    const ring = smallRing();
    const { ctx, u: seamU, h: seamH } = drySeamSpot(ring);
    const seamPos: RingPos = { ts0: 0, s: 0.2, u: seamU, h: seamH };
    const world = makeDigWorld(ring, true);
    teleport(world, { ts0: 0, s: 0.2, u: seamU, h: seamH + 2 }, [0, -Math.PI / 2]);

    const digRes = applyDigOp(
      world,
      { kind: 'dig', centre: seamPos, radiusM: 3, strength: 1 },
      { ignoreCadence: true },
    );
    const coldM = await measureBudget(
      () => {
        const fresh = makeDigWorld(ring, true);
        applyDigOp(
          fresh,
          { kind: 'dig', centre: seamPos, radiusM: 3, strength: 1 },
          { ignoreCadence: true },
        );
      },
      { rounds: 3, warmups: 0, pauseMs: 5 },
    );
    console.log(
      `dig apply cold multi-chunk (r=3m across ts0=0): ${coldM.normalisedMs.toFixed(2)} ms after runner factor ${coldM.runnerFactor.toFixed(2)}`,
    );
    expect(coldM.normalisedMs).toBeLessThan(500);
    expect(digRes.applied).toBe(true);
    const digResult = must(digRes.result, 'digResult');
    expect(digResult.touched.length).toBeGreaterThanOrEqual(2);

    const store = must(getActiveDigVolume(world), 'active dig volume').store;
    // Wrapping across ts0 = 0 must touch both cs = 0 and cs = tilesAround0 * 4 - 1.
    const csSet = new Set(digResult.touched.map((k) => k.cs));
    expect(csSet.has(0)).toBe(true);
    expect(csSet.has(ctx.tilesAround0 * 4 - 1)).toBe(true);

    // Fill, flatten, and smooth all succeed cleanly (also measure warm-chunk apply latency).
    const fillPos: RingPos = { ts0: 0, s: 4, u: seamU, h: heightAt(ctx, 0, 4, seamU) + 1.5 };
    const fillRes = applyDigOp(
      world,
      { kind: 'fill', centre: fillPos, radiusM: 2, material: ctx.materialIds.sand, strength: 1 },
      { ignoreCadence: true },
    );
    expect(fillRes.applied).toBe(true);
    const sample: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, store, fillPos.ts0, fillPos.s, fillPos.u, fillPos.h, sample);
    expect(sample.densityM).toBeGreaterThan(0);
    expect(sample.material).toBe(ctx.materialIds.sand);
    const warmM = await measureBudget(
      () => {
        applyDigOp(
          world,
          {
            kind: 'fill',
            centre: fillPos,
            radiusM: 2,
            material: ctx.materialIds.sand,
            strength: 1,
          },
          { ignoreCadence: true },
        );
      },
      { rounds: 3, warmups: 0, pauseMs: 5 },
    );
    console.log(
      `dig apply warm (r=2m): ${warmM.normalisedMs.toFixed(2)} ms after runner factor ${warmM.runnerFactor.toFixed(2)} (budget <= 2.5 ms)`,
    );
    // Real steady-state budget: <= 2.5 ms; CI 10x cap: <= 25 ms per AGENTS.md rule 9.
    expect(warmM.normalisedMs).toBeLessThan(25);

    const flatRes = applyDigOp(
      world,
      { kind: 'flatten', centre: fillPos, radiusM: 2.5, targetHM: seamH + 0.5, strength: 1 },
      { ignoreCadence: true },
    );
    expect(flatRes.applied).toBe(true);

    const smoothRes = applyDigOp(
      world,
      { kind: 'smooth', centre: fillPos, radiusM: 2.5, strength: 0.8 },
      { ignoreCadence: true },
    );
    expect(smoothRes.applied).toBe(true);
    expect(drainDirtyChunks(world).length).toBeGreaterThan(0);
    expect(drainDirtyChunks(world).length).toBe(0);
  });

  it('clamps digs at the unbreakable foundation and reports hitFoundation', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const fH = foundationHeightAt(ctx, pos.ts0, pos.s, pos.u);
    const world = makeDigWorld(ring, true);
    const target: RingPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: fH };
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: fH + 3 }, [0, -Math.PI / 2]);

    const res = applyDigOp(
      world,
      { kind: 'dig', centre: target, radiusM: 3, strength: 1 },
      { ignoreCadence: true },
    );
    expect(res.result?.hitFoundation).toBe(true);
    expect(res.result?.clampedVoxels ?? 0).toBeGreaterThan(0);

    const store = must(getDiggingState(world).store, 'dig store');
    const below: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, store, pos.ts0, pos.s, pos.u, fH - 1, below);
    expect(below.densityM).toBeGreaterThan(0);
    expect(below.material).toBe(ctx.materialIds.foundation);
  });

  it('lets the player capsule descend into a dug pit via groundWithVolume', () => {
    const ring = smallRing();
    const { pos } = drySpot(ring);
    const world = makeDigWorld(ring, true);
    const systems = discoverSystems();
    const input = emptyInputState();
    const consumed = { x: 0, y: 0 };

    setMode(world, 'walk');
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);
    // Settle on untouched ground.
    for (let i = 0; i < 10; i++) stepWorld(world, systems, input, consumed, TICK_S);
    const beforeH = world.view.pos.h;

    // Carve a 3 m pit right under the player's feet and step gravity.
    const pitCentre: RingPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h - 1 };
    const dug = applyDigOp(
      world,
      { kind: 'dig', centre: pitCentre, radiusM: 3.5, strength: 1 },
      { ignoreCadence: true },
    );
    expect(dug.applied).toBe(true);

    for (let i = 0; i < 90; i++) stepWorld(world, systems, input, consumed, TICK_S);
    expect(world.view.pos.h).toBeLessThan(beforeH - 1.5);
  });

  it('lets a player capsule walk beneath a carved overhang without snapping onto the roof', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const world = makeDigWorld(ring, true);
    const systems = discoverSystems();
    const input = emptyInputState();
    const consumed = { x: 0, y: 0 };

    // Build a level solid bridge/roof 5.5 m above the highest ground along s = pos.s..pos.s + 7.
    let maxGroundH = pos.h;
    for (let ds = 0; ds <= 7; ds += 1) {
      maxGroundH = Math.max(maxGroundH, heightAt(ctx, pos.ts0, pos.s + ds, pos.u));
    }
    const roofH = maxGroundH + 5.5;
    for (let ds = 2; ds <= 6; ds += 1.5) {
      const roofPos: RingPos = { ts0: pos.ts0, s: pos.s + ds, u: pos.u, h: roofH };
      teleport(world, { ts0: pos.ts0, s: pos.s + ds, u: pos.u, h: maxGroundH + 2 }, [0, 0]);
      const built = applyDigOp(
        world,
        {
          kind: 'fill',
          centre: roofPos,
          radiusM: 2,
          material: ctx.materialIds.sand,
          strength: 1,
        },
        { ignoreCadence: true },
      );
      expect(built.applied).toBe(true);
    }

    // Confirm there is air below the roof at midGroundH + 1.8 and solid roof at roofH.
    const midGroundH = heightAt(ctx, pos.ts0, pos.s + 4, pos.u);
    const store = must(getActiveDigVolume(world), 'active dig volume').store;
    const under: VolumeSample = { densityM: 0, material: 0 };
    const roof: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, store, pos.ts0, pos.s + 4, pos.u, midGroundH + 1.8, under);
    sampleVolumeInto(ctx, store, pos.ts0, pos.s + 4, pos.u, roofH, roof);
    expect(under.densityM).toBeLessThan(0);
    expect(roof.densityM).toBeGreaterThan(0);

    // Walk forward (+s, yaw = 0) from just before the overhang underneath the roof (~4 m walk).
    setMode(world, 'walk');
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [0, 0]);
    for (let i = 0; i < 10; i++) stepWorld(world, systems, input, consumed, TICK_S);

    input.moveY = 1;
    for (let i = 0; i < 180; i++) stepWorld(world, systems, input, consumed, TICK_S);
    // Player advanced along +s under the overhang without teleporting up onto the +5.5 m roof.
    const endLocalGroundH = heightAt(ctx, world.view.pos.ts0, world.view.pos.s, world.view.pos.u);
    expect(world.view.pos.s).toBeGreaterThan(pos.s + 3.0);
    expect(world.view.pos.h).toBeLessThan(endLocalGroundH + EYE_HEIGHT_M + 1.5);
  });
});

describe('edit log undo, replay, snapshot persistence, and determinism', () => {
  it('undoes edits back to exact base field with byteLength === 0 and detaches volume ground', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const world = makeDigWorld(ring, true);
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);

    const r1 = applyDigOp(
      world,
      { kind: 'dig', centre: pos, radiusM: 2.5, strength: 1 },
      { ignoreCadence: true },
    );
    expect(r1.applied).toBe(true);
    const r2 = applyDigOp(
      world,
      {
        kind: 'fill',
        centre: { ts0: pos.ts0, s: pos.s + 2, u: pos.u, h: pos.h + 1 },
        radiusM: 2,
        material: ctx.materialIds.sand,
        strength: 1,
      },
      { ignoreCadence: true },
    );
    expect(r2.applied).toBe(true);
    expect(
      must(getActiveDigVolume(world), 'active dig volume').store.editedChunkCount,
    ).toBeGreaterThan(0);

    // Undo second, then first edit.
    expect(undoWorldDig(world)).not.toBeNull();
    expect(undoWorldDig(world)).not.toBeNull();
    expect(undoWorldDig(world)).toBeNull();

    const rt = getDiggingState(world);
    expect(rt.store?.editedChunkCount).toBe(0);
    expect(rt.store?.byteLength).toBe(0);
    expect(getActiveDigVolume(world)).toBeNull();
    expect(getPlayerGround(world, ring)).toBe(defaultGroundForRing(ring));
  });

  it('replays deterministically and round-trips snapshots across fresh worlds while rejecting corrupt buffers', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const worldA = makeDigWorld(ring, true);
    teleport(worldA, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);

    applyDigOp(
      worldA,
      { kind: 'dig', centre: pos, radiusM: 3, strength: 0.9 },
      { ignoreCadence: true },
    );
    applyDigOp(
      worldA,
      {
        kind: 'fill',
        centre: { ts0: pos.ts0, s: pos.s + 3, u: pos.u, h: pos.h + 1.5 },
        radiusM: 2,
        material: ctx.materialIds.sand,
        strength: 1,
      },
      { ignoreCadence: true },
    );

    const snapA = exportWorldDigSnapshot(worldA);
    expect(snapA.version).toBe(1);
    expect(snapA.chunks.length).toBeGreaterThan(0);

    // Replay into fresh store matches snapshot byte-for-byte.
    const replayed = replayEdits(ctx, getDiggingState(worldA).log.entries);
    const snapReplay = exportDigSnapshot(replayed);
    expect(snapReplay.chunks.length).toBe(snapA.chunks.length);
    for (let i = 0; i < snapA.chunks.length; i++) {
      expect(new Uint8Array(snapReplay.chunks[i] as ArrayBuffer)).toEqual(
        new Uint8Array(snapA.chunks[i] as ArrayBuffer),
      );
    }

    // Import into a brand-new world reproduces identical sampleVolumeInto, groundWithVolume, raycastVolume.
    const worldB = makeDigWorld(ring, true);
    teleport(worldB, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);
    const importedDirty = importWorldDigSnapshot(worldB, snapA);
    expect(importedDirty.length).toBeGreaterThanOrEqual(snapA.chunks.length);

    const storeA = must(getActiveDigVolume(worldA), 'worldA volume').store;
    const storeB = must(getActiveDigVolume(worldB), 'worldB volume').store;
    expect(storeB.editedChunkCount).toBe(snapA.chunks.length);
    const sA: VolumeSample = { densityM: 0, material: 0 };
    const sB: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, storeA, pos.ts0, pos.s, pos.u, pos.h - 1, sA);
    sampleVolumeInto(ctx, storeB, pos.ts0, pos.s, pos.u, pos.h - 1, sB);
    expect(sB).toEqual(sA);

    const gA = groundWithVolume(ctx, storeA);
    const gB = groundWithVolume(ctx, storeB);
    expect(gB.heightAt(pos.ts0, pos.s, pos.u)).toBeCloseTo(gA.heightAt(pos.ts0, pos.s, pos.u), 5);

    const rayA = raycastVolume(ctx, storeA, worldA.view.pos, [0, 0, -1], MAX_DIG_REACH_M);
    const rayB = raycastVolume(ctx, storeB, worldB.view.pos, [0, 0, -1], MAX_DIG_REACH_M);
    expect(rayB.hit).toBe(rayA.hit);
    expect(rayB.distM).toBeCloseTo(rayA.distM, 4);
    expect(rayB.material).toBe(rayA.material);

    // Tampered / malformed snapshots throw RangeError without mutating existing worldB state.
    const beforeBytes = storeB.byteLength;
    expect(() => importWorldDigSnapshot(worldB, { version: 99, chunks: [] })).toThrow(RangeError);
    expect(() =>
      importWorldDigSnapshot(worldB, { version: 1, chunks: [new ArrayBuffer(8)] }),
    ).toThrow(RangeError);
    expect(() => importWorldDigSnapshot(worldB, null)).toThrow(RangeError);
    expect(storeB.byteLength).toBe(beforeBytes);

    // Disabling digging clears state and restores default ground cleanly.
    setWorldDigging(worldB, false);
    diggingSystem.tick(worldB, TICK_S);
    expect(getActiveDigVolume(worldB)).toBeNull();
    expect(getPlayerGround(worldB, ring)).toBe(defaultGroundForRing(ring));
  });

  it('wraps chunk coordinates cleanly near ts0 = tilesAround0 - 1 on presets.great', () => {
    const great = ringSpecFromName('dig-great', presets.great).spec;
    const ctx = sharedRingContext(great);
    const nearSeamTs0 = ctx.tilesAround0 - 1;
    const h = heightAt(ctx, nearSeamTs0, TILE_BASE_M - 0.5, 0);
    const world = makeDigWorld(great, true);
    const centre: RingPos = { ts0: nearSeamTs0, s: TILE_BASE_M - 0.5, u: 0, h };
    teleport(world, { ts0: nearSeamTs0, s: TILE_BASE_M - 0.5, u: 0, h: h + 2 }, [0, -Math.PI / 2]);

    const res = applyDigOp(
      world,
      { kind: 'dig', centre, radiusM: 2.5, strength: 1 },
      { ignoreCadence: true },
    );
    expect(res.applied).toBe(true);
    const resResult = must(res.result, 'great seam dig result');
    const csValues = new Set(resResult.touched.map((k) => k.cs));
    expect(csValues.has(0)).toBe(true);
    expect(csValues.has(ctx.tilesAround0 * 4 - 1)).toBe(true);
  });

  it('guards DigEditLog history bounds and avoids O(span^3) hangs on large radii (#670)', () => {
    const nanLog = new DigEditLog(Number.NaN);
    const infLog = new DigEditLog(Number.POSITIVE_INFINITY);
    const negInfLog = new DigEditLog(Number.NEGATIVE_INFINITY);
    expect(nanLog.maxHistory).toBe(DEFAULT_MAX_EDIT_HISTORY);
    expect(infLog.maxHistory).toBe(DEFAULT_MAX_EDIT_HISTORY);
    expect(negInfLog.maxHistory).toBe(DEFAULT_MAX_EDIT_HISTORY);

    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const store = createVolumeStore(ctx);
    const log = new DigEditLog(4);

    // Seed an edited chunk first so store.editedChunkCount > 0.
    const seed = log.applyEdit(
      ctx,
      store,
      { kind: 'dig', centre: pos, radiusM: 2, strength: 1 },
      1,
    );
    expect(seed.entry).not.toBeNull();
    expect(store.editedChunkCount).toBeGreaterThan(0);

    // A huge radius op (1e6 m) with stubbed applyBrush exercises captureAffectedBefore's
    // sparse listEditedChunks() fallback instead of hanging in an O(span^3) triple loop.
    const existingKeys = store.listEditedChunks();
    const guardedStore: VolumeStore = new Proxy(store, {
      get(target, prop, receiver) {
        if (prop === 'applyBrush') {
          return () => ({ touched: existingKeys, hitFoundation: false, clampedVoxels: 0 });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const huge = log.applyEdit(
      ctx,
      guardedStore,
      { kind: 'dig', centre: pos, radiusM: 1e6, strength: 1 },
      2,
    );
    expect(huge.entry).not.toBeNull();
    expect(huge.result.touched.length).toBe(existingKeys.length);

    // Undo restores the pre-edit snapshot cleanly without error.
    expect(log.undoLastEdit(store)).not.toBeNull();
    expect(log.undoLastEdit(store)).not.toBeNull();
    expect(store.editedChunkCount).toBe(0);
  });

  it('returns finite miss coordinates from digRaycastView on non-finite view or reach (#670)', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const baseView = { pos, yaw: 0, pitch: -0.5 };
    const cases = [
      { view: { ...baseView, yaw: Number.NaN }, reach: MAX_DIG_REACH_M },
      { view: { ...baseView, pitch: Number.POSITIVE_INFINITY }, reach: MAX_DIG_REACH_M },
      { view: { ...baseView, pos: { ...pos, s: Number.NaN } }, reach: MAX_DIG_REACH_M },
      {
        view: { ...baseView, pos: { ...pos, u: Number.POSITIVE_INFINITY } },
        reach: MAX_DIG_REACH_M,
      },
      { view: baseView, reach: Number.NaN },
      { view: baseView, reach: 0 },
    ];
    for (const c of cases) {
      const hit = digRaycastView(ctx, null, c.view, c.reach);
      expect(hit.hit).toBe(false);
      expect(hit.distM).toBe(0);
      for (const p of [hit.pos, hit.digAnchor, hit.placeAnchor]) {
        expect(Number.isFinite(p.ts0)).toBe(true);
        expect(Number.isFinite(p.s)).toBe(true);
        expect(Number.isFinite(p.u)).toBe(true);
        expect(Number.isFinite(p.h)).toBe(true);
      }
    }
  });

  it('rejects out-of-range fillMaterial before setRing and avoids stale ring snapshot exports (#670)', () => {
    const ringA = smallRing();
    const ringB = ringSpecFromName('dig-test-ring-b', presets.small).spec;
    const { pos } = drySpot(ringA);

    // Before a ring is attached, setDigBrush must reject fillMaterial > 254 (uint8 limit / inherit).
    const unattached = createWorld();
    const initialFill = getDiggingState(unattached).tool.fillMaterial;
    expect(setDigBrush(unattached, { fillMaterial: 255 }).fillMaterial).toBe(initialFill);
    expect(setDigBrush(unattached, { fillMaterial: 999 }).fillMaterial).toBe(initialFill);
    expect(setDigBrush(unattached, { fillMaterial: 3 }).fillMaterial).toBe(3);

    // After digging on ringA, disabling digging or switching rings must immediately stop
    // exportWorldDigSnapshot from returning ringA's chunks even before diggingSystem.tick runs.
    const world = makeDigWorld(ringA, true);
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);
    const res = applyDigOp(
      world,
      { kind: 'dig', centre: pos, radiusM: 2.5, strength: 1 },
      { ignoreCadence: true },
    );
    expect(res.applied).toBe(true);
    expect(exportWorldDigSnapshot(world).chunks.length).toBeGreaterThan(0);

    // Disabling digging via override immediately returns an empty snapshot and hides pending dirty chunks even if rt.store still holds chunks.
    getDiggingState(world).enabledOverride = false;
    expect(exportWorldDigSnapshot(world).chunks).toEqual([]);
    expect(drainDirtyChunks(world)).toEqual([]);

    // Re-enabling on the same ring sees the chunks and pending dirty queue again; switching to ringB hides both immediately.
    getDiggingState(world).enabledOverride = undefined;
    expect(exportWorldDigSnapshot(world).chunks.length).toBeGreaterThan(0);
    expect(getDiggingState(world).dirty.size).toBeGreaterThan(0);
    setRing(world, ringB, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    expect(exportWorldDigSnapshot(world).chunks).toEqual([]);
    expect(drainDirtyChunks(world)).toEqual([]);
  });

  it('falls back to MAX_DIG_REACH_M in applyDigAtView on non-finite or non-positive maxReachM (#838)', () => {
    const ring = smallRing();
    const { pos } = drySpot(ring);
    const world = makeDigWorld(ring, true);
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);

    const nanReach = applyDigAtView(world, { ignoreCadence: true, maxReachM: Number.NaN });
    expect(nanReach.applied).toBe(true);

    const zeroReach = applyDigAtView(world, { ignoreCadence: true, maxReachM: 0 });
    expect(zeroReach.applied).toBe(true);
  });

  it('avoids eager VolumeStore allocation on missed sky rays, rejected ops, cross-ring undos, and invalid/empty snapshots (#1690)', () => {
    const ringA = smallRing();
    const ringB = ringSpecFromName('dig-test-ring-lazy-b', presets.small).spec;
    const { ctx, pos } = drySpot(ringA);
    const world = makeDigWorld(ringA, true);

    // 1. Aiming straight into open sky must miss without allocating rt.store.
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + 50 }, [0, Math.PI / 2 - 0.01]);
    const skyMiss = applyDigAtView(world, { ignoreCadence: true });
    expect(skyMiss.applied).toBe(false);
    expect(skyMiss.reason).toBe('no-hit');
    expect(getDiggingState(world).store).toBeNull();

    // 2. Rejected applyDigOp calls (unknown kind, foundation fill, out-of-reach, NaN tick cadence)
    // must return clean reasons without allocating rt.store or throwing.
    const badKind = applyDigOp(
      world,
      { kind: 'carve' as unknown as 'dig', centre: pos, radiusM: 2, strength: 1 },
      { ignoreCadence: true },
    );
    expect(badKind.applied).toBe(false);
    expect(badKind.reason).toBe('invalid-op');
    expect(getDiggingState(world).store).toBeNull();

    const foundationFill = applyDigOp(
      world,
      {
        kind: 'fill',
        centre: world.view.pos,
        radiusM: 2,
        strength: 1,
        material: ctx.materialIds.foundation,
      },
      { ignoreCadence: true },
    );
    expect(foundationFill.applied).toBe(false);
    expect(foundationFill.reason).toBe('invalid-op');
    expect(getDiggingState(world).store).toBeNull();

    const farOp = applyDigOp(
      world,
      { kind: 'dig', centre: { ...pos, h: pos.h - 200 }, radiusM: 2, strength: 1 },
      { ignoreCadence: true },
    );
    expect(farOp.applied).toBe(false);
    expect(farOp.reason).toBe('out-of-reach');
    expect(getDiggingState(world).store).toBeNull();

    world.tick = Number.NaN;
    const nanTick = applyDigOp(world, { kind: 'dig', centre: world.view.pos, radiusM: 2 });
    expect(nanTick.applied).toBe(false);
    expect(nanTick.reason).toBe('cadence');
    expect(getDiggingState(world).store).toBeNull();
    expect(getDiggingState(world).lastEditTick).toBe(Number.NEGATIVE_INFINITY);

    // 3. Invalid/tampered and empty snapshots must not allocate rt.store on an untouched world.
    expect(() => importWorldDigSnapshot(world, { version: 99, chunks: [] })).toThrow(RangeError);
    expect(getDiggingState(world).store).toBeNull();
    expect(importWorldDigSnapshot(world, { version: 1, chunks: [] })).toEqual([]);
    expect(getDiggingState(world).store).toBeNull();

    // 4. After a real edit on ringA, switching to ringB and calling undoWorldDig resets ringA's
    // state without allocating a brand-new empty VolumeStore for ringB.
    world.tick = 10;
    teleport(world, { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h + EYE_HEIGHT_M }, [
      0,
      -Math.PI / 2,
    ]);
    const realEdit = applyDigOp(world, { kind: 'dig', centre: pos, radiusM: 2, strength: 1 });
    expect(realEdit.applied).toBe(true);
    expect(getDiggingState(world).store).not.toBeNull();
    expect(getDiggingState(world).lastEditTick).toBe(10);

    // Cadence still blocks NaN ticks and does not poison lastEditTick.
    world.tick = Number.NaN;
    expect(applyDigOp(world, { kind: 'dig', centre: pos, radiusM: 2 }).reason).toBe('cadence');
    expect(getDiggingState(world).lastEditTick).toBe(10);
    world.tick = 11;
    expect(applyDigOp(world, { kind: 'dig', centre: pos, radiusM: 2 }).reason).toBe('cadence');

    setRing(world, ringB, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    expect(undoWorldDig(world)).toBeNull();
    expect(getDiggingState(world).store).toBeNull();
    expect(getDiggingState(world).ring).toBe(ringB);
  });

  it('guards degenerate RingSpec in digRaycastView/recordDirtyChunks and unknown op.kind in DigEditLog (#1690)', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const badCtx = {
      ...ctx,
      tilesAround0: 0,
      spec: { ...ctx.spec, circumferenceM: 0, widthM: -10 },
    };

    const hit = digRaycastView(badCtx, null, { pos, yaw: 0, pitch: -0.5 }, MAX_DIG_REACH_M);
    expect(hit.hit).toBe(false);
    expect(hit.distM).toBe(0);
    for (const p of [hit.pos, hit.digAnchor, hit.placeAnchor]) {
      expect(Number.isFinite(p.ts0)).toBe(true);
      expect(Number.isFinite(p.s)).toBe(true);
      expect(Number.isFinite(p.u)).toBe(true);
      expect(Number.isFinite(p.h)).toBe(true);
    }

    const world = makeDigWorld(ring, true);
    expect(recordDirtyChunks(getDiggingState(world), badCtx, [{ cs: 0, cu: 0, ch: 0 }])).toEqual(
      [],
    );

    const log = new DigEditLog(4);
    const store = createVolumeStore(ctx);
    expect(() =>
      log.applyEdit(
        ctx,
        store,
        { kind: 'unknown' as unknown as 'dig', centre: pos, radiusM: 2, strength: 1 },
        1,
      ),
    ).toThrow(RangeError);
  });

  it('guards nullish DigEditLog ops, non-array/sparse replayEdits, array snapshots, and nullish digRaycastView inputs', () => {
    const ring = smallRing();
    const { ctx, pos } = drySpot(ring);
    const store = createVolumeStore(ctx);
    const log = new DigEditLog(4);

    // Nullish op or missing centre throws RangeError cleanly instead of TypeError.
    expect(() =>
      log.applyEdit(ctx, store, null as unknown as Parameters<DigEditLog['applyEdit']>[2], 1),
    ).toThrow(RangeError);
    expect(() =>
      log.applyEdit(
        ctx,
        store,
        { kind: 'dig', centre: null as unknown as RingPos, radiusM: 2, strength: 1 },
        1,
      ),
    ).toThrow(RangeError);

    // Non-array or sparse/nullish entries in replayEdits return a valid store without crashing.
    expect(
      replayEdits(ctx, null as unknown as Parameters<typeof replayEdits>[1]).editedChunkCount,
    ).toBe(0);
    expect(
      replayEdits(ctx, [
        null as unknown as Parameters<typeof replayEdits>[1][number],
        {
          seq: 1,
          tick: 1,
          op: null as unknown as Parameters<DigEditLog['applyEdit']>[2],
        } as unknown as Parameters<typeof replayEdits>[1][number],
      ]).editedChunkCount,
    ).toBe(0);

    // Array snapshot is rejected as RangeError (not coerced as object).
    const world = makeDigWorld(ring, true);
    expect(() => importWorldDigSnapshot(world, [])).toThrow(RangeError);

    // Degenerate ctx in captureAffectedBefore does not throw or corrupt history.
    const seed = log.applyEdit(
      ctx,
      store,
      { kind: 'dig', centre: pos, radiusM: 2, strength: 1 },
      1,
    );
    expect(seed.entry).not.toBeNull();
    const degenerateCtx = {
      ...ctx,
      tilesAround0: 0,
      spec: { ...ctx.spec, circumferenceM: 0 },
    };
    const stubStore: VolumeStore = new Proxy(store, {
      get(target, prop, receiver) {
        if (prop === 'applyBrush') {
          return () => ({ touched: [], hitFoundation: false, clampedVoxels: 0 });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const degRes = log.applyEdit(
      degenerateCtx,
      stubStore,
      { kind: 'dig', centre: pos, radiusM: 2, strength: 1 },
      2,
    );
    expect(degRes.entry).toBeNull();

    // Nullish ctx, ctx.spec, view, or view.pos in digRaycastView return finite miss coordinates.
    const nullCases = [
      digRaycastView(null as unknown as typeof ctx, null, { pos, yaw: 0, pitch: -0.5 }),
      digRaycastView({ ...ctx, spec: null as unknown as typeof ctx.spec }, null, {
        pos,
        yaw: 0,
        pitch: -0.5,
      }),
      digRaycastView(ctx, null, null as unknown as Parameters<typeof digRaycastView>[2]),
      digRaycastView(ctx, null, {
        pos: null as unknown as RingPos,
        yaw: 0,
        pitch: -0.5,
      }),
    ];
    for (const hit of nullCases) {
      expect(hit.hit).toBe(false);
      expect(hit.distM).toBe(0);
      for (const p of [hit.pos, hit.digAnchor, hit.placeAnchor]) {
        expect(Number.isFinite(p.ts0)).toBe(true);
        expect(Number.isFinite(p.s)).toBe(true);
        expect(Number.isFinite(p.u)).toBe(true);
        expect(Number.isFinite(p.h)).toBe(true);
      }
    }
  });

  it('tracks author/authorKind, sanitizes inputs, and rolls back edits by author with exact replay parity', () => {
    expect(sanitizeDigAuthor(undefined)).toBe(DIG_AUTHOR_LOCAL);
    expect(sanitizeDigAuthor('  \u0000__proto__\n ')).toBe(DIG_AUTHOR_LOCAL);
    expect(sanitizeDigAuthor('constructor')).toBe(DIG_AUTHOR_LOCAL);
    expect(sanitizeDigAuthor('prototype')).toBe(DIG_AUTHOR_LOCAL);
    expect(sanitizeDigAuthor('  agent:mcp:scout-1\u0007  ')).toBe('agent:mcp:scout-1');
    expect(sanitizeDigAuthor('a'.repeat(120)).length).toBe(64);
    expect(sanitizeDigAuthorKind('agent')).toBe('agent');
    expect(sanitizeDigAuthorKind('human')).toBe('human');
    expect(sanitizeDigAuthorKind('other')).toBe('human');

    const spec = ringSpecFromName('dig-author-test', presets.small).spec;
    const ctx = sharedRingContext(spec);
    const h0 = heightAt(ctx, 2, 16, 16);
    const store = createVolumeStore(ctx);
    const log = new DigEditLog();

    const opA = {
      kind: 'dig' as const,
      centre: { ts0: 2, s: 16, u: 16, h: h0 - 0.5 },
      radiusM: 2.2,
      strength: 1,
    };
    const opB = {
      kind: 'dig' as const,
      centre: { ts0: 2, s: 17.5, u: 16, h: h0 - 0.5 },
      radiusM: 2.0,
      strength: 1,
    };
    const opA2 = {
      kind: 'fill' as const,
      centre: { ts0: 2, s: 19, u: 16, h: h0 + 0.5 },
      radiusM: 1.5,
      strength: 1,
      material: ctx.materialIds.rock,
    };

    const r1 = log.applyEdit(ctx, store, opA, 10, { author: 'griefer', authorKind: 'human' });
    const r2 = log.applyEdit(ctx, store, opB, 20, { author: 'agent:scout', authorKind: 'agent' });
    const r3 = log.applyEdit(ctx, store, opA2, 30, { author: 'griefer' });
    expect(r1.entry?.author).toBe('griefer');
    expect(r1.entry?.authorKind).toBe('human');
    expect(r2.entry?.author).toBe('agent:scout');
    expect(r2.entry?.authorKind).toBe('agent');
    expect(r3.entry?.author).toBe('griefer');

    expect(log.entriesByAuthor('griefer').map((e) => e.seq)).toEqual([1, 3]);
    expect(log.entriesByAuthor('agent:scout').map((e) => e.seq)).toEqual([2]);
    expect(log.entriesByAuthor('__proto__')).toEqual([]);

    const allEntries = [...log.entries];
    const rb = log.rollbackByAuthor(ctx, store, 'griefer');
    expect(rb.author).toBe('griefer');
    expect(rb.removedCount).toBe(2);
    expect(rb.removed.map((e) => e.seq)).toEqual([1, 3]);
    expect(rb.touched.length).toBeGreaterThan(0);
    expect(log.entries.map((e) => e.seq)).toEqual([2]);
    expect(log.entries[0]?.author).toBe('agent:scout');

    // Resulting store must match deterministic replay excluding 'griefer' byte-for-byte.
    const expectedStore = replayEdits(ctx, allEntries, { excludeAuthor: 'griefer' });
    const actualKeys = store.listEditedChunks();
    const expectedKeys = expectedStore.listEditedChunks();
    expect(actualKeys).toEqual(expectedKeys);
    for (const key of actualKeys) {
      expect(new Uint8Array(store.packChunk(key))).toEqual(
        new Uint8Array(expectedStore.packChunk(key)),
      );
    }

    // Undoing the remaining surviving edit restores pristine 0-byte volume cleanly.
    const undone = log.undoLastEdit(store);
    expect(undone?.entry.seq).toBe(2);
    expect(store.editedChunkCount).toBe(0);
  });

  it('rolls back a long task without losing overlapping human or same-drone edits', () => {
    const ctx = sharedRingContext(ringSpecFromName('dig-author-test', presets.small).spec);
    const store = createVolumeStore(ctx);
    const log = new DigEditLog();
    const author = 'agent:sidekick:owner:1';
    const centre = { ts0: 2, s: 16, u: 16, h: heightAt(ctx, 2, 16, 16) - 0.5 };
    const dig = { kind: 'dig' as const, centre, radiusM: 1.5 };
    const fill = { ...dig, kind: 'fill' as const, material: ctx.materialIds.rock };
    for (let i = 0; i < 130; i++) {
      log.applyEdit(ctx, store, i % 2 ? fill : dig, i, {
        author,
        authorKind: 'agent',
        taskId: 'a',
        opId: `a:${i}`,
      });
      if (i === 0)
        log.applyEdit(ctx, store, { ...fill, radiusM: 1 }, i, { author: 'human', taskId: 'a' });
    }
    log.applyEdit(ctx, store, dig, 130, { author, authorKind: 'agent', taskId: 'b', opId: 'b:0' });
    const kept = log.entries.filter((e) => e.author !== author || e.taskId !== 'a');
    expect(log.rollbackByTask(ctx, store, author, 'missing').removedCount).toBe(0);
    const result = log.rollbackByTask(ctx, store, author, 'a');
    expect(result.removedCount).toBe(130);
    expect(result.removed[0]?.opId).toBe('a:0');
    expect(log.entries.map((e) => [e.seq, e.taskId, e.opId])).toEqual([
      [2, 'a', undefined],
      [132, 'b', 'b:0'],
    ]);
    const expected = replayEdits(ctx, kept);
    expect(store.listEditedChunks()).toEqual(expected.listEditedChunks());
    for (const key of store.listEditedChunks()) {
      expect(new Uint8Array(store.packChunk(key))).toEqual(new Uint8Array(expected.packChunk(key)));
    }
    expect(log.rollbackByTask(ctx, store, author, 'a').touched).toEqual([]);
    expect(log.rollbackByTask(ctx, store, author, 'b').removedCount).toBe(1);
    expect(log.undoLastEdit(store)?.entry.author).toBe('human');
    expect(store.editedChunkCount).toBe(0);
  });

  it('uses actor reach instead of camera reach and syncs task rollback to the world', () => {
    const spec = ringSpecFromName('dig-author-world', presets.small).spec;
    const ctx = sharedRingContext(spec);
    const centre = { ts0: 2, s: 16, u: 16, h: heightAt(ctx, 2, 16, 16) - 0.5 };
    const far = { ...centre, u: 200 };
    const w = createWorld([DIGGING_FLAG]);
    setRing(w, spec, centre, [0, -0.5]);
    const op = { kind: 'dig' as const, centre, radiusM: 2 };
    for (const reachOrigin of [far, { ...centre, h: Number.NaN }]) {
      expect(applyDigOp(w, op, { reachOrigin }).reason).toBe('out-of-reach');
    }
    setRing(w, spec, far, [0, -0.5]);
    expect(applyDigOp(w, op).reason).toBe('out-of-reach');
    const opts = { author: 'agent:helper', authorKind: 'agent' as const, taskId: 'a', opId: 'a:1' };
    expect(applyDigOp(w, op, { ...opts, reachOrigin: centre }).entry).toMatchObject(opts);
    drainDirtyChunks(w);
    const rb = rollbackWorldDigByTask(w, opts.author, opts.taskId);
    expect(rb?.removedCount).toBe(1);
    expect(rb?.dirtyChunks.length).toBeGreaterThan(0);
    expect(getActiveDigVolume(w)).toBeNull();
  });

  it('reconciles a crossed player stroke once and preserves it across task rollback', () => {
    const spec = smallRing();
    const h = heightAt(sharedRingContext(spec), 2, 16, 16);
    const pos = { ts0: 2, s: 16, u: 16, h };
    const world = createWorld([DIGGING_FLAG, 'sidekick']);
    setRing(world, spec, pos, [0, 0]);
    const messages: unknown[] = [];
    const port = {
      postMessage(message: unknown) {
        messages.push(message);
      },
    } as MessagePort;
    const relay = new DiggingWorkerRelay();
    const drone = { kind: 'dig' as const, centre: pos, radiusM: 2, strength: 1 };
    const player = {
      ...drone,
      centre: { ...pos, s: 20, h: heightAt(sharedRingContext(spec), 2, 20, 16) },
    };
    applyDigOp(world, drone, { author: 'agent:helper', taskId: 'shaft', ignoreCadence: true });
    relay.sync(world, port, 'ring');
    relay.sync(world, port, 'ring');
    expect(messages).toMatchObject([{ command: 0, revision: 1, keep: 0, ops: [drone] }]);
    // The page didn't yet see revision 1 when the player dug.
    expect(
      applyDigOp(world, player, { ignoreCadence: true, reachOrigin: player.centre }).applied,
    ).toBe(true);
    relay.sync(world, port, 'ring', { type: 'applyOp', op: player, command: 1, revision: 0 });
    expect(messages[1]).toMatchObject({ command: 1, revision: 2, keep: 0, ops: [drone, player] });
    rollbackWorldDigByTask(world, 'agent:helper', 'shaft');
    relay.sync(world, port, 'ring');
    expect(messages[2]).toMatchObject({ command: 1, revision: 3, keep: 0, ops: [player] });
    undoWorldDig(world);
    relay.sync(world, port, 'ring', { type: 'undo', command: 2, revision: 3 });
    expect(messages).toHaveLength(3);
  });

  it('forwards author options through applyDigOp and supports rollbackWorldDigByAuthor', () => {
    const spec = ringSpecFromName('dig-author-world', presets.small).spec;
    const ctx = sharedRingContext(spec);
    const h0 = heightAt(ctx, 2, 16, 16);
    const w = createWorld([DIGGING_FLAG]);
    setRing(w, spec, { ts0: 2, s: 16, u: 16, h: h0 + 1.8 }, [0, -0.5]);

    const first = applyDigOp(
      w,
      { kind: 'dig', centre: { ts0: 2, s: 16, u: 16, h: h0 - 0.5 }, radiusM: 2.0 },
      { ignoreCadence: true, author: 'alice', authorKind: 'human' },
    );
    const second = applyDigOp(
      w,
      { kind: 'dig', centre: { ts0: 2, s: 18, u: 16, h: h0 - 0.5 }, radiusM: 2.0 },
      { ignoreCadence: true, author: 'agent:helper', authorKind: 'agent' },
    );
    expect(first.applied).toBe(true);
    expect(first.entry?.author).toBe('alice');
    expect(second.applied).toBe(true);
    expect(second.entry?.author).toBe('agent:helper');
    expect(second.entry?.authorKind).toBe('agent');
    drainDirtyChunks(w);

    const rb = rollbackWorldDigByAuthor(w, 'alice');
    expect(rb).not.toBeNull();
    expect(rb?.removedCount).toBe(1);
    expect(rb?.dirtyChunks.length).toBeGreaterThan(0);
    expect(getDiggingState(w).log.entries.map((e) => e.author)).toEqual(['agent:helper']);

    const rb2 = rollbackWorldDigByAuthor(w, 'agent:helper');
    expect(rb2?.removedCount).toBe(1);
    expect(getActiveDigVolume(w)).toBeNull();
  });

  it('keeps Walk players above solid foundation and recovers from pinched ceilings, undo-in-pit, and under-terrain embed (#5785)', () => {
    const spec = ringSpecFromName('rakar-heza', { ringClass: 'bishop' }).spec;
    const ctx = sharedRingContext(spec);
    const systems = discoverSystems();
    const world = makeDigWorld(spec, true);
    const spawn: RingPos = { ts0: 5, s: 32, u: 0, h: 0 };
    const startH = heightAt(ctx, spawn.ts0, spawn.s, spawn.u);
    setMode(world, 'walk');
    teleport(
      world,
      { ts0: spawn.ts0, s: spawn.s, u: spawn.u, h: startH + EYE_HEIGHT_M },
      [0, -0.7],
    );
    const input = emptyInputState();
    const consumed = { x: 0, y: 0 };
    for (let t = 0; t < 10; t++) stepWorld(world, systems, input, consumed, TICK_S);

    // 1. Dig directly beneath feet twice, settle cleanly inside the carved pit (must NOT snap to rim).
    const p0 = { ...world.view.pos };
    expect(
      applyDigOp(
        world,
        {
          kind: 'dig',
          centre: { ts0: p0.ts0, s: p0.s, u: p0.u, h: startH - 1.5 },
          radiusM: 2.5,
          strength: 1,
        },
        { ignoreCadence: true },
      ).applied,
    ).toBe(true);
    for (let t = 0; t < 60; t++) stepWorld(world, systems, input, consumed, TICK_S);
    const pitFootH = world.view.pos.h - EYE_HEIGHT_M;
    expect(pitFootH).toBeLessThan(startH - 1.5);
    expect(pitFootH).toBeGreaterThanOrEqual(foundationHeightAt(ctx, p0.ts0, p0.s, p0.u) - 0.05);

    // 2. Pinched low roof filled directly over the standing player's head: recovery lifts cleanly out
    //    of solid terrain on the very next tick instead of leaving the eye buried beneath terrain.
    const activeVol = must(getActiveDigVolume(world), 'active volume');
    expect(
      applyDigOp(
        world,
        {
          kind: 'fill',
          centre: { ts0: p0.ts0, s: p0.s, u: p0.u, h: pitFootH + 2.6 },
          radiusM: 2.0,
          material: ctx.materialIds.rock,
          strength: 1,
        },
        { ignoreCadence: true },
      ).applied,
    ).toBe(true);
    stepWorld(world, systems, input, consumed, TICK_S);
    const eyeSample: VolumeSample = { densityM: 0, material: 0 };
    const footSample: VolumeSample = { densityM: 0, material: 0 };
    const afterPinchPos = world.view.pos;
    sampleVolumeInto(
      ctx,
      activeVol.store,
      afterPinchPos.ts0,
      afterPinchPos.s,
      afterPinchPos.u,
      afterPinchPos.h,
      eyeSample,
    );
    sampleVolumeInto(
      ctx,
      activeVol.store,
      afterPinchPos.ts0,
      afterPinchPos.s,
      afterPinchPos.u,
      afterPinchPos.h - EYE_HEIGHT_M + 0.35,
      footSample,
    );
    expect(eyeSample.densityM).toBeLessThanOrEqual(0.05);
    expect(footSample.densityM).toBeLessThanOrEqual(0.05);

    // 3. Undo back to untouched terrain while player was below surface -> cleanly lifted above ground.
    expect(undoWorldDig(world)).not.toBeNull();
    for (let t = 0; t < 40; t++) stepWorld(world, systems, input, consumed, TICK_S);
    expect(world.view.pos.h - EYE_HEIGHT_M).toBeLessThan(startH - 1.5);
    expect(undoWorldDig(world)).not.toBeNull();
    expect(getActiveDigVolume(world)).toBeNull();
    stepWorld(world, systems, input, consumed, TICK_S);
    const recoveredFoot = world.view.pos.h - EYE_HEIGHT_M;
    const surfaceH = heightAt(ctx, world.view.pos.ts0, world.view.pos.s, world.view.pos.u);
    expect(recoveredFoot).toBeGreaterThanOrEqual(surfaceH - 0.1);
  });
});
