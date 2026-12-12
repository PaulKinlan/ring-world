import { describe, expect, it } from 'vitest';
import type {
  HullWalkCommand,
  HullWalkRenderView,
  HullWalkUpdate,
  MainToRender,
  MainToSim,
  SimToMain,
} from './index.ts';
import { isMessage, PROTOCOL_VERSION } from './messages.ts';

describe('hull-walk message contract (Refs #4954)', () => {
  it('validates MainToSim hullWalk, SimToMain hullWalkState, and MainToRender setHullView envelopes', () => {
    const cmd: HullWalkCommand = {
      op: 'setComfort',
      comfort: { reducedMotion: true, showFloorGrid: true, fixedHorizon: true },
    };
    const toSim: MainToSim = { v: PROTOCOL_VERSION, type: 'hullWalk', ...cmd };
    expect(isMessage(toSim)).toBe(true);

    const update: HullWalkUpdate = {
      state: {
        active: true,
        phase: 'drifting',
        footPos: { ts0: 0, s: 12, u: 0, h: -540 },
        eyePos: { ts0: 0, s: 12, u: 0, h: -541.65 },
        deckH: -520,
        driftElapsedS: 1.5,
        driftDistanceM: 20,
        radialSeparationM: 20,
        tetherProgress: 0,
        lastReleaseReason: 'jump',
        canExitAtHatch: false,
        outwardGravityG: 1,
        holdLoad: 1,
        lastHatchId: 'hh:0:0',
        surfaceMaterial: 'plate',
      },
      events: [{ type: 'released', reason: 'jump', hatchId: 'hh:0:0', timeS: 42 }],
    };
    const fromSim: SimToMain = { v: PROTOCOL_VERSION, type: 'hullWalkState', ...update };
    expect(isMessage(fromSim)).toBe(true);

    const view: HullWalkRenderView = {
      active: true,
      pos: { ts0: 0, s: 12, u: 0, h: -541.65 },
      deckH: -520,
      yaw: 0,
      pitch: -0.2,
      hatches: [{ pos: { ts0: 0, s: 0, u: 0 }, radiusM: 4.5 }],
      lampOn: true,
    };
    const toRender: MainToRender = { v: PROTOCOL_VERSION, type: 'setHullView', view };
    const toRenderClear: MainToRender = { v: PROTOCOL_VERSION, type: 'setHullView', view: null };
    expect(isMessage(toRender)).toBe(true);
    expect(isMessage(toRenderClear)).toBe(true);
  });
});
