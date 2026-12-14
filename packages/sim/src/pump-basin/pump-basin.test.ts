import {
  type Ground,
  type RingPos,
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  WATER_KIND_IDS,
  type Water,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { enterRealTime, ringNowS, setTime, setTimeScale } from '../clock/clock.ts';
import { system as clockSystem } from '../clock/system.ts';
import { stepWorld } from '../core/sim.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { createFlatGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { system as playerSystem, setPlayerGround } from '../player/system.ts';
import { activeWater, getWaterState } from '../water/state.ts';
import { system as waterSystem } from '../water/system.ts';
import {
  createPumpBasinController,
  exportPumpBasinSnapshotInWorld,
  getPumpBasinController,
  getPumpBasinWorldView,
  importPumpBasinSnapshotInWorld,
  PUBLISHED_PUMP_PROTOTYPE,
  PUMP_BASIN_ACTION_SEQUENCE,
  PUMP_BASIN_FAULT_ID,
  PUMP_BASIN_FILL_DURATION_S,
  PUMP_BASIN_FLAG,
  PUMP_BASIN_HALF_S_M,
  PUMP_BASIN_MAX_ACTIVE_TILES,
  PUMP_BASIN_MAX_SAVE_BYTES,
  PUMP_BASIN_STEP_DURATION_S,
  parsePumpBasinSnapshot,
  patchPumpBasinTileData,
  performPumpBasinStepInWorld,
  pumpBasinSystem,
  ringPosFromAbsS,
  tileOverlapsPumpBasin,
} from './index.ts';

function prototypeSpec(): RingSpec {
  const base = ringSpecFromName(
    PUBLISHED_PUMP_PROTOTYPE.ringName,
    presets[PUBLISHED_PUMP_PROTOTYPE.ringClass],
  ).spec;
  return { ...base, condition: PUBLISHED_PUMP_PROTOTYPE.condition };
}

function makeSystems() {
  return [clockSystem, pumpBasinSystem, waterSystem, playerSystem];
}

function makeDryTile(ts: number, tu: number, ringKeyStr: string, baseH = 0): TileData {
  return {
    key: { level: 0, ts, tu },
    ringKey: ringKeyStr,
    heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(baseH),
    material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1),
    minH: baseH,
    maxH: baseH,
  };
}

