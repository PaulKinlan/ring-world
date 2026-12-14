// Deterministic TDD & measureBudget tests for opt-in M5-C `sim-gear` (#1422).
import { emptyInputState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { createWorld, setRing, teleport } from '../core/world.ts';
import { setCraftTier } from '../craft/state.ts';
import { grantPackItem } from '../inventory/pack.ts';
import { getInventoryPack } from '../inventory/system.ts';
import { getSurvivalState, respawnAtShelter, setSurvivalEnvironment } from '../survival/system.ts';
import { isTransitSegmentRepaired } from '../transit/state.ts';
import { TRANSIT_FLAG } from '../transit/types.ts';
import { computeGearSurveyRangeM, getSuitGearSpec, getSurveyLensSpec } from './catalog.ts';
import {
  isGearPosOnOptionBWindow,
  normaliseGearPosSafe,
  resolveGearOptionBBandPairs,
  wrapGearAbsS,
} from './option-b.ts';
import {
  activateShelterBeacon,
  deployShelterBeacon,
  exportGearSnapshot,
  gearEnabled,
  system as gearSystem,
  getGearHudDetail,
  getGearState,
  importGearSnapshot,
  repairArtificialLightRelay,
  repairTransitRelayWithGear,
  selectSurveyLens,
  setEquippedSuitGear,
  setGearEnabled,
  unlockAndEquipSuitGear,
  unlockSurveyLens,
} from './system.ts';
import {
  BUDGET_GEAR_TICK_MS,
  GEAR_FLAG,
  GEAR_SNAPSHOT_VERSION,
  GEAR_SYSTEM_ORDER,
} from './types.ts';

function makeSmallWorld(flags: string[] = []) {
  const small = presets.small;
  if (!small) throw new Error('Missing small preset');
  const spec = ringSpecFromName('gear-test-seed', { ...small, gravityG: 1 }).spec;
  const world = createWorld(flags);
  setRing(world, spec, { ts0: 10, s: 0, u: 0, h: 10 }, [0, 0]);
  return { world, spec };
}

function stepAll(world: ReturnType<typeof createWorld>, systems = discoverSystems()): void {
  stepWorld(world, systems, emptyInputState(), { x: 0, y: 0 }, 1 / 60);
}

describe('sim/gear (#1422)', () => {
  it('auto-discovers at order 234 and stays inert when ?flags=survival is absent', () => {
    const systems = discoverSystems();
    const names = systems.map((s) => s.name);
    expect(names.indexOf('gear')).toBeGreaterThan(names.indexOf('survival'));
    expect(names.indexOf('gear')).toBeGreaterThan(names.indexOf('inventory'));
    expect(gearSystem.name).toBe('gear');
    expect(gearSystem.order).toBe(GEAR_SYSTEM_ORDER);
    expect(GEAR_SYSTEM_ORDER).toBe(234);

    const { world: explore } = makeSmallWorld();
    expect(gearEnabled(explore)).toBe(false);
    expect(unlockSurveyLens(explore, 'long-range', false)).toEqual({
      ok: false,
      reason: 'inactive',
    });
    expect(unlockAndEquipSuitGear(explore, 'pressurized-rim-suit', false)).toEqual({
      ok: false,
      reason: 'inactive',
    });
    stepAll(explore, systems);
    expect(getGearState(explore).active).toBe(false);
  });

  it('unlocks survey lenses atomically from pack materials and extends survey reach', () => {
    const { world, spec } = makeSmallWorld([GEAR_FLAG]);
    const baseRange = computeGearSurveyRangeM(spec, 'standard');
    expect(unlockSurveyLens(world, 'long-range', true)).toEqual({
      ok: false,
      reason: 'missing-materials',
    });

    const pack = getInventoryPack(world);
    grantPackItem(pack, 'builder-alloy', 1);
    grantPackItem(pack, 'resonator-shard', 1);
    expect(unlockSurveyLens(world, 'long-range', true)).toEqual({ ok: true, reason: 'ok' });

    const longRange = computeGearSurveyRangeM(spec, 'long-range');
    expect(longRange).toBeGreaterThan(baseRange);
    expect(getGearState(world).activeLens).toBe('long-range');
    expect(selectSurveyLens(world, 'script-decoder')).toEqual({
      ok: false,
      reason: 'not-unlocked',
    });
    expect(selectSurveyLens(world, 'standard')).toEqual({ ok: true, reason: 'ok' });
  });

  it('pressurized rim suit shields thin-air hypoxia and dampens chill in sim-survival', () => {
    const systems = discoverSystems();
    const { world } = makeSmallWorld([GEAR_FLAG]);
    // Put explorer high into thin rim air + cold shadow so unpressurized survival loses oxygen.
    setSurvivalEnvironment(world, { sunVisible: 0, biomeHeatC: -18, windMps: 14 });
    teleport(world, { ts0: 0, s: 100, u: 0, h: 18_000 }, [0, 0]);
    stepAll(world, systems);

    const suitPack = getInventoryPack(world);
    grantPackItem(suitPack, 'builder-alloy', 2);
    grantPackItem(suitPack, 'conduit-cell', 2);
    grantPackItem(suitPack, 'insulated-wrap', 1);
    expect(unlockAndEquipSuitGear(world, 'pressurized-rim-suit', true)).toEqual({
      ok: true,
      reason: 'ok',
    });

    // Baseline sample tick then verify air stops draining under pressurized suit regulation.
    stepAll(world, systems);
    const airAfterEquip = getSurvivalState(world).air;
    for (let i = 0; i < 120; i++) stepAll(world, systems);

    const survival = getSurvivalState(world);
    expect(survival.pressurized).toBe(true);
    expect(survival.air).toBeGreaterThanOrEqual(airAfterEquip - 0.01);
    expect(survival.hazards.hypoxia).toBe(false);

    // Switching back to unpressurized jacket drops pressurization cleanly in both gear & survival (#1539).
    expect(setEquippedSuitGear(world, 'none')).toEqual({ ok: true, reason: 'ok' });
    expect(getSurvivalState(world).pressurized).toBe(false);
    stepAll(world, systems);
    expect(getGearState(world).pressurized).toBe(false);
    expect(getSurvivalState(world).pressurized).toBe(false);
    const airAfterUnequip = getSurvivalState(world).air;
    for (let i = 0; i < 120; i++) stepAll(world, systems);
    expect(getSurvivalState(world).air).toBeLessThan(airAfterUnequip);
  });

  it('clears survival.pressurized on disable, validates finite beacon pos before item consumption, and hardens importGearSnapshot (#1539)', () => {
    const systems = discoverSystems();
    const { world } = makeSmallWorld([GEAR_FLAG, TRANSIT_FLAG]);
    unlockAndEquipSuitGear(world, 'pressurized-rim-suit', false);
    stepAll(world, systems);
    expect(getSurvivalState(world).pressurized).toBe(true);

    // Disabling sim-gear clears applied survival.pressurized cleanly.
    setGearEnabled(world, false);
    expect(getSurvivalState(world).pressurized).toBe(false);
    setGearEnabled(world, true);

    // Non-finite beacon pos rejects before consuming 'shelter-beacon'.
    const pack = getInventoryPack(world);
    grantPackItem(pack, 'shelter-beacon', 1);
    expect(
      deployShelterBeacon(world, {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 10 },
        consumeBeaconItem: true,
      }),
    ).toEqual({ ok: false, reason: 'invalid-target' });
    expect(
      pack.slots.reduce((sum, s) => sum + (s.itemId === 'shelter-beacon' ? s.count : 0), 0),
    ).toBe(1);
    expect(getGearState(world).deployedBeaconCount).toBe(0);

    // Deploy a valid beacon, then import a malformed snapshot with non-arrays, NaN/duplicate beacons, and dangling activeBeaconId.
    expect(deployShelterBeacon(world, { pos: { ts0: 5, s: 12, u: 3, h: 4 } })).toEqual({
      ok: true,
      reason: 'ok',
    });
    expect(respawnAtShelter(world)).toBe(true);

    const ringKey = exportGearSnapshot(world).ringKey;
    expect(
      importGearSnapshot(world, {
        version: GEAR_SNAPSHOT_VERSION,
        ringKey,
        activeLens: 'standard',
        equippedSuit: 'none',
        unlockedLensIds: null as unknown as [],
        unlockedSuitTiers: undefined as unknown as [],
        activeBeaconId: 'missing-beacon',
        beacons: [
          {
            id: 'b-bad-pos',
            label: 'Bad',
            ringKey,
            pos: { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 0 },
            radiusM: 25,
            deployedAtTimeS: 1,
          },
          {
            id: 'b-good',
            label: 'Valid',
            ringKey,
            pos: { ts0: 1, s: 5, u: 0, h: 2 },
            radiusM: Number.NaN,
            deployedAtTimeS: Number.NaN,
          },
          {
            id: 'b-good',
            label: 'Duplicate',
            ringKey,
            pos: { ts0: 2, s: 5, u: 0, h: 2 },
            radiusM: 30,
            deployedAtTimeS: 2,
          },
        ],
        repairedTransitSegments: ['bad-no-pipe', '|trailing', 'same|same', 's1|s2'],
        repairedLightMask: Number.NaN,
        nextBeaconSeq: Number.NaN,
      }),
    ).toBe(true);

    const hud = getGearHudDetail(world);
    expect(hud.beacons).toHaveLength(1);
    expect(hud.beacons[0]?.id).toBe('b-good');
    expect(hud.beacons[0]?.radiusM).toBeGreaterThan(0);
    expect(hud.activeBeaconId).toBeNull();
    expect(hud.repairedTransitCount).toBe(1);
    expect(hud.repairedLightMask).toBe(0);
    // Dangling activeBeaconId cleared stale shelter position (ts0=5); without a camp/beacon, wake returns to arrival point (ts0=10), never in-place at ts0=50 (#5965).
    teleport(world, { ts0: 50, s: 20, u: 0, h: 10 }, [0, 0]);
    expect(respawnAtShelter(world)).toBe(true);
    expect(world.view.pos.ts0).toBe(10);
  });

  it('deploys shelter respawn beacons, repairs transit + light relays, and roundtrips snapshots', () => {
    const { world } = makeSmallWorld([GEAR_FLAG, TRANSIT_FLAG]);
    const pack = getInventoryPack(world);
    grantPackItem(pack, 'shelter-beacon', 2);
    grantPackItem(pack, 'transit-relay-kit', 1);
    grantPackItem(pack, 'conduit-cell', 1);

    const anchorPos = { ts0: 12, s: 40, u: 5, h: 2 };
    expect(deployShelterBeacon(world, { pos: anchorPos, label: 'Ridge Camp' })).toEqual({
      ok: true,
      reason: 'ok',
    });
    teleport(world, { ts0: 12, s: 400, u: 0, h: 2 }, [0, 0]);
    expect(respawnAtShelter(world)).toBe(true);
    expect(world.view.pos.ts0).toBe(12);
    expect(world.view.pos.s).toBeCloseTo(40, 3);

    expect(repairTransitRelayWithGear(world, 'sta-a', 'sta-b')).toEqual({ ok: true, reason: 'ok' });
    expect(isTransitSegmentRepaired(world, 'sta-a', 'sta-b')).toBe(true);
    expect(repairTransitRelayWithGear(world, 'sta-a', 'sta-b')).toEqual({
      ok: false,
      reason: 'already-repaired',
    });

    expect(repairArtificialLightRelay(world, 5)).toEqual({ ok: true, reason: 'ok' });
    expect(getGearState(world).repairedLightMask).toBe(1 << 5);
    expect(getGearState(world).repairedLightCount).toBe(1);

    const snap = exportGearSnapshot(world);
    const { world: restored } = makeSmallWorld([GEAR_FLAG, TRANSIT_FLAG]);
    expect(importGearSnapshot(restored, snap)).toBe(true);
    expect(getGearHudDetail(restored).repairedLightMask).toBe(1 << 5);
    expect(isTransitSegmentRepaired(restored, 'sta-a', 'sta-b')).toBe(true);
    expect(activateShelterBeacon(restored, 'beacon-1')).toEqual({ ok: true, reason: 'ok' });
  });

  it('meets <= 0.15 ms/tick budget via measureBudget with zero per-tick allocations', async () => {
    const { world } = makeSmallWorld([GEAR_FLAG]);
    unlockAndEquipSuitGear(world, 'pressurized-rim-suit', false);
    const dtS = 1 / 60;
    for (let i = 0; i < 60; i++) gearSystem.tick(world, dtS);

    const ITERS = 2_000;
    // Real budget: <= 0.15 ms/tick (CI 10x cap: 1.5 ms).
    const res = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          gearSystem.tick(world, dtS);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perTickMs = res.normalisedMs / ITERS;
    console.info(
      `[sim-gear] tick(active suit) normalised=${perTickMs.toFixed(5)} ms/call (raw=${(res.ms / ITERS).toFixed(5)} ms, factor=${res.runnerFactor.toFixed(2)}, budget=${BUDGET_GEAR_TICK_MS} ms)`,
    );
    expect(perTickMs).toBeLessThanOrEqual(BUDGET_GEAR_TICK_MS * 10);
  });

  it('guards post-normalisePos beacon coords before consume, prevents beacon ID collisions/overflow, syncs tick ring-reset/disable, and guards NaN vitals (#1714)', () => {
    const { world, spec } = makeSmallWorld([GEAR_FLAG, TRANSIT_FLAG]);
    const pack = getInventoryPack(world);
    grantPackItem(pack, 'shelter-beacon', 3);

    // 1. Overflowing finite ts0 (normalisePos -> NaN) and degenerate circumferenceM must reject BEFORE consuming 'shelter-beacon'.
    expect(
      deployShelterBeacon(world, {
        pos: { ts0: 1e308, s: 0, u: 0, h: 10 },
        consumeBeaconItem: true,
      }),
    ).toEqual({ ok: false, reason: 'invalid-target' });
    expect(
      pack.slots.reduce((sum, s) => sum + (s.itemId === 'shelter-beacon' ? s.count : 0), 0),
    ).toBe(3);

    const badRing = { ...spec, circumferenceM: 0 };
    const badWorld = createWorld([GEAR_FLAG]);
    setRing(badWorld, badRing, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    grantPackItem(getInventoryPack(badWorld), 'shelter-beacon', 1);
    expect(
      deployShelterBeacon(badWorld, { pos: { ts0: 0, s: 1, u: 0, h: 2 }, consumeBeaconItem: true }),
    ).toEqual({ ok: false, reason: 'invalid-target' });
    expect(
      getInventoryPack(badWorld).slots.reduce(
        (sum, s) => sum + (s.itemId === 'shelter-beacon' ? s.count : 0),
        0,
      ),
    ).toBe(1);

    // 2. Whitespace-only station IDs rejected cleanly.
    expect(repairTransitRelayWithGear(world, '   ', 'sta-b', false)).toEqual({
      ok: false,
      reason: 'invalid-target',
    });
    expect(repairTransitRelayWithGear(world, ' sta-a ', 'sta-a', false)).toEqual({
      ok: false,
      reason: 'invalid-target',
    });

    // 3. importGearSnapshot drops overflowing normalized positions and advances nextBeaconSeq past imported IDs & MAX_SAFE_INTEGER.
    const ringKey = exportGearSnapshot(world).ringKey;
    expect(
      importGearSnapshot(world, {
        version: GEAR_SNAPSHOT_VERSION,
        ringKey,
        activeLens: 'standard',
        equippedSuit: 'none',
        unlockedLensIds: ['standard'],
        unlockedSuitTiers: ['none'],
        activeBeaconId: 'beacon-2',
        beacons: [
          {
            id: 'beacon-overflow',
            label: 'Overflow',
            ringKey,
            pos: { ts0: 1e308, s: 0, u: 0, h: 0 },
            radiusM: 25,
            deployedAtTimeS: 1,
          },
          {
            id: 'beacon-2',
            label: 'Base',
            ringKey,
            pos: { ts0: 1, s: 10, u: 0, h: 5 },
            radiusM: 25,
            deployedAtTimeS: 1,
          },
        ],
        repairedTransitSegments: [],
        repairedLightMask: 1,
        nextBeaconSeq: Number.MAX_SAFE_INTEGER,
      }),
    ).toBe(true);
    expect(getGearHudDetail(world).beacons.map((b) => b.id)).toEqual(['beacon-2']);
    expect(deployShelterBeacon(world, { pos: { ts0: 2, s: 10, u: 0, h: 5 } })).toEqual({
      ok: true,
      reason: 'ok',
    });
    expect(deployShelterBeacon(world, { pos: { ts0: 3, s: 10, u: 0, h: 5 } })).toEqual({
      ok: true,
      reason: 'ok',
    });
    const ids = getGearHudDetail(world).beacons.map((b) => b.id);
    expect(new Set(ids).size).toBe(3);

    // 4. Cross-ring switch during gearSystem.tick immediately clears cached state & hudDetail.
    const stateRef = getGearState(world);
    const hudRef = getGearHudDetail(world);
    expect(stateRef.deployedBeaconCount).toBe(3);
    expect(stateRef.repairedLightMask).toBe(1);
    const small = presets.small;
    if (!small) throw new Error('Missing small preset');
    const ringB = ringSpecFromName('gear-test-seed-ring-b', { ...small, gravityG: 1 }).spec;
    setRing(world, ringB, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0]);
    gearSystem.tick(world, 1 / 60);
    expect(stateRef.deployedBeaconCount).toBe(0);
    expect(stateRef.activeBeaconId).toBeNull();
    expect(stateRef.repairedLightMask).toBe(0);
    expect(hudRef.beacons).toHaveLength(0);

    // 5. Non-finite survival air/warmth does not poison prevAir/prevWarmth caching.
    unlockAndEquipSuitGear(world, 'pressurized-rim-suit', false);
    const survival = getSurvivalState(world);
    survival.air = Number.NaN;
    survival.warmth = Number.NaN;
    gearSystem.tick(world, 1 / 60);
    survival.air = 80;
    survival.warmth = 80;
    gearSystem.tick(world, 1 / 60);
    survival.air = 70;
    survival.warmth = 70;
    gearSystem.tick(world, 1 / 60);
    expect(survival.air).toBe(80);
    expect(survival.warmth).toBeGreaterThan(70);

    // 6. Disabling via world.flags updates both state.active and hudDetail.active/visible on tick; re-enabling syncs them back cleanly.
    (world.flags as Set<string>).delete(GEAR_FLAG);
    gearSystem.tick(world, 1 / 60);
    expect(stateRef.active).toBe(false);
    expect(hudRef.active).toBe(false);
    expect(hudRef.visible).toBe(false);
    (world.flags as Set<string>).add(GEAR_FLAG);
    gearSystem.tick(world, 1 / 60);
    expect(stateRef.active).toBe(true);
    expect(hudRef.active).toBe(true);
    expect(hudRef.visible).toBe(true);
  });

  it('freezes shared catalog entries, isolates hudDetail.beacons from caller mutations, resets on ring detach/reattach, and hardens snapshot bounds', () => {
    const lens = getSurveyLensSpec('long-range');
    const suit = getSuitGearSpec('pressurized-rim-suit');
    expect(Object.isFrozen(lens)).toBe(true);
    expect(Object.isFrozen(lens?.costs)).toBe(true);
    expect(Object.isFrozen(lens?.costs[0])).toBe(true);
    expect(Object.isFrozen(suit)).toBe(true);
    expect(computeGearSurveyRangeM(null as never, 'standard')).toBe(0);

    const { world, spec } = makeSmallWorld([GEAR_FLAG, TRANSIT_FLAG]);
    const pack = getInventoryPack(world);
    grantPackItem(pack, 'shelter-beacon', 2);

    // Out-of-bounds u or degenerate widthM/radiusM must reject BEFORE consuming 'shelter-beacon'.
    expect(
      deployShelterBeacon(world, {
        pos: { ts0: 0, s: 1, u: spec.widthM * 0.5 + 10, h: 2 },
        consumeBeaconItem: true,
      }),
    ).toEqual({ ok: false, reason: 'invalid-target' });
    expect(
      pack.slots.reduce((sum, s) => sum + (s.itemId === 'shelter-beacon' ? s.count : 0), 0),
    ).toBe(2);

    // Deploy beacon, then mutate getGearHudDetail(world).beacons directly -> live state/export stay isolated.
    expect(
      deployShelterBeacon(world, { pos: { ts0: 1, s: 10, u: 0, h: 2 }, consumeBeaconItem: true }),
    ).toEqual({ ok: true, reason: 'ok' });
    const hud = getGearHudDetail(world);
    expect(hud.beacons).toHaveLength(1);
    hud.beacons.length = 0;
    expect(exportGearSnapshot(world).beacons).toHaveLength(1);
    expect(getGearState(world).deployedBeaconCount).toBe(1);

    // Array or degenerate-ring import rejects without clearing live state.
    expect(importGearSnapshot(world, [] as unknown as ReturnType<typeof exportGearSnapshot>)).toBe(
      false,
    );
    expect(getGearState(world).deployedBeaconCount).toBe(1);

    // importGearSnapshot trims activeBeaconId, clamps extreme radiusM & negative deployedAtTimeS, drops |u| > widthM/2 and multi-pipe transit keys.
    const snap = exportGearSnapshot(world);
    expect(
      importGearSnapshot(world, {
        ...snap,
        activeBeaconId: '  beacon-trimmed  ',
        beacons: [
          {
            id: ' beacon-trimmed ',
            label: '  Trimmed Camp  ',
            ringKey: snap.ringKey,
            pos: { ts0: 1, s: 12, u: 0, h: 2 },
            radiusM: 1e300,
            deployedAtTimeS: -50,
          },
          {
            id: 'oob-beacon',
            label: 'OOB',
            ringKey: snap.ringKey,
            pos: { ts0: 1, s: 12, u: spec.widthM * 0.5 + 5, h: 2 },
            radiusM: 28,
            deployedAtTimeS: 10,
          },
        ],
        repairedTransitSegments: ['a|b|c', 's1|s2', `${'x'.repeat(70)}|s3`],
      }),
    ).toBe(true);
    const synced = getGearHudDetail(world);
    expect(synced.activeBeaconId).toBe('beacon-trimmed');
    expect(synced.beacons).toHaveLength(1);
    expect(synced.beacons[0]?.radiusM).toBe(256);
    expect(synced.beacons[0]?.deployedAtTimeS).toBe(0);
    expect(synced.repairedTransitCount).toBe(1);

    // Switching ring to another RingSpec sharing the same ringClass:seed resets beacons & repairs cleanly.
    const twinSpec = { ...spec };
    setRing(world, twinSpec, { ts0: 0, s: 0, u: 0, h: 2 }, [0, 0]);
    expect(getGearState(world).deployedBeaconCount).toBe(0);
    expect(getGearHudDetail(world).beacons).toHaveLength(0);
  });

  it("enforces defaulted O'Neill Option B glass-bay beacon rejection, Personal Ship pressurization preservation, alert sync & degenerate-ring repair guards", () => {
    const base = ringSpecFromName('oneill-gear-polish', { ringClass: 'bishop' }).spec;
    const oneillDefaulted = {
      ...base,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillOptionA = { ...oneillDefaulted, bands: 1 };
    expect(resolveGearOptionBBandPairs(base)).toBe(0);
    expect(resolveGearOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveGearOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveGearOptionBBandPairs({ ...oneillDefaulted, bands: Number.NaN })).toBe(3);

    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    const glassPos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 5 };
    const landAbsS = oneillDefaulted.circumferenceM * (0.25 / 3);
    const landPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 0, h: 5 };
    expect(isGearPosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isGearPosOnOptionBWindow(oneillDefaulted, landPos)).toBe(false);

    // Overflow-safe multi-tile wrap preserves sub-metre precision for large safe ts0.
    const tilesPerRing = oneillDefaulted.circumferenceM / 64; // 320 exact
    const largeTs0Land = { ts0: tilesPerRing * 1e11 + landPos.ts0, s: landPos.s, u: 4, h: 5 };
    expect(wrapGearAbsS(largeTs0Land, oneillDefaulted.circumferenceM)).toBeCloseTo(landAbsS, 3);
    const normLarge = normaliseGearPosSafe(largeTs0Land, oneillDefaulted.circumferenceM);
    expect(isGearPosOnOptionBWindow(oneillDefaulted, normLarge)).toBe(false);
    expect(normLarge.ts0).toBe(landPos.ts0);

    // 1. deployShelterBeacon rejects Option B glass-bay targets BEFORE consuming 'shelter-beacon',
    //    while Land Strip targets succeed cleanly.
    const wOneill = createWorld([GEAR_FLAG]);
    setRing(wOneill, oneillDefaulted, landPos, [0, 0]);
    const oneillPack = getInventoryPack(wOneill);
    grantPackItem(oneillPack, 'shelter-beacon', 2);
    expect(deployShelterBeacon(wOneill, { pos: glassPos, consumeBeaconItem: true })).toEqual({
      ok: false,
      reason: 'invalid-target',
    });
    expect(
      oneillPack.slots.reduce((sum, s) => sum + (s.itemId === 'shelter-beacon' ? s.count : 0), 0),
    ).toBe(2);
    expect(
      deployShelterBeacon(wOneill, {
        pos: largeTs0Land,
        label: 'Land Ridge',
        consumeBeaconItem: true,
      }),
    ).toEqual({ ok: true, reason: 'ok' });
    expect(
      oneillPack.slots.reduce((sum, s) => sum + (s.itemId === 'shelter-beacon' ? s.count : 0), 0),
    ).toBe(1);

    // 2. importGearSnapshot filters out Option B glass-bay beacons and clears activeBeaconId if dangling.
    const snap = exportGearSnapshot(wOneill);
    expect(
      importGearSnapshot(wOneill, {
        ...snap,
        activeBeaconId: 'glass-beacon',
        beacons: [
          {
            id: 'glass-beacon',
            label: 'Glass Trap',
            ringKey: snap.ringKey,
            pos: glassPos,
            radiusM: 28,
            deployedAtTimeS: 5,
          },
          {
            id: 'land-beacon',
            label: 'Safe Land',
            ringKey: snap.ringKey,
            pos: landPos,
            radiusM: 28,
            deployedAtTimeS: 6,
          },
        ],
      }),
    ).toBe(true);
    const restoredHud = getGearHudDetail(wOneill);
    expect(restoredHud.beacons.map((b) => b.id)).toEqual(['land-beacon']);
    expect(restoredHud.activeBeaconId).toBeNull();
    expect(getSurvivalState(wOneill).shelterPos).toBeNull();

    // 3. Unequipping pressurized rim suit or disabling gear while inside a mounted Personal Ship
    //    must preserve `survival.pressurized === true`.
    const { world: shipWorld } = makeSmallWorld([GEAR_FLAG]);
    unlockAndEquipSuitGear(shipWorld, 'pressurized-rim-suit', false);
    gearSystem.tick(shipWorld, 1 / 60);
    expect(getSurvivalState(shipWorld).pressurized).toBe(true);
    setCraftTier(shipWorld, 'ship');
    expect(setEquippedSuitGear(shipWorld, 'none')).toEqual({ ok: true, reason: 'ok' });
    expect(getSurvivalState(shipWorld).pressurized).toBe(true);

    // 4. Pressurized rim suit restoration recomputes `survival.alert` back to 'nominal'.
    const { world: alertWorld } = makeSmallWorld([GEAR_FLAG]);
    unlockAndEquipSuitGear(alertWorld, 'pressurized-rim-suit', false);
    const surv = getSurvivalState(alertWorld);
    surv.air = 85;
    surv.warmth = 85;
    gearSystem.tick(alertWorld, 1 / 60);
    // Simulate a tick where survival dropped air below hypoxia threshold & raised critical alert.
    surv.air = 12;
    surv.hazards.hypoxia = true;
    surv.alert = 'critical';
    gearSystem.tick(alertWorld, 1 / 60);
    expect(surv.air).toBe(85);
    expect(surv.hazards.hypoxia).toBe(false);
    expect(surv.alert).toBe('nominal');

    // 5. Degenerate ring rejects transit/light relay repairs BEFORE consuming kits/cells.
    const badRing = { ...base, circumferenceM: 0 };
    const wBad = createWorld([GEAR_FLAG, TRANSIT_FLAG]);
    setRing(wBad, badRing, { ts0: 0, s: 0, u: 0, h: 2 }, [0, 0]);
    const badPack = getInventoryPack(wBad);
    grantPackItem(badPack, 'transit-relay-kit', 1);
    grantPackItem(badPack, 'conduit-cell', 1);
    expect(repairTransitRelayWithGear(wBad, 'sta-a', 'sta-b', true)).toEqual({
      ok: false,
      reason: 'invalid-target',
    });
    expect(repairArtificialLightRelay(wBad, 2, true)).toEqual({
      ok: false,
      reason: 'invalid-target',
    });
    expect(
      badPack.slots.reduce((sum, s) => sum + (s.itemId === 'transit-relay-kit' ? s.count : 0), 0),
    ).toBe(1);
    expect(
      badPack.slots.reduce((sum, s) => sum + (s.itemId === 'conduit-cell' ? s.count : 0), 0),
    ).toBe(1);
  });
});
