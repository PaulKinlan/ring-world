// Build places where the player aims (#4832): the target, the blocked cases, and the wiring
// in `attachBuildingBridge` (preview part sent to the renderer, no stacking, confirmation).
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  BUILD_REACH_M,
  buildAimLabel,
  buildPreviewMode,
  isBuildCellOccupied,
  resolveBuildAim,
  showsBuildPreview,
} from './aim.ts';
import { attachBuildingBridge, BUILD_PLACED_PULSE_MS, snapBuildingPos } from './boot.ts';
import {
  BUILDING_GRID_M,
  BUILDING_MAX_PARTS,
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_PREVIEW_VALID,
  type BuildingPartRecord,
} from './types.ts';

const { spec } = ringSpecFromName('build-aim-test', { ringClass: 'small' });
const ctx = ringContext(spec);
const EYE_M = 1.7;

function standingAt(s: number, u: number): RingPos {
  return { ts0: 0, s, u, h: heightAt(ctx, 0, s, u) + EYE_M };
}

/** Metres from `from` to `to` along the ring (+s), across tile origins. */
function ahead(to: RingPos, from: RingPos): number {
  return deltaPosS(from, to, spec.circumferenceM);
}

function aim(view: { pos: RingPos; yaw: number; pitch: number }, parts: BuildingPartRecord[] = []) {
  return resolveBuildAim({
    ctx,
    spec,
    view,
    parts,
    kind: 'stone-wall',
    yawRad: 0,
    maxParts: BUILDING_MAX_PARTS,
    snap: (pos) => snapBuildingPos(pos, spec, true),
  });
}

function part(pos: RingPos, yawRad = 0, kind: BuildingPartRecord['kind'] = 'stone-wall') {
  return { id: 1, kind, pos, yawRad } as BuildingPartRecord;
}

describe('resolveBuildAim', () => {
  const eye = standingAt(500, 100);

  it('targets the ground the player looks at, in front of them and on the grid', () => {
    const a = aim({ pos: eye, yaw: 0, pitch: -0.5 });
    expect(a.state).toBe('ok');
    expect(a.ahead).toBe(false);
    const pos = a.pos as RingPos;
    // Ahead along +s (yaw 0), not at the player's own cell.
    expect(ahead(pos, eye)).toBeGreaterThan(1);
    expect(a.distM as number).toBeLessThanOrEqual(BUILD_REACH_M);
    expect(pos.s % BUILDING_GRID_M).toBeCloseTo(0, 6);
    expect(Math.abs(pos.u - eye.u)).toBeLessThanOrEqual(BUILDING_GRID_M);
    expect(showsBuildPreview(a)).toBe(true);
  });

  it('follows the view direction', () => {
    const left = aim({ pos: eye, yaw: Math.PI / 2, pitch: -0.5 });
    expect((left.pos as RingPos).u).toBeGreaterThan(eye.u + 1);
  });

  it('puts the part on the ground a few metres ahead when looking at the horizon or the sky', () => {
    for (const pitch of [0, 0.8]) {
      const a = aim({ pos: eye, yaw: 0, pitch });
      expect(a.state).toBe('ok');
      expect(a.ahead).toBe(true);
      expect(ahead(a.pos as RingPos, eye)).toBeGreaterThan(1);
      expect(a.distM as number).toBeLessThanOrEqual(BUILD_REACH_M);
    }
  });

  it('finds ground on a slope that falls away from the player', () => {
    // At (40, 6) the ground drops more than 4 m in the next 10 m: a shallow look misses it.
    const a = aim({ pos: standingAt(40, 6), yaw: 0, pitch: -0.5 });
    expect(a.state).toBe('ok');
    expect(a.ahead).toBe(true);
  });

  it('blocks an exact duplicate but allows a turned or different part in the cell', () => {
    const free = aim({ pos: eye, yaw: 0, pitch: -0.5 });
    const pos = free.pos as RingPos;
    expect(aim({ pos: eye, yaw: 0, pitch: -0.5 }, [part(pos)]).state).toBe('occupied');
    expect(aim({ pos: eye, yaw: 0, pitch: -0.5 }, [part(pos, Math.PI / 2)]).state).toBe('ok');
    expect(aim({ pos: eye, yaw: 0, pitch: -0.5 }, [part(pos, 0, 'roof-slate')]).state).toBe('ok');
    expect(
      isBuildCellOccupied([part(pos, Math.PI * 2)], pos, 'stone-wall', 0, spec.circumferenceM),
    ).toBe(true);
  });

  it('reports the part limit and an unknown aim', () => {
    const full = Array.from({ length: BUILDING_MAX_PARTS }, () =>
      part({ ts0: 0, s: 0, u: 0, h: 0 }),
    );
    expect(aim({ pos: eye, yaw: 0, pitch: -0.5 }, full).state).toBe('limit');
    expect(
      resolveBuildAim({
        ctx: null,
        spec,
        view: null,
        parts: [],
        kind: 'stone-wall',
        yawRad: 0,
        maxParts: 4,
        snap: (p) => p,
      }).state,
    ).toBe('unknown');
  });

  it('labels every state in words and maps preview states to green/red ghosts (#4839)', () => {
    expect(
      buildAimLabel({ state: 'ok', pos: eye, distM: 3, ahead: false }, 'stone-wall'),
    ).toContain('B to place stone wall here');
    expect(
      buildAimLabel({ state: 'occupied', pos: eye, distM: 3, ahead: false }, 'stone-wall'),
    ).toContain('already a stone wall');
    expect(
      buildAimLabel({ state: 'limit', pos: eye, distM: 3, ahead: false }, 'stone-wall'),
    ).toContain('limit');

    expect(showsBuildPreview({ state: 'ok', pos: eye, distM: 3, ahead: false })).toBe(true);
    expect(buildPreviewMode({ state: 'ok', pos: eye, distM: 3, ahead: false })).toBe(
      BUILDING_PREVIEW_VALID,
    );
    for (const blocked of ['occupied', 'window', 'limit'] as const) {
      expect(showsBuildPreview({ state: blocked, pos: eye, distM: 3, ahead: false })).toBe(true);
      expect(buildPreviewMode({ state: blocked, pos: eye, distM: 3, ahead: false })).toBe(
        BUILDING_PREVIEW_BLOCKED,
      );
    }
    expect(showsBuildPreview({ state: 'no-ground', pos: null, distM: null, ahead: false })).toBe(
      false,
    );
    expect(buildPreviewMode({ state: 'unknown', pos: null, distM: null, ahead: false })).toBe(
      BUILDING_PREVIEW_NONE,
    );
  });
});

