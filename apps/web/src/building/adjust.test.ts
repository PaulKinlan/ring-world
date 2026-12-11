// Moving and adjusting a placed part (#4833): aim at a part to pick it up, turn it or remove
// it, instead of only removing whichever part is nearest the player.
import type { RingPos } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { buildAdjustLabel, buildMoveLabel, partIndexAtAim } from './aim.ts';
import { attachBuildingBridge } from './boot.ts';
import type { BuildingPartRecord } from './types.ts';

const { spec } = ringSpecFromName('build-adjust-test', { ringClass: 'small' });
const ctx = ringContext(spec);
const C = spec.circumferenceM;

function part(pos: RingPos, yawRad = 0, kind: BuildingPartRecord['kind'] = 'stone-wall') {
  return { id: 1, kind, pos, yawRad } as BuildingPartRecord;
}

describe('partIndexAtAim', () => {
  const at: RingPos = { ts0: 0, s: 500, u: 100, h: 3 };
  it('finds the part in the aimed cell whatever its kind or facing, newest first', () => {
    const parts = [part(at), part({ ...at, s: 520 }), part(at, Math.PI / 2, 'roof-slate')];
    expect(partIndexAtAim(parts, at, C)).toBe(2);
    expect(partIndexAtAim(parts, { ...at, s: 520 }, C)).toBe(1);
  });
  it('finds nothing in an empty cell or with no target', () => {
    expect(partIndexAtAim([part(at)], { ...at, s: 506 }, C)).toBe(-1);
    expect(partIndexAtAim([part(at)], null, C)).toBe(-1);
  });
});

describe('adjust labels', () => {
  it('say in words what can be done with the aimed part and with a held one', () => {
    expect(buildAdjustLabel('stone-wall')).toBe(
      'Stone wall · E to pick up · R to turn · Del to remove',
    );
    expect(buildMoveLabel('stone-wall', true)).toBe(
      'Moving stone wall · B to put it down · Esc to put it back',
    );
    expect(buildMoveLabel('stone-wall', false)).toBe(
      "Moving stone wall · can't go here · Esc to put it back",
    );
  });
});

describe('attachBuildingBridge adjusting placed parts', () => {
  function harness() {
    const eye: RingPos = { ts0: 0, s: 500, u: 100, h: heightAt(ctx, 0, 500, 100) + 1.7 };
    let look: [number, number] = [0, -0.5];
    const app = {
      spec,
      flags: ['building'],
      readLiveView: () => ({ tick: 1, pos: eye, look }),
      readCurrentView: () => ({ pos: eye, look, timeS: 0, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;
    const ctrl = attachBuildingBridge(app, {
      enableAudio: false,
      storage: null,
      store: { load: () => null, save: () => {}, clear: () => {} } as never,
      renderPort: { postMessage() {}, close() {} } as unknown as MessagePort,
    });
    ctrl.setPanelOpen(true);
    return {
      ctrl,
      look(next: [number, number]) {
        look = next;
      },
      s: () => Array.from(ctrl.getState().parts.s.slice(0, ctrl.getState().count)),
    };
  }
  const AHEAD: [number, number] = [0, -0.5];
  const SIDE: [number, number] = [Math.PI / 2, -0.5];

  it('knows which part is aimed at', () => {
    const h = harness();
    expect(h.ctrl.getAimedPart()).toBeNull();
    h.ctrl.placeAtAim();
    expect(h.ctrl.getAimedPart()).toMatchObject({ kind: 'stone-wall', yawDeg: 0 });
    h.look(SIDE);
    expect(h.ctrl.getAimedPart()).toBeNull();
    h.ctrl.stop();
  });

  it('picks the aimed part up, puts it down somewhere else, and undo takes it back', () => {
    const h = harness();
    h.ctrl.placeAtAim();
    const [from] = h.s();
    expect(h.ctrl.pickUpAimed()).toBe(true);
    expect(h.ctrl.getState().count).toBe(0);
    expect(h.ctrl.getHeldPart()).toMatchObject({ kind: 'stone-wall' });
    // Nothing else to pick up while holding one.
    expect(h.ctrl.pickUpAimed()).toBe(false);

    h.look(SIDE);
    expect(h.ctrl.placeAtAim()).toBe(true);
    expect(h.ctrl.getHeldPart()).toBeNull();
    expect(h.ctrl.getState().count).toBe(1);
    expect(h.s()[0]).not.toBeCloseTo(from as number, 3);

    // Undo after a move puts the part back where it was, it does not delete it.
    expect(h.ctrl.undoLastPart()).toBe(true);
    expect(h.ctrl.getState().count).toBe(1);
    expect(h.s()[0]).toBeCloseTo(from as number, 6);
    h.ctrl.stop();
  });

  it('puts a held part back on Esc (cancelMove) and when Build is closed', () => {
    const h = harness();
    h.ctrl.placeAtAim();
    const [from] = h.s();
    h.ctrl.pickUpAimed();
    h.look(SIDE);
    expect(h.ctrl.cancelMove()).toBe(true);
    expect(h.s()).toEqual([from]);
    expect(h.ctrl.cancelMove()).toBe(false);

    h.look(AHEAD);
    h.ctrl.pickUpAimed();
    h.ctrl.setPanelOpen(false);
    expect(h.ctrl.getHeldPart()).toBeNull();
    expect(h.s()).toEqual([from]);
    h.ctrl.stop();
  });

  it('turns the aimed part in place', () => {
    const h = harness();
    h.ctrl.placeAtAim();
    expect(h.ctrl.rotateAimed()).toBe(true);
    expect(h.ctrl.getState().count).toBe(1);
    expect(h.ctrl.getAimedPart()).toMatchObject({ kind: 'stone-wall', yawDeg: 90 });
    h.look(SIDE);
    expect(h.ctrl.rotateAimed()).toBe(false);
    h.ctrl.stop();
  });

  it('removes the part aimed at, one at a time', () => {
    const h = harness();
    h.ctrl.placeAtAim();
    h.look(SIDE);
    h.ctrl.placeAtAim();
    expect(h.ctrl.getState().count).toBe(2);
    const [first, second] = h.s();
    // Still aiming at the second part: that is the one that goes, wherever the player stands.
    expect(h.ctrl.removeAimed()).toBe(true);
    expect(h.s()).toEqual([first]);
    expect(second).not.toBe(first);
    h.look(AHEAD);
    expect(h.ctrl.removeAimed()).toBe(true);
    expect(h.s()).toEqual([]);
    h.look(SIDE);
    expect(h.ctrl.removeAimed()).toBe(false);
    h.ctrl.stop();
  });
});
