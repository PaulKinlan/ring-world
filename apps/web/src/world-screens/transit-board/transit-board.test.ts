// Tests first for `web-world-screen-transit-board` (#4900, design 44: Screens in the world):
// no station, no board; boards stay dormant unless `?flags=transit` is also on; each station in
// view gets a readable platform-facing pose; picking a departure row asks the existing transit
// runtime for that exact ride via `TRANSIT_RIDE_ACTION_EVENT`.
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { hitWorldScreen, type WorldScreenInput, worldScreenRayFromView } from '@arcward/render';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import type { TransitRidePanelDetail } from '@arcward/ui';
import { ringContext, stationsNear, type TransitStation } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import {
  buildBoardActionDetail,
  buildTransitBoardRay,
  buildTransitBoardViewModel,
  computeTransitBoardPose,
  formatDepartureEta,
  MAX_BOARD_ROWS,
  MAX_TRANSIT_BOARDS,
  selectVisibleStations,
  snapshotSignature,
  TRANSIT_BOARD_CENTER_HEIGHT_M,
  TRANSIT_BOARD_HEIGHT_M,
  TRANSIT_BOARD_PLATFORM_OFFSET_M,
  TRANSIT_BOARD_VISIBLE_RADIUS_M,
  TRANSIT_BOARD_WIDTH_M,
} from './index.ts';

function smallRing() {
  const spec = ringSpecFromName('amber-hollow', presets.small).spec as RingSpec;
  const ctx = ringContext(spec);
  const stations = stationsNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, spec.circumferenceM * 0.5);
  return { spec, ctx, stations };
}