describe('attachBuildingBridge aim placement', () => {
  function harness(testSpec: RingSpec) {
    const eye = standingAt(500, 100);
    let look: [number, number] = [0, -0.5];
    const sent: Array<{
      type: string;
      batch?: { count: number; s: Float64Array; preview?: Uint8Array };
    }> = [];
    const app = {
      spec: testSpec,
      flags: ['building'],
      readLiveView: () => ({ tick: 1, pos: eye, look }),
      readCurrentView: () => ({ pos: eye, look, timeS: 0, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;
    const port = {
      postMessage(msg: {
        type: string;
        batch?: { count: number; s: Float64Array; preview?: Uint8Array };
      }) {
        sent.push(msg);
      },
      close() {},
    };
    const ctrl = attachBuildingBridge(app, {
      enableAudio: false,
      storage: null,
      store: { load: () => null, save: () => {}, clear: () => {} } as never,
      renderPort: port as unknown as MessagePort,
    });
    return {
      ctrl,
      eye,
      lastBatchCount: () => {
        const last = sent.at(-1);
        return last?.type === 'setBatch' ? (last.batch?.count ?? 0) : 0;
      },
      lastPreviewModes: () => {
        const last = sent.at(-1);
        if (last?.type !== 'setBatch' || !last.batch) return [];
        const n = last.batch.count;
        return Array.from((last.batch.preview ?? new Uint8Array(n)).slice(0, n));
      },
      setLook(next: [number, number]) {
        look = next;
      },
    };
  }

  it('places at the aim target, shows valid green & blocked red ghosts, pulses placed parts, and refuses to stack (#4832, #4839)', () => {
    vi.useFakeTimers();
    try {
      const h = harness(spec);
      // Closed: nothing is drawn.
      expect(h.lastBatchCount()).toBe(0);
      h.ctrl.setPanelOpen(true);
      const target = h.ctrl.getAim();
      expect(target.state).toBe('ok');
      // Open with a free target: valid green ghost preview sent, zero stored parts.
      expect(h.lastBatchCount()).toBe(1);
      expect(h.lastPreviewModes()).toEqual([BUILDING_PREVIEW_VALID]);
      expect(h.ctrl.getState().count).toBe(0);

      expect(h.ctrl.placeAtAim()).toBe(true);
      const state = h.ctrl.getState();
      expect(state.count).toBe(1);
      expect(state.parts.s[0]).toBeCloseTo((target.pos as RingPos).s, 6);
      expect(ahead(target.pos as RingPos, h.eye)).toBeGreaterThan(1);

      // Same aim again: blocked, nothing added, placed part pulses (3) and blocked preview shows red ghost (2).
      expect(h.ctrl.getAim().state).toBe('occupied');
      expect(h.lastBatchCount()).toBe(2);
      expect(h.lastPreviewModes()).toEqual([BUILDING_PREVIEW_PLACED, BUILDING_PREVIEW_BLOCKED]);
      expect(h.ctrl.placeAtAim()).toBe(false);
      expect(h.ctrl.getState().count).toBe(1);
      expect(h.lastBatchCount()).toBe(2);

      // Short confirmation pulse clears cleanly back to normal solid (0) while blocked red ghost stays (2).
      vi.advanceTimersByTime(BUILD_PLACED_PULSE_MS + 10);
      expect(h.lastPreviewModes()).toEqual([BUILDING_PREVIEW_NONE, BUILDING_PREVIEW_BLOCKED]);

      // Look somewhere else: free again, placed solid part (0) plus valid green ghost (1).
      h.setLook([Math.PI / 2, -0.5]);
      h.ctrl.setPanelOpen(true);
      expect(h.lastPreviewModes()).toEqual([BUILDING_PREVIEW_NONE, BUILDING_PREVIEW_VALID]);
      expect(h.ctrl.placeAtAim()).toBe(true);
      expect(h.ctrl.getState().count).toBe(2);
      expect(h.lastPreviewModes()).toEqual([
        BUILDING_PREVIEW_NONE,
        BUILDING_PREVIEW_PLACED,
        BUILDING_PREVIEW_BLOCKED,
      ]);

      // Closing the panel removes the ghost preview immediately.
      h.setLook([Math.PI, -0.5]);
      h.ctrl.setPanelOpen(true);
      expect(h.lastBatchCount()).toBe(3);
      h.ctrl.setPanelOpen(false);
      expect(h.lastBatchCount()).toBe(2);
      expect(h.lastPreviewModes()).toEqual([BUILDING_PREVIEW_NONE, BUILDING_PREVIEW_PLACED]);

      vi.advanceTimersByTime(BUILD_PLACED_PULSE_MS + 10);
      expect(h.lastPreviewModes()).toEqual([BUILDING_PREVIEW_NONE, BUILDING_PREVIEW_NONE]);
      h.ctrl.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
