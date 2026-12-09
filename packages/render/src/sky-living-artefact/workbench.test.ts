import { LOOK_PITCH_LIMIT_RAD, type RenderPass } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { FakeView } from '../frame/testing.ts';
import { MAX_ENVELOPE_HZ } from './schedule.ts';
import {
  buildSkyLivingArtefactPreset,
  parseSkyLivingArtefactWorkbenchQuery,
  SKY_LIVING_ARTEFACT_WORKBENCH_PRESETS,
  SkyLivingArtefactWorkbenchController,
} from './workbench.ts';

function makeMockEventTarget(): EventTarget & { listenerCount(type: string): number } {
  const map = new Map<string, Set<EventListenerOrEventListenerObject>>();
  return {
    addEventListener(type: string, fn: EventListenerOrEventListenerObject | null) {
      if (!fn) return;
      let set = map.get(type);
      if (!set) {
        set = new Set();
        map.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListenerOrEventListenerObject | null) {
      if (!fn) return;
      map.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event): boolean {
      const set = map.get(ev.type);
      if (!set) return true;
      for (const fn of [...set]) {
        if (typeof fn === 'function') fn.call(this, ev);
        else fn.handleEvent(ev);
      }
      return !ev.defaultPrevented;
    },
    listenerCount(type: string): number {
      return map.get(type)?.size ?? 0;
    },
  };
}

describe('sky-living-artefact workbench controller (#2008)', () => {
  it('parses query options safely and builds all presets with valid aimed cameras', () => {
    const parsed = parseSkyLivingArtefactWorkbenchQuery(
      '?preset=fault-discharge&condition=failing&focus=fault&quality=low&play=0&t=12.5&fov=5',
    );
    expect(parsed.preset).toBe('fault-discharge');
    expect(parsed.conditionOverride).toBe('failing');
    expect(parsed.focusKind).toBe('fault');
    expect(parsed.quality).toBe('low');
    expect(parsed.playing).toBe(false);
    expect(parsed.timeS).toBe(12.5);
    expect(parsed.fovRad).toBe(2.0);

    const cleared = parseSkyLivingArtefactWorkbenchQuery('?condition=none&preset=bad&t=NaN');
    expect(cleared.conditionOverride).toBeNull();
    expect(cleared.preset).toBeUndefined();
    expect(cleared.timeS).toBeUndefined();

    expect(SKY_LIVING_ARTEFACT_WORKBENCH_PRESETS.length).toBe(5);
    for (const p of SKY_LIVING_ARTEFACT_WORKBENCH_PRESETS) {
      const built = buildSkyLivingArtefactPreset(p.id);
      expect(built.id).toBe(p.id);
      expect(Number.isFinite(built.camera.yaw)).toBe(true);
      expect(Number.isFinite(built.camera.pitch)).toBe(true);
    }
  });

  it('evaluates macro-signals, aims at requested signal kinds, and keeps WCAG envelope <= 0.25 Hz', () => {
    const view = new FakeView();
    const ctrl = new SkyLivingArtefactWorkbenchController({ preset: 'wrecked-squares', view });

    const wrecked = ctrl.packPreview();
    expect(wrecked.effectiveCondition).toBe('wrecked');
    expect(wrecked.activeTotal).toBeGreaterThan(0);
    expect(wrecked.visibleCount).toBeGreaterThan(0);
    expect(wrecked.wouldDraw).toBe(true);
    expect(wrecked.maxEnvelopeHz).toBeLessThanOrEqual(MAX_ENVELOPE_HZ);

    // Focusing rim vents or thrusters aims cleanly inside camera frustum.
    ctrl.applyPreset('failing-vents');
    expect(ctrl.aimAtSignal('vent')).toBe(true);
    const ventsPreview = ctrl.packPreview();
    expect(ventsPreview.counts.vents).toBeGreaterThan(0);
    expect(ventsPreview.visibleCount).toBeGreaterThan(0);

    // Artificial ring exposes fault discharge wisps cleanly.
    ctrl.applyPreset('fault-discharge');
    expect(ctrl.aimAtSignal('fault')).toBe(true);
    const faultPreview = ctrl.packPreview();
    expect(faultPreview.counts.faults).toBeGreaterThan(0);
    expect(faultPreview.visibleCount).toBeGreaterThan(0);

    // Weathered suppresses rim vents while keeping beacons & thrusters active.
    ctrl.applyPreset('weathered-quiet');
    const weathered = ctrl.packPreview();
    expect(weathered.counts.vents).toBe(0);
    expect(weathered.activeTotal).toBeGreaterThan(0);

    // Pristine fast-skip emits zero signals.
    ctrl.applyPreset('pristine-skip');
    const pristine = ctrl.packPreview();
    expect(pristine.activeTotal).toBe(0);
    expect(pristine.visibleCount).toBe(0);
    expect(pristine.wouldDraw).toBe(false);

    // Condition override activates signals on an otherwise pristine ring.
    ctrl.setConditionOverride('wrecked');
    const overridden = ctrl.packPreview();
    expect(overridden.effectiveCondition).toBe('wrecked');
    expect(overridden.activeTotal).toBeGreaterThan(0);

    // Camera / clock / NaN guards.
    ctrl.orbit(0.15, 999);
    expect(ctrl.camera.pitch).toBeCloseTo(LOOK_PITCH_LIMIT_RAD, 6);
    ctrl.zoom(-100);
    expect(ctrl.camera.fovRad).toBe(0.25);
    const t0 = ctrl.timeS;
    ctrl.setPlaying(false);
    ctrl.step(1.0);
    expect(ctrl.timeS).toBe(t0);
    ctrl.setPlaying(true);
    ctrl.setPlaybackSpeed(10);
    ctrl.step(Number.NaN);
    expect(ctrl.timeS).toBe(t0);
    ctrl.step(0.1);
    expect(ctrl.timeS).toBeGreaterThan(t0);
  });

  it('replays conditionOverride on onPasses recovery and removes all DOM listeners on destroy', () => {
    const ctrl = new SkyLivingArtefactWorkbenchController({
      preset: 'pristine-skip',
      conditionOverride: 'failing',
    });

    const recorded: unknown[] = [];
    const mockPass = {
      name: 'sky-living-artefact',
      order: 266,
      lastDrawCalls: 0,
      setDebugOverride(ov: unknown) {
        recorded.push(ov);
      },
    };
    ctrl.onPasses([{ name: 'sky' } as RenderPass, mockPass as unknown as RenderPass]);
    expect(recorded).toEqual([{ condition: 'failing' }]);

    const pointerTarget = makeMockEventTarget();
    const keyboardTarget = makeMockEventTarget();
    const statsEl = { textContent: '' } as unknown as HTMLElement;
    const aimButtonTarget = makeMockEventTarget();
    const aimButton = aimButtonTarget as unknown as HTMLButtonElement;

    const unbind = ctrl.bindDomControls({
      pointerTarget,
      keyboardTarget,
      aimButton,
      statsEl,
    });

    expect(statsEl.textContent).toContain('cond=failing');
    expect(statsEl.textContent).toContain('hz<=0.25');
    expect(statsEl.textContent).not.toMatch(/<\/?[a-z]/i);

    // Input element target suppresses hotkey.
    keyboardTarget.dispatchEvent({
      type: 'keydown',
      key: 'q',
      target: { tagName: 'SELECT' },
    } as unknown as Event);
    expect(ctrl.quality).toBe('high');

    // Real keydown toggles quality, aims signal, and selects presets.
    keyboardTarget.dispatchEvent({
      type: 'keydown',
      key: 'q',
      target: { tagName: 'CANVAS' },
    } as unknown as Event);
    expect(ctrl.quality).toBe('low');

    keyboardTarget.dispatchEvent({
      type: 'keydown',
      key: '3',
      target: { tagName: 'CANVAS' },
    } as unknown as Event);
    expect(ctrl.presetId).toBe('fault-discharge');

    ctrl.destroy();
    unbind();
    expect(ctrl.destroyed).toBe(true);
    expect(pointerTarget.listenerCount('pointerdown')).toBe(0);
    expect(keyboardTarget.listenerCount('keydown')).toBe(0);
    expect(aimButtonTarget.listenerCount('click')).toBe(0);
  });
});
