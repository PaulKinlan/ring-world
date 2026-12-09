import { LOOK_PITCH_LIMIT_RAD, type RenderPass } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { FakeView } from '../frame/testing.ts';
import {
  buildWeatherTerminatorPreset,
  parseWeatherTerminatorWorkbenchQuery,
  WEATHER_TERMINATOR_WORKBENCH_PRESETS,
  WeatherTerminatorWorkbenchController,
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

describe('weather-terminator workbench controller (#2008)', () => {
  it('parses query options safely and builds all presets with finite parameters', () => {
    const parsed = parseWeatherTerminatorWorkbenchQuery(
      '?preset=dusk-gale&quality=high&play=0&t=1.25&mask=7&override=dawn&strength=heavy&fov=0.1',
    );
    expect(parsed.preset).toBe('dusk-gale');
    expect(parsed.quality).toBe('high');
    expect(parsed.playing).toBe(false);
    expect(parsed.dayFrac).toBeCloseTo(0.25, 6);
    expect(parsed.repairedMask).toBe(7);
    expect(parsed.overrideMode).toBe('dawn');
    expect(parsed.overrideStrength).toBe('heavy');
    expect(parsed.fovRad).toBe(0.25);

    const bad = parseWeatherTerminatorWorkbenchQuery('?preset=bogus&t=NaN&fov=inf&mask=NaN');
    expect(bad.preset).toBeUndefined();
    expect(bad.dayFrac).toBeUndefined();
    expect(bad.fovRad).toBeUndefined();
    expect(bad.repairedMask).toBeUndefined();

    expect(WEATHER_TERMINATOR_WORKBENCH_PRESETS.length).toBe(5);
    for (const p of WEATHER_TERMINATOR_WORKBENCH_PRESETS) {
      const built = buildWeatherTerminatorPreset(p.id);
      expect(built.id).toBe(p.id);
      expect(Number.isFinite(built.camera.h)).toBe(true);
      expect(Number.isFinite(built.camera.fovRad)).toBe(true);
    }
  });

  it('evaluates live/override/repaired presets cleanly in packPreview and respects camera/step guards', () => {
    const view = new FakeView();
    const ctrl = new WeatherTerminatorWorkbenchController({ preset: 'dawn-mist', view });

    const dawn = ctrl.packPreview();
    expect(dawn.phase).toBe('dawn');
    expect(dawn.wouldDraw).toBe(true);
    expect(dawn.uniforms[6]).toBe(1);
    for (let i = 0; i < dawn.uniforms.length; i++) {
      expect(Number.isFinite(dawn.uniforms[i])).toBe(true);
    }

    ctrl.applyPreset('dusk-gale');
    const dusk = ctrl.packPreview();
    expect(dusk.phase).toBe('dusk');
    expect(dusk.wouldDraw).toBe(true);
    expect(dusk.uniforms[6]).toBe(-1);

    ctrl.applyPreset('noon-clear');
    expect(ctrl.packPreview().wouldDraw).toBe(false);

    ctrl.applyPreset('vacuum-skip');
    expect(ctrl.packPreview().wouldDraw).toBe(false);

    // Artificial repaired segment switches between active mist and dark brownout skip.
    ctrl.applyPreset('artificial-repaired');
    expect(ctrl.packPreview().wouldDraw).toBe(true);
    ctrl.setRepairedMask(0);
    expect(ctrl.packPreview().wouldDraw).toBe(false);

    // Override mode switches noon frame cleanly into heavy dusk mist.
    ctrl.applyPreset('noon-clear');
    ctrl.setOverride('dusk', 'heavy');
    const overridden = ctrl.packPreview();
    expect(overridden.phase).toBe('dusk');
    expect(overridden.wouldDraw).toBe(true);
    expect(overridden.visual.mistDensity).toBeCloseTo(0.78, 5);

    // Orbit, zoom, setCamera, and step clamp/guard edge inputs cleanly.
    ctrl.orbit(0.2, 100);
    expect(ctrl.camera.pitch).toBeCloseTo(LOOK_PITCH_LIMIT_RAD, 6);
    ctrl.orbit(Number.NaN, -100);
    expect(ctrl.camera.pitch).toBeCloseTo(-LOOK_PITCH_LIMIT_RAD, 6);
    ctrl.zoom(10);
    expect(ctrl.camera.fovRad).toBe(2.0);
    ctrl.zoom(-10);
    expect(ctrl.camera.fovRad).toBe(0.25);

    const beforeFrac = ctrl.dayFrac;
    ctrl.setPlaying(false);
    ctrl.step(10);
    expect(ctrl.dayFrac).toBe(beforeFrac);
    ctrl.setPlaying(true);
    ctrl.setPlaybackSpeed(50);
    ctrl.step(Number.NaN);
    expect(ctrl.dayFrac).toBe(beforeFrac);
    ctrl.step(0.1);
    expect(ctrl.dayFrac).not.toBe(beforeFrac);
  });

  it('replays repairedMask & debugOverride on onPasses recovery and cleans up DOM bindings on destroy', () => {
    const ctrl = new WeatherTerminatorWorkbenchController({
      preset: 'artificial-repaired',
      overrideMode: 'dawn',
      overrideStrength: 'heavy',
    });

    const recorded: { mask: number[]; ov: unknown[] } = { mask: [], ov: [] };
    const mockPass = {
      name: 'weather-terminator',
      order: 325,
      lastDrawn: false,
      lastCoalesced: false,
      setRepairedMask(m: number) {
        recorded.mask.push(m);
      },
      setDebugOverride(ov: unknown) {
        recorded.ov.push(ov);
      },
    };
    ctrl.onPasses([{ name: 'other' } as RenderPass, mockPass as unknown as RenderPass]);
    expect(recorded.mask).toEqual([1]);
    expect(recorded.ov).toHaveLength(1);
    expect((recorded.ov[0] as { phase?: string }).phase).toBe('dawn');

    const pointerTarget = makeMockEventTarget();
    const keyboardTarget = makeMockEventTarget();
    const statsEl = { textContent: '' } as unknown as HTMLElement;
    const playButtonTarget = makeMockEventTarget();
    const playButton = {
      textContent: '',
      ...playButtonTarget,
    } as unknown as HTMLButtonElement;

    const unbind = ctrl.bindDomControls({
      pointerTarget,
      keyboardTarget,
      playButton,
      statsEl,
    });

    expect(statsEl.textContent).toContain('preset=artificial-repaired');
    expect(statsEl.textContent).not.toContain('<');

    // Editable target must ignore keyboard shortcuts.
    keyboardTarget.dispatchEvent({
      type: 'keydown',
      key: ' ',
      target: { tagName: 'INPUT' },
    } as unknown as Event);
    expect(ctrl.playing).toBe(true);

    // Non-editable target toggles playing & scrolls presets cleanly.
    keyboardTarget.dispatchEvent({
      type: 'keydown',
      key: ' ',
      target: { tagName: 'DIV' },
    } as unknown as Event);
    expect(ctrl.playing).toBe(false);

    keyboardTarget.dispatchEvent({
      type: 'keydown',
      key: '2',
      target: { tagName: 'DIV' },
    } as unknown as Event);
    expect(ctrl.presetId).toBe('dusk-gale');

    // Pointer drag + wheel zoom update camera.
    const yawBefore = ctrl.camera.yaw;
    const fovBefore = ctrl.camera.fovRad;
    pointerTarget.dispatchEvent({
      type: 'pointerdown',
      button: 0,
      clientX: 100,
      clientY: 100,
    } as unknown as Event);
    pointerTarget.dispatchEvent({
      type: 'pointermove',
      clientX: 150,
      clientY: 80,
    } as unknown as Event);
    pointerTarget.dispatchEvent({ type: 'pointerup' } as unknown as Event);
    pointerTarget.dispatchEvent({ type: 'wheel', deltaY: 100 } as unknown as Event);
    expect(ctrl.camera.yaw).not.toBe(yawBefore);
    expect(ctrl.camera.fovRad).toBeGreaterThan(fovBefore);

    // Teardown removes every listener cleanly.
    ctrl.destroy();
    unbind();
    expect(ctrl.destroyed).toBe(true);
    expect(pointerTarget.listenerCount('pointerdown')).toBe(0);
    expect(pointerTarget.listenerCount('wheel')).toBe(0);
    expect(keyboardTarget.listenerCount('keydown')).toBe(0);
    expect(playButtonTarget.listenerCount('click')).toBe(0);
  });
});