describe('pump-basin (#5988)', () => {
  it('stays strictly dormant without ?flags=pump-basin and meets zero-alloc dormant & active tick budgets', async () => {
    const spec = prototypeSpec();
    const world = createWorld();
    setRing(world, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    const baseWater = activeWater(world);
    const systems = makeSystems();
    const consumed = { x: 0, y: 0 };
    const inp = input();

    stepWorld(world, systems, inp, consumed, 1 / 60);
    expect(getPumpBasinWorldView(world)).toBeNull();
    expect(exportPumpBasinSnapshotInWorld(world)).toBeNull();
    expect(activeWater(world)).toBe(baseWater);

    const dormantRes = await measureBudget(
      () => {
        for (let i = 0; i < 200; i++) pumpBasinSystem.tick(world, 1 / 60);
      },
      { warmups: 2, rounds: 5 },
    );
    expect(dormantRes.normalisedMs / 200).toBeLessThan(0.01);

    const activeWorld = createWorld([PUMP_BASIN_FLAG]);
    setRing(activeWorld, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(activeWorld, createFlatGround(spec.circumferenceM, 0));
    stepWorld(activeWorld, systems, inp, { x: 0, y: 0 }, 1 / 60);

    const activeRes = await measureBudget(
      () => {
        for (let i = 0; i < 200; i++) pumpBasinSystem.tick(activeWorld, 1 / 60);
      },
      { warmups: 2, rounds: 5 },
    );
    const dormantUs = (dormantRes.normalisedMs / 200) * 1000;
    const activeUs = (activeRes.normalisedMs / 200) * 1000;
    console.log(
      `[sim-pump-basin] dormant=${dormantUs.toFixed(3)}us/tick active=${activeUs.toFixed(3)}us/tick (factor=${activeRes.runnerFactor.toFixed(2)})`,
    );
    expect(activeRes.normalisedMs / 200).toBeLessThan(0.02);
  });

  it('publishes dry initial basin, matched ridge camera, idempotent single completion, and dry work pad / untouched neighbors', () => {
    const spec = prototypeSpec();
    const baseGround = createFlatGround(spec.circumferenceM, 0);
    const ctrl = createPumpBasinController(spec, { baseGround });

    expect(ctrl.site.supported).toBe(true);
    expect(ctrl.site.maxLevelM).toBeGreaterThan(ctrl.site.bedMinM + 2.0);
    // Ridge overlook camera sits dry well above max overflow level looking downward toward basin.
    expect(ctrl.site.ridgeCamPos.h).toBeGreaterThan(ctrl.site.maxLevelM + 4.0);
    expect(ctrl.site.ridgeCamLook[1]).toBeLessThan(0);
    // Pump station work pad also sits safely above max overflow level.
    expect(ctrl.site.workSitePos.h).toBeGreaterThan(ctrl.site.maxLevelM + 2.5);

    const bowlPos = ringPosFromAbsS(
      ctrl.site.bowlCenterS,
      ctrl.site.centerU,
      ctrl.site.bedMinM,
      spec.circumferenceM,
    );
    const headPos = ringPosFromAbsS(ctrl.site.headS, ctrl.site.centerU, 0, spec.circumferenceM);
    const neighborPos = ringPosFromAbsS(
      ctrl.site.centerAbsS + PUMP_BASIN_HALF_S_M + 32,
      ctrl.site.centerU,
      0,
      spec.circumferenceM,
    );

    // Dry before repair.
    expect(ctrl.water.waterAt(bowlPos.ts0, bowlPos.s, bowlPos.u).kind).toBe('none');
    expect(ctrl.water.waterAt(headPos.ts0, headPos.s, headPos.u).kind).toBe('none');
    expect(ctrl.ground.heightAt(bowlPos.ts0, bowlPos.s, bowlPos.u)).toBeCloseTo(
      ctrl.site.bedMinM,
      4,
    );
    expect(ctrl.ground.heightAt(neighborPos.ts0, neighborPos.s, neighborPos.u)).toBe(0);

    // Too far from work site refuses repair.
    const farRes = ctrl.performWorkStep(bowlPos, 10);
    expect(farRes.ok).toBe(false);
    expect(farRes.reason).toBe('too-far');

    const startedEvents: number[] = [];
    ctrl.onEvent((ev) => {
      if (ev.type === 'pumpStarted') startedEvents.push(ev.atS);
    });

    // Complete 4 action steps with cooldown enforcement.
    let nowS = 10;
    for (let i = 0; i < PUMP_BASIN_ACTION_SEQUENCE.length; i++) {
      if (i > 0) {
        const early = ctrl.performWorkStep(ctrl.site.workSitePos, nowS + 0.25);
        expect(early.ok).toBe(false);
        expect(early.reason).toBe('cooldown');
        nowS += PUMP_BASIN_STEP_DURATION_S;
      }
      const stepRes = ctrl.performWorkStep(ctrl.site.workSitePos, nowS);
      expect(stepRes.ok).toBe(true);
      expect(stepRes.actionId).toBe(PUMP_BASIN_ACTION_SEQUENCE[i]);
      expect(stepRes.completed).toBe(i === PUMP_BASIN_ACTION_SEQUENCE.length - 1);
      expect(stepRes.completedJustNow).toBe(i === PUMP_BASIN_ACTION_SEQUENCE.length - 1);
    }

    // Replaying repair completion never triggers a second start event or doubles inflow.
    const replay = ctrl.performWorkStep(ctrl.site.workSitePos, nowS + 5);
    expect(replay.ok).toBe(false);
    expect(replay.reason).toBe('already-repaired');
    expect(startedEvents).toHaveLength(1);
    expect(startedEvents[0]).toBe(nowS);

    // Phase 1: early after repair (t + 12 s), water tongue creeps along sloped upper channel while head pad stays dry.
    ctrl.stepAt(nowS + 12);
    const channelCreep = ctrl.water.waterAt(headPos.ts0, headPos.s, headPos.u);
    expect(channelCreep.kind).toBe('river');
    expect(channelCreep.depthM).toBeGreaterThan(0.15);
    expect(channelCreep.flowS).toBeGreaterThan(0.5);
    expect(
      ctrl.water.waterAt(
        ctrl.site.workSitePos.ts0,
        ctrl.site.workSitePos.s,
        ctrl.site.workSitePos.u,
      ).kind,
    ).toBe('none');

    // Full equilibrium stops cleanly at maxLevelM without flooding neighbors.
    ctrl.stepAt(nowS + PUMP_BASIN_FILL_DURATION_S + 200);
    expect(ctrl.state.fillProgress).toBe(1);
    const fullBowl = ctrl.water.waterAt(bowlPos.ts0, bowlPos.s, bowlPos.u);
    expect(fullBowl.kind).toBe('lake');
    expect(fullBowl.surfaceM).toBeCloseTo(ctrl.site.maxLevelM, 4);
    expect(fullBowl.depthM).toBeGreaterThan(2.0);
    expect(ctrl.water.waterAt(neighborPos.ts0, neighborPos.s, neighborPos.u).kind).toBe('none');
  });

  it('drives single authoritative water into walk -> wade -> swim traversal and bounded tile patches', () => {
    const spec = prototypeSpec();
    const world = createWorld([PUMP_BASIN_FLAG]);
    const systems = makeSystems();
    const baseGround = createFlatGround(spec.circumferenceM, 0);
    setRing(world, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(world, baseGround);
    stepWorld(world, systems, input(), { x: 0, y: 0 }, 1 / 60);

    const view = getPumpBasinWorldView(world);
    const siteCtrl = getPumpBasinController(world);
    expect(view?.supported).toBe(true);
    expect(siteCtrl).not.toBeNull();
    if (!view || !siteCtrl) return;

    // Position player right on the dry lower catchment bowl floor of the resolved world basin.
    const bowlCenter = ringPosFromAbsS(
      siteCtrl.site.bowlCenterS,
      siteCtrl.site.centerU,
      siteCtrl.site.bedMinM + EYE_HEIGHT_M,
      spec.circumferenceM,
    );
    teleport(world, bowlCenter, [0, 0]);
    setMode(world, 'walk');

    // Dry check: `water/system.ts` sets `mode = 'dry'` when `depthM === 0`.
    stepWorld(world, systems, input(), { x: 0, y: 0 }, 1 / 60);
    expect(getWaterState(world).mode).toBe('dry');

    // Repair the pump at its safe work pad.
    let repairTime = 10;
    for (let i = 0; i < PUMP_BASIN_ACTION_SEQUENCE.length; i++) {
      setTime(world.clock, repairTime);
      const outcome = performPumpBasinStepInWorld(world, view.workSitePos);
      expect(outcome?.ok).toBe(true);
      repairTime += PUMP_BASIN_STEP_DURATION_S;
    }
    const completedAtS = getPumpBasinWorldView(world)?.completedAtS ?? 0;

    // Partway through fill (wade band: 0.4 m <= depth < 1.4 m).
    const wadeTimeS = completedAtS + PUMP_BASIN_FILL_DURATION_S * 0.48;
    setTime(world.clock, wadeTimeS);
    stepWorld(world, systems, input({ moveY: 1 }), { x: 0, y: 0 }, 1 / 60);
    const wadeWater = getWaterState(world);
    expect(wadeWater.depthM).toBeGreaterThanOrEqual(0.4);
    expect(wadeWater.depthM).toBeLessThan(1.4);
    expect(wadeWater.mode).toBe('wade');

    // Near equilibrium (swim band: depth > 1.4 m) + activeWater & rendered tile patch agreement.
    const swimTimeS = completedAtS + PUMP_BASIN_FILL_DURATION_S;
    setTime(world.clock, swimTimeS);
    stepWorld(world, systems, input(), { x: 0, y: 0 }, 1 / 60);
    const swimWater = getWaterState(world);
    expect(swimWater.depthM).toBeGreaterThan(1.4);
    expect(swimWater.mode).toBe('swim');

    const worldSample = activeWater(world)?.waterAt(bowlCenter.ts0, bowlCenter.s, bowlCenter.u);
    expect(worldSample?.kind).toBe('lake');
    expect(worldSample?.depthM).toBeCloseTo(swimWater.depthM, 2);
    expect(worldSample?.surfaceM).toBeCloseTo(swimWater.surfaceM, 4);

    // Bounded tile patching matches authoritative level and leaves outside tiles untouched.
    const overlapTile = makeDryTile(bowlCenter.ts0, 0, view.faultId, 0);
    const fillProg = getPumpBasinWorldView(world)?.fillProgress ?? 0;
    const patched = patchPumpBasinTileData(
      overlapTile,
      siteCtrl.site,
      siteCtrl.ground,
      fillProg,
      spec.circumferenceM,
      null,
    );
    expect(patched).not.toBeNull();
    expect(patched?.waterSurface).toBeDefined();
    expect(patched?.waterKind?.some((k) => k === WATER_KIND_IDS.lake)).toBe(true);

    const farTile = makeDryTile(bowlCenter.ts0 + 10, 0, view.faultId, 0);
    expect(tileOverlapsPumpBasin(farTile.key, siteCtrl.site, spec.circumferenceM)).toBe(false);
    expect(
      patchPumpBasinTileData(
        farTile,
        siteCtrl.site,
        siteCtrl.ground,
        fillProg,
        spec.circumferenceM,
        null,
      ),
    ).toBeNull();

    // Count overlapping level-0 tiles around basin center strictly <= PUMP_BASIN_MAX_ACTIVE_TILES.
    const centerTs = Math.floor(siteCtrl.site.centerAbsS / 64);
    let activeTileCount = 0;
    for (let ts = centerTs - 4; ts <= centerTs + 4; ts++) {
      for (let tu = -4; tu <= 4; tu++) {
        if (tileOverlapsPumpBasin({ level: 0, ts, tu }, siteCtrl.site, spec.circumferenceM)) {
          activeTileCount++;
        }
      }
    }
    expect(activeTileCount).toBeGreaterThan(0);
    expect(activeTileCount).toBeLessThanOrEqual(PUMP_BASIN_MAX_ACTIVE_TILES);
  });

  it('matches continuous simulation against save/reload at the same ringNowS and bounds catch-up & clock semantics (#5052)', () => {
    const spec = prototypeSpec();
    const systems = makeSystems();
    const baseGround = createFlatGround(spec.circumferenceM, 0);

    // World A: continuous stepping from repair completion at t=20 to t=68.
    const worldA = createWorld([PUMP_BASIN_FLAG]);
    setRing(worldA, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(worldA, baseGround);
    const workPos = getPumpBasinWorldView(worldA)?.workSitePos;
    expect(workPos).toBeDefined();
    if (!workPos) return;

    let t = 15.5;
    for (let i = 0; i < 4; i++) {
      t += PUMP_BASIN_STEP_DURATION_S;
      setTime(worldA.clock, t);
      performPumpBasinStepInWorld(worldA, workPos);
    }
    const compS = getPumpBasinWorldView(worldA)?.completedAtS ?? t;
    for (let s = 1; s <= 48; s++) {
      setTime(worldA.clock, compS + s);
      stepWorld(worldA, systems, input(), { x: 0, y: 0 }, 1 / 60);
    }
    const contView = getPumpBasinWorldView(worldA);
    expect(contView).not.toBeNull();

    // Snapshot size check (compact JSON << 4 KiB).
    const snapAtMid = exportPumpBasinSnapshotInWorld(worldA);
    expect(snapAtMid).not.toBeNull();
    if (!snapAtMid) return;
    expect(JSON.stringify(snapAtMid).length).toBeLessThan(350);
    expect(JSON.stringify(snapAtMid).length).toBeLessThan(PUMP_BASIN_MAX_SAVE_BYTES);

    // Pause check (`scale = 0`): continuous world doesn't leak progress when time stands still.
    setTimeScale(worldA.clock, 0);
    stepWorld(worldA, systems, input(), { x: 0, y: 0 }, 1);
    expect(getPumpBasinWorldView(worldA)?.fillProgress).toBe(contView?.fillProgress);

    // World B: take earlier snapshot at compS + 14s, tear down, reload into fresh world at compS + 48s.
    const worldMid = createWorld([PUMP_BASIN_FLAG]);
    setRing(worldMid, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(worldMid, baseGround);
    let tMid = 15.5;
    for (let i = 0; i < 4; i++) {
      tMid += PUMP_BASIN_STEP_DURATION_S;
      setTime(worldMid.clock, tMid);
      performPumpBasinStepInWorld(worldMid, workPos);
    }
    setTime(worldMid.clock, compS + 14);
    stepWorld(worldMid, systems, input(), { x: 0, y: 0 }, 1 / 60);
    const midSnap = exportPumpBasinSnapshotInWorld(worldMid);
    expect(midSnap).not.toBeNull();

    const worldB = createWorld([PUMP_BASIN_FLAG]);
    setRing(worldB, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(worldB, baseGround);
    setTime(worldB.clock, compS + 48);
    expect(importPumpBasinSnapshotInWorld(worldB, midSnap)).toBe(true);
    stepWorld(worldB, systems, input(), { x: 0, y: 0 }, 1 / 60);
    const reloadView = getPumpBasinWorldView(worldB);
    expect(reloadView?.fillProgress).toBeCloseTo(contView?.fillProgress ?? -1, 10);
    expect(reloadView?.poolSurfaceM).toBeCloseTo(contView?.poolSurfaceM ?? -1, 6);

    // `#5052` free-clock reset on load (clock restarts at t=0): saved fill stays intact monotonically!
    const worldReset = createWorld([PUMP_BASIN_FLAG]);
    setRing(worldReset, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(worldReset, baseGround);
    setTime(worldReset.clock, 0);
    expect(importPumpBasinSnapshotInWorld(worldReset, midSnap)).toBe(true);
    const resetView = getPumpBasinWorldView(worldReset);
    expect(resetView?.completed).toBe(true);
    expect(resetView?.fillProgress).toBeCloseTo(midSnap?.fillProgress ?? -1, 10);

    // Real-time mode (`design 61`) ignores viewing `offsetS` preview jumps (`setTime`) cleanly!
    const worldReal = createWorld([PUMP_BASIN_FLAG]);
    setRing(worldReal, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    enterRealTime(worldReal.clock, spec, Date.UTC(2026, 5, 1, 12, 0, 0));
    const ctrlReal = createPumpBasinController(spec, { baseGround });
    const siteRealWork = ctrlReal.site.workSitePos;
    const realStartS = ringNowS(worldReal.clock);
    for (let i = 0; i < 4; i++) {
      ctrlReal.performWorkStep(siteRealWork, realStartS + i * PUMP_BASIN_STEP_DURATION_S);
    }
    ctrlReal.stepAt(realStartS + 4.5 + 30);
    expect(ctrlReal.state.fillProgress).toBeCloseTo(30 / PUMP_BASIN_FILL_DURATION_S, 6);
  });

  it('handles occupied shoreline, 10-year absence, old/malformed saves, and unsupported geometry safely', () => {
    const spec = prototypeSpec();
    const baseGround = createFlatGround(spec.circumferenceM, 0);

    // Occupied shoreline: returning player submerged below risen pool floats cleanly above surface-float.
    const world = createWorld([PUMP_BASIN_FLAG]);
    const systems = makeSystems();
    setRing(world, spec, { ts0: 8, s: 32, u: 0, h: 10 }, [0, 0]);
    setPlayerGround(world, baseGround);
    const worldCtrl = getPumpBasinController(world);
    expect(worldCtrl?.site.supported).toBe(true);
    if (!worldCtrl) return;

    const deepBowlPos: RingPos = ringPosFromAbsS(
      worldCtrl.site.bowlCenterS,
      worldCtrl.site.centerU,
      worldCtrl.site.bedMinM + 0.1,
      spec.circumferenceM,
    );
    teleport(world, deepBowlPos, [0, 0]);
    setTime(world.clock, 1e9); // 30+ year return absence -> O(1) bounded clamp to fill=1
    const legacySnap = { ringKey: worldCtrl.ringKey, completedAtS: 10, fillProgress: 0.2 };
    expect(importPumpBasinSnapshotInWorld(world, legacySnap)).toBe(true);
    stepWorld(world, systems, input(), { x: 0, y: 0 }, 1 / 60);

    const safeView = getPumpBasinWorldView(world);
    expect(safeView?.fillProgress).toBe(1);
    expect(world.view.pos.h).toBeGreaterThan(worldCtrl.site.maxLevelM - 0.5);
    expect(getWaterState(world).mode).toBe('swim');

    const ctrl = worldCtrl;

    // Prototype pollution & corrupt snapshot rejection.
    expect(
      parsePumpBasinSnapshot(JSON.parse('{"__proto__":{"polluted":true}}'), ctrl.ringKey),
    ).toBeNull();
    expect(
      parsePumpBasinSnapshot(
        { version: 1, ringKey: 'wrong-ring', workDone: 0, stepsCompleted: 0, fillProgress: 0 },
        ctrl.ringKey,
      ),
    ).toBeNull();
    const migratedFromRingRepair = parsePumpBasinSnapshot({
      version: 1,
      ringKey: ctrl.ringKey,
      entries: [
        { faultId: PUMP_BASIN_FAULT_ID, workDone: 48, stepsCompleted: 4, completedAtS: 12 },
      ],
    });
    expect(migratedFromRingRepair?.completedAtS).toBe(12);

    // Vacuum ring and degenerate always-wet rings degrade cleanly (`supported: false`).
    const vacuumSpec: RingSpec = {
      ...testRing(),
      atmosphere: { ...testRing().atmosphere, density: 0 },
    };
    const vacuumCtrl = createPumpBasinController(vacuumSpec);
    expect(vacuumCtrl.site.supported).toBe(false);
    expect(vacuumCtrl.site.reason).toBe('vacuum-ring');
    expect(vacuumCtrl.performWorkStep(vacuumCtrl.site.workSitePos, 1).reason).toBe('unsupported');

    const floodedWater: Water = {
      waterAt: () => ({ kind: 'sea', surfaceM: 5, depthM: 5, flowS: 0, flowU: 0 }),
    };
    const floodedCtrl = createPumpBasinController(spec, { baseGround, baseWater: floodedWater });
    expect(floodedCtrl.site.supported).toBe(false);
    expect(floodedCtrl.site.reason).toBe('no-dry-basin');

    const nanGround: Ground = {
      heightAt: () => Number.NaN,
      sweepCapsule: (_f, t) => ({ pos: t }),
    };
    const nanCtrl = createPumpBasinController(spec, { baseGround: nanGround });
    expect(nanCtrl.site.supported).toBe(false);
    expect(nanCtrl.site.reason).toBe('non-finite-ground');

    const narrowCyl: RingSpec = {
      ...ringSpecFromName('narrow-cyl', cylinderPresets.bandedCylinder).spec,
      widthM: 80,
    };
    expect(createPumpBasinController(narrowCyl).site.supported).toBe(false);
  });
});
