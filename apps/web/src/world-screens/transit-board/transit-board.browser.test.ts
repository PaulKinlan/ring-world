// Real-DOM Chromium tests for `web-world-screen-transit-board` (#4900, design 44):
// 1. No station in view -> zero board DOM, zero screens.
// 2. `?flags=transit` off -> completely dormant even while standing at a station.
// 3. Standing at a real transit station with `attachTransitBoot` active -> board renders live
//    departures, and picking a row (directly or via canvas pointer ray) dispatches
//    `TRANSIT_RIDE_ACTION_EVENT` and actually starts the transit ride in the existing transit code.
// 4. Walking away or calling `stop()` disposes boards, fallback panels, listeners, and styles cleanly.
import type { RingPos, RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  TRANSIT_RIDE_ACTION_EVENT,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
} from '@arcward/ui';
import { ringContext, stationsNear, type TransitStation } from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../../app.ts';
import { attachTransitBoot, type TransitBootHandle } from '../../transit/boot.ts';
import { attachWorldScreens } from '../boot.ts';
import {
  createWorldScreenTransitBoardController,
  TRANSIT_BOARD_STYLE_ID,
  type TransitBoardScreenDesc,
} from './index.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.getElementById(TRANSIT_BOARD_STYLE_ID)?.remove();
  document.documentElement.classList.remove('aw-clean');
});

function pickTwoStations() {
  const spec = ringSpecFromName('amber-hollow', presets.small).spec as RingSpec;
  const ctx = ringContext(spec);
  const all = stationsNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, spec.circumferenceM * 0.5);
  const surface = all.filter((s) => s.kind === 'surface-hub' || s.accessibleFromSurface);
  const origin = (surface[0] ?? all[0]) as TransitStation;
  const dest = (surface[1] ?? all[1]) as TransitStation;
  return { spec, ctx, origin, dest };
}

function makeCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 600;
  canvas.style.width = '800px';
  canvas.style.height = '600px';
  document.body.appendChild(canvas);
  cleanups.push(() => canvas.remove());
  return canvas;
}