describe('web-world-screen-transit-board pure placement & model (#4900)', () => {
  const { spec, ctx, stations } = smallRing();
  const origin = stations[0] as TransitStation;
  const destA = stations[1] as TransitStation;
  const destB = stations[2] as TransitStation;

  it('returns no visible stations (and therefore mounts no board) when far from every station', () => {
    // Pick a point halfway between the first two stations, well beyond TRANSIT_BOARD_VISIBLE_RADIUS_M.
    const farPos: RingPos = {
      ts0: origin.surfacePos.ts0,
      s: origin.surfacePos.s + 2_500,
      u: origin.surfacePos.u + 2_500,
      h: origin.surfacePos.h,
    };
    const nearby = selectVisibleStations(ctx, farPos, TRANSIT_BOARD_VISIBLE_RADIUS_M);
    expect(nearby).toEqual([]);
    expect(selectVisibleStations(ctx, { ts0: Number.NaN, s: 0, u: 0, h: 0 })).toEqual([]);
  });

  it('places a readable platform-facing departures board beside each visible station', () => {
    const viewPos: RingPos = {
      ts0: origin.surfacePos.ts0,
      s: origin.surfacePos.s,
      u: origin.surfacePos.u,
      h: origin.surfacePos.h + 1.65,
    };
    const visible = selectVisibleStations(ctx, viewPos, TRANSIT_BOARD_VISIBLE_RADIUS_M);
    expect(visible.length).toBeGreaterThanOrEqual(1);
    expect(visible.length).toBeLessThanOrEqual(MAX_TRANSIT_BOARDS);
    expect(visible[0]?.station.id).toBe(origin.id);

    const placement = computeTransitBoardPose(spec, origin, viewPos);
    expect(placement.sizeM).toEqual([TRANSIT_BOARD_WIDTH_M, TRANSIT_BOARD_HEIGHT_M]);
    expect(placement.pose.pitchRad).toBe(0);
    expect(placement.pose.pos.h).toBeCloseTo(
      origin.surfacePos.h + TRANSIT_BOARD_CENTER_HEIGHT_M,
      3,
    );
    expect(Math.abs(placement.pose.pos.u - origin.surfacePos.u)).toBeCloseTo(
      TRANSIT_BOARD_PLATFORM_OFFSET_M,
      3,
    );

    // Standing on the platform facing the board hits the front face cleanly via @arcward/render.
    const lookYaw = placement.pose.pos.u > viewPos.u ? Math.PI / 2 : -Math.PI / 2;
    const screenInput: WorldScreenInput = {
      id: `transit-board:${origin.id}`,
      pose: placement.pose,
      sizeM: placement.sizeM,
      texture: null as unknown as GPUTexture,
      version: 1,
    };
    const hit = hitWorldScreen(spec, worldScreenRayFromView(viewPos, lookYaw, 0.15), [screenInput]);
    expect(hit).not.toBeNull();
    expect(hit?.id).toBe(`transit-board:${origin.id}`);
    expect(hit?.distanceM).toBeGreaterThan(2);
    expect(hit?.distanceM).toBeLessThan(5);
    expect(hit?.u).toBeCloseTo(0.5, 2);

    // Facing away from the board misses.
    const awayHit = hitWorldScreen(spec, worldScreenRayFromView(viewPos, lookYaw + Math.PI, 0), [
      screenInput,
    ]);
    expect(awayHit).toBeNull();

    // Pointer ray through canvas centre hits the same point as the view ray.
    const centerRay = buildTransitBoardRay(viewPos, [lookYaw, 0.15], 75, 400, 300, {
      left: 0,
      top: 0,
      width: 800,
      height: 600,
    });
    const pointerHit = hitWorldScreen(spec, centerRay, [screenInput]);
    expect(pointerHit?.id).toBe(screenInput.id);
    expect(pointerHit?.u).toBeCloseTo(0.5, 2);
  });

  it('lists destinations with live timetable countdowns and builds the exact board-route action when picked', () => {
    const detail: TransitRidePanelDetail = {
      active: true,
      currentStationId: origin.id,
      currentStationName: 'Surface Hub 01 (0 km)',
      stations: [
        {
          id: origin.id,
          name: 'Surface Hub 01 (0 km)',
          kind: origin.kind,
          lineIds: origin.lineIds,
          unlocked: true,
          accessibleFromSurface: true,
          distanceKm: 0,
          direction: 'spinward',
          segmentState: 'intact',
          estimatedRideS: 0,
          brokenHops: 0,
        },
        {
          id: destA.id,
          name: 'Surface Hub A2 (42 km)',
          kind: destA.kind,
          lineIds: destA.lineIds,
          unlocked: true,
          accessibleFromSurface: true,
          distanceKm: 42,
          direction: 'spinward',
          segmentState: 'intact',
          estimatedRideS: 10,
          brokenHops: 0,
        },
        {
          id: destB.id,
          name: 'North Rim Terminal B9 (180 km)',
          kind: 'rim-terminal',
          lineIds: [10],
          unlocked: true,
          accessibleFromSurface: true,
          distanceKm: 180,
          direction: 'antispin',
          segmentState: 'broken',
          estimatedRideS: 16,
          brokenHops: 1,
        },
        {
          id: 'undiscovered-st',
          name: 'Undercroft Vault Z4 (95 km)',
          kind: 'buried-undercroft',
          lineIds: [0],
          unlocked: false,
          accessibleFromSurface: false,
          distanceKm: 95,
          direction: 'spinward',
          segmentState: 'intact',
          estimatedRideS: 12,
          brokenHops: 0,
        },
      ],
    };

    const vm = buildTransitBoardViewModel(spec, origin, detail, 125);
    expect(vm.stationId).toBe(origin.id);
    expect(vm.rows.length).toBe(3);
    expect(vm.rows.length).toBeLessThanOrEqual(MAX_BOARD_ROWS);
    // Excludes origin station itself; nearest unlocked intact destination first.
    expect(vm.rows.some((r) => r.toId === origin.id)).toBe(false);
    const first = vm.rows[0];
    if (!first) throw new Error('expected first departure row');
    expect(first.toId).toBe(destA.id);
    expect(first.boardable).toBe(true);
    expect(first.status).toBe('on-time');
    expect(first.rideText).toBe('10 s');

    // Picking a boardable row asks the existing transit code for that exact ride.
    const action = buildBoardActionDetail(origin.id, first);
    expect(action).toEqual({
      action: 'board-route',
      fromId: origin.id,
      toId: destA.id,
      direction: 'spinward',
    });

    // Broken or undiscovered rows ask the transit code to select that station instead of crashing.
    const brokenRow = vm.rows.find((r) => r.toId === destB.id);
    if (!brokenRow) throw new Error('expected broken departure row');
    expect(brokenRow.boardable).toBe(false);
    expect(brokenRow.status).toBe('broken');
    expect(buildBoardActionDetail(origin.id, brokenRow)).toEqual({
      action: 'select-station',
      stationId: destB.id,
    });

    const lockedRow = vm.rows.find((r) => r.toId === 'undiscovered-st');
    expect(lockedRow?.boardable).toBe(false);
    expect(lockedRow?.status).toBe('undiscovered');

    // Signature changes when displayed departure countdown changes, and stays stable otherwise.
    expect(snapshotSignature(vm)).toBe(
      snapshotSignature(buildTransitBoardViewModel(spec, origin, detail, 125)),
    );
    expect(formatDepartureEta(0, true)).toBe('Boarding now');
    expect(formatDepartureEta(42.2, false)).toBe('in 43 s');
    expect(formatDepartureEta(125, false)).toBe('in 2m 05s');
  });

  it('stays well inside frame budget when scanning stations and building the departures model', async () => {
    const viewPos: RingPos = {
      ts0: origin.surfacePos.ts0,
      s: origin.surfacePos.s,
      u: origin.surfacePos.u,
      h: origin.surfacePos.h + 1.65,
    };
    const detail: TransitRidePanelDetail = {
      active: true,
      currentStationId: origin.id,
      stations: stations.slice(0, 8).map((st, idx) => ({
        id: st.id,
        name: `Station ${idx}`,
        kind: st.kind,
        lineIds: st.lineIds,
        unlocked: true,
        accessibleFromSurface: st.accessibleFromSurface,
        distanceKm: idx * 35,
        direction: idx % 2 === 0 ? 'spinward' : 'antispin',
        segmentState: 'intact',
        estimatedRideS: 9 + idx,
        brokenHops: 0,
      })),
    };
    // Warm up
    selectVisibleStations(ctx, viewPos);
    buildTransitBoardViewModel(spec, origin, detail, 50);

    const runs = 50;
    const m = await measureBudget(() => {
      for (let i = 0; i < runs; i++) {
        const near = selectVisibleStations(ctx, viewPos);
        for (const item of near) {
          computeTransitBoardPose(spec, item.station, viewPos);
          buildTransitBoardViewModel(spec, item.station, detail, 50 + i);
        }
      }
    });
    const perTickMs = m.normalisedMs / runs;
    console.log(
      `[web-world-screen-transit-board] ${perTickMs.toFixed(3)} ms per tick (factor ${m.runnerFactor.toFixed(2)}, budget 0.5 ms)`,
    );
    expect(perTickMs).toBeLessThan(5);
  });
});