describe('World-screen transit departures board (Chromium, #4900)', () => {
  it('mounts no board when no station is in range, and stays dormant when transit flag is off', () => {
    const { spec, origin } = pickTwoStations();
    const canvas = makeCanvas();
    const published: (readonly TransitBoardScreenDesc[])[] = [];

    // 1. Transit flag OFF while standing directly on a station -> dormant.
    const dormant = createWorldScreenTransitBoardController({
      doc: document,
      canvas,
      transitEnabled: false,
      forcedUnsupported: true,
      getView: () => ({
        spec,
        pos: { ...origin.surfacePos, h: origin.surfacePos.h + 1.65 },
        look: [0, 0],
        timeS: 100,
      }),
      onScreensChange: (_rk, screens) => published.push(screens),
    });
    cleanups.push(() => dormant.stop());
    dormant.tick(1000);
    expect(dormant.getActiveBoards()).toHaveLength(0);
    expect(document.querySelector('.aw-ws-transit-board')).toBeNull();
    expect(document.getElementById(TRANSIT_BOARD_STYLE_ID)).toBeNull();

    // 2. Transit flag ON, but far from every station -> no board.
    const farCtrl = createWorldScreenTransitBoardController({
      doc: document,
      canvas,
      transitEnabled: true,
      forcedUnsupported: true,
      getView: () => ({
        spec,
        pos: {
          ts0: origin.surfacePos.ts0,
          s: origin.surfacePos.s + 2_500,
          u: origin.surfacePos.u + 2_500,
          h: origin.surfacePos.h + 1.65,
        },
        look: [0, 0],
        timeS: 100,
      }),
      onScreensChange: (_rk, screens) => published.push(screens),
    });
    cleanups.push(() => farCtrl.stop());
    farCtrl.tick(1000);
    expect(farCtrl.getActiveBoards()).toHaveLength(0);
    expect(document.querySelector('.aw-ws-transit-board')).toBeNull();
  });

  it('renders departures at a real station and picking a row starts the ride in apps/web/src/transit', () => {
    const { spec, origin, dest } = pickTwoStations();
    const canvas = makeCanvas();

    // Stand at origin station; also discover destination so it is boardable without repairing.
    let currentPos: RingPos = { ...origin.surfacePos, h: origin.surfacePos.h + 1.65 };
    const app = {
      spec,
      flags: ['transit', 'world-screens'],
      readCurrentView: () => ({
        pos: currentPos,
        look: [0, 0] as const,
        timeS: 120,
        mode: 'walk' as const,
      }),
      readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0] as const }),
      exitPointerLock() {},
      onRingChange: () => () => {},
    } as unknown as App;

    const transitBoot: TransitBootHandle = attachTransitBoot(app, {
      doc: document,
      intervalMs: 0,
      enableAudio: false,
      progressiveTrunkScan: false,
    });
    cleanups.push(() => transitBoot.stop());

    // Visit destination briefly so the existing transit runtime discovers it, then return to origin.
    currentPos = { ...dest.surfacePos, h: dest.surfacePos.h + 1.65 };
    transitBoot.tick(0.1);
    currentPos = { ...origin.surfacePos, h: origin.surfacePos.h + 1.65 };
    transitBoot.tick(0.1);

    // Ensure any broken segment between origin and dest is repaired via existing transit action
    // if this deterministic seed has a broken hop, so we test real ride boarding cleanly.
    const actions: TransitRideActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<TransitRideActionDetail>).detail);
    };
    document.addEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction));

    const preState = transitBoot.getSnapshot();
    const destInfo = preState.stations?.find((s) => s.id === dest.id);
    if (destInfo && destInfo.brokenHops > 0) {
      document.dispatchEvent(
        new CustomEvent<TransitRideActionDetail>(TRANSIT_RIDE_ACTION_EVENT, {
          detail: { action: 'repair-segment', fromId: origin.id, toId: dest.id },
        }),
      );
      transitBoot.tick(0.1);
    }
    actions.length = 0;

    let clockMs = 1_000;
    const ctrl = createWorldScreenTransitBoardController({
      doc: document,
      canvas,
      transitEnabled: true,
      forcedUnsupported: true,
      getView: () => ({
        spec,
        pos: currentPos,
        look: [0, 0],
        timeS: 120,
      }),
      now: () => clockMs,
    });
    cleanups.push(() => ctrl.stop());

    ctrl.tick(clockMs);
    const boards = ctrl.getActiveBoards();
    expect(boards).toHaveLength(1);
    expect(boards[0]?.stationId).toBe(origin.id);
    // In unsupported mode at close range, the fallback panel opens with the live board HTML.
    expect(boards[0]?.screen.panelOpen).toBe(true);

    const boardEl = document.querySelector<HTMLElement>('.aw-ws-transit-board');
    expect(boardEl).not.toBeNull();
    const rowBtn = boardEl?.querySelector<HTMLButtonElement>(
      `button.aw-ws-tb-row[data-to-id="${CSS.escape(dest.id)}"]`,
    );
    expect(rowBtn).not.toBeNull();
    expect(rowBtn?.disabled).toBe(false);

    // Pick the destination row -> asks the existing transit code to board that ride!
    rowBtn?.click();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      action: 'board-route',
      fromId: origin.id,
      toId: dest.id,
    });

    // Verify the real `attachTransitBoot` runtime actually started the ride!
    const afterState = transitBoot.getSnapshot();
    expect(afterState.ride).not.toBeNull();
    expect(afterState.ride?.fromName).toBeTruthy();

    // Walking far away from the station removes the board cleanly.
    currentPos = {
      ts0: origin.surfacePos.ts0,
      s: origin.surfacePos.s + 2_500,
      u: origin.surfacePos.u + 2_500,
      h: origin.surfacePos.h + 1.65,
    };
    clockMs = 3_000;
    ctrl.tick(clockMs);
    expect(ctrl.getActiveBoards()).toHaveLength(0);
    expect(document.querySelector('.aw-ws-transit-board')).toBeNull();
  });

  it('forwards canvas pointer rays onto the board and cleans up DOM and styles on stop()', () => {
    const { spec, origin, dest } = pickTwoStations();
    const canvas = makeCanvas();
    const viewPos: RingPos = { ...origin.surfacePos, h: origin.surfacePos.h + 1.65 };

    const actions: TransitRideActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<TransitRideActionDetail>).detail);
    };
    document.addEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction));

    let lookYaw = 0;
    const ctrl = createWorldScreenTransitBoardController({
      doc: document,
      canvas,
      transitEnabled: true,
      forcedUnsupported: true,
      getView: () => ({ spec, pos: viewPos, look: [lookYaw, 0.15], fovDeg: 75, timeS: 40 }),
    });
    cleanups.push(() => ctrl.stop());

    // Push a synthetic snapshot directly so we don't depend on ring seed broken hops.
    const snapshot: TransitRidePanelDetail = {
      active: true,
      currentStationId: origin.id,
      stations: [
        {
          id: dest.id,
          name: 'Surface Hub Dest (18 km)',
          kind: 'surface-hub',
          lineIds: [0],
          unlocked: true,
          accessibleFromSurface: true,
          distanceKm: 18,
          direction: 'spinward',
          segmentState: 'intact',
          estimatedRideS: 9,
          brokenHops: 0,
        },
      ],
    };
    ctrl.applyTransitSnapshot(snapshot);
    ctrl.tick(1_000);

    const board = ctrl.getActiveBoards()[0];
    if (!board) throw new Error('expected active board');
    lookYaw = board.pose.pos.u > viewPos.u ? Math.PI / 2 : -Math.PI / 2;

    const rect = canvas.getBoundingClientRect();
    const hit = ctrl.handleCanvasPointer(
      rect.left + rect.width * 0.5,
      rect.top + rect.height * 0.5,
      'move',
    );
    expect(hit).not.toBeNull();
    expect(hit?.id).toBe(`transit-board:${origin.id}`);

    // Clean View hides the board cleanly.
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(board.element).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');

    ctrl.stop();
    expect(ctrl.getActiveBoards()).toHaveLength(0);
    expect(document.querySelector('.aw-ws-transit-board')).toBeNull();
    expect(document.getElementById(TRANSIT_BOARD_STYLE_ID)).toBeNull();
  });

  it('wires into attachWorldScreens only when ?flags=transit is also on and tears down cleanly', () => {
    const { spec, origin } = pickTwoStations();
    const canvas = makeCanvas();
    const pos: RingPos = { ...origin.surfacePos, h: origin.surfacePos.h + 1.65 };

    // 1. Without `transit` flag: attachWorldScreens does not mount transit boards.
    const noTransit = attachWorldScreens(
      {
        spec,
        fovDeg: 75,
        flags: ['world-screens'],
        readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
        readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 100, mode: 'walk' as const }),
        onRingChange: () => () => {},
        exitPointerLock() {},
      },
      { doc: document, canvas, forcedUnsupported: true },
    );
    cleanups.push(() => noTransit.stop());
    expect(noTransit.getTransitBoardController()).toBeNull();
    noTransit.stop();

    // 2. With both `world-screens` and `transit`: mounts the station departures board and cleans up on stop().
    const withTransit = attachWorldScreens(
      {
        spec,
        fovDeg: 75,
        flags: ['world-screens', 'transit'],
        readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
        readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 100, mode: 'walk' as const }),
        onRingChange: () => () => {},
        exitPointerLock() {},
      },
      { doc: document, canvas, forcedUnsupported: true },
    );
    cleanups.push(() => withTransit.stop());
    expect(withTransit.getTransitBoardController()?.getActiveBoards()).toHaveLength(1);
    withTransit.stop();
    expect(document.querySelector('.aw-ws-transit-board')).toBeNull();
  });
});
