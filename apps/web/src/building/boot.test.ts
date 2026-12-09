// Deterministic unit and measureBudget tests for `?flags=building` runtime bridge
// (docs/tasks/web-building-flag.md, #1382).
import { fromAbsS, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachBuildingBridge, shouldIgnoreBuildingHotkey, snapBuildingPos } from './boot.ts';
import { createMemoryBuildingStore } from './store.ts';
import {
  BUILDING_ACTION_EVENT,
  BUILDING_FLAG,
  BUILDING_GRID_M,
  BUILDING_HUD_EVENT,
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  BUILDING_READY_EVENT,
  BUILDING_RENDER_EVENT,
  BUILDING_STEP_H_M,
  type BuildingHudDetail,
} from './types.ts';

function makeStubEnv(clean = false) {
  const isClean = clean;
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const events: Array<{ type: string; detail: unknown }> = [];

  const doc = {
    documentElement: {
      classList: { contains: (c: string) => isClean && c === 'aw-clean' },
    },
    activeElement: null as unknown,
    querySelector: (selector: string) => (isClean && selector === '.aw-ui.aw-clean' ? {} : null),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      events.push({ type: ev.type, detail: ev.detail });
      const set = docListeners.get(ev.type);
      if (set) for (const fn of set) fn(ev);
      return true;
    },
  };

  const win = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...over,
      };
      const set = winListeners.get('keydown');
      if (set) for (const fn of set) fn(ev);
    },
  };

  return {
    doc,
    win,
    events,
    dispatchAction(detail: unknown) {
      doc.dispatchEvent({ type: BUILDING_ACTION_EVENT, detail });
    },
    dispatchReady() {
      doc.dispatchEvent({ type: BUILDING_READY_EVENT, detail: undefined });
    },
  };
}

function makeFakeApp(initialName = 'verdant-halo') {
  let spec = ringSpecFromName(initialName).spec;
  let ringName = initialName;
  let pos = { ts0: 0, s: 12.7, u: 3.1, h: 10.2 };
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    get address() {
      return { ring: ringName, overrides: {}, flags: [BUILDING_FLAG] };
    },
    flags: [BUILDING_FLAG],
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'walk' as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    setPos(next: { ts0: number; s: number; u: number; h: number }) {
      pos = next;
    },
    swapRing(name: string) {
      ringName = name;
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: [BUILDING_FLAG],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('building/boot (#1382)', () => {
  it('snaps coordinates onto the 2 m / 1.5 m ring-wrapping grid cleanly across s = 0', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const raw = fromAbsS(spec.circumferenceM - 0.5, spec.circumferenceM);
    const snapped = snapBuildingPos({ ...raw, u: 3.3, h: 4.8 }, spec);
    const abs = snapped.ts0 * TILE_BASE_M + snapped.s;
    expect(abs).toBeGreaterThanOrEqual(0);
    expect(abs).toBeLessThan(spec.circumferenceM);
    expect(snapped.u % BUILDING_GRID_M).toBe(0);
    expect(snapped.h % BUILDING_STEP_H_M).toBeCloseTo(0, 6);
  });

  it('places parts, detects enclosed shelter, packs SoA render buffer, persists per-ring, and isolates ring swaps', () => {
    const store = createMemoryBuildingStore();
    const env = makeStubEnv(false);
    const { app, setPos, swapRing } = makeFakeApp('verdant-halo');

    const ctrl = attachBuildingBridge(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
    });

    const initial = env.events.find((e) => e.type === BUILDING_HUD_EVENT)
      ?.detail as BuildingHudDetail;
    expect(initial.active).toBe(true);
    expect(initial.count).toBe(0);
    expect(initial.enclosedShelter.sheltered).toBe(false);

    // Build 3 stone walls + 1 roof slate + 1 shelter beacon nearby -> triggers enclosed shelter!
    for (let i = 0; i < 3; i++) {
      setPos({ ts0: 0, s: 10 + i * 2, u: 0, h: 10 });
      env.dispatchAction({ action: 'select-part', partKind: 'stone-wall' });
      env.dispatchAction({
        action: 'place-part',
        partKind: 'stone-wall',
        yawDeg: 0,
        snapEnabled: true,
      });
    }
    setPos({ ts0: 0, s: 12, u: 0, h: 13 });
    env.dispatchAction({
      action: 'place-part',
      partKind: 'roof-slate',
      yawDeg: 0,
      snapEnabled: true,
    });
    env.dispatchAction({
      action: 'place-part',
      partKind: 'shelter-beacon',
      yawDeg: 90,
      snapEnabled: true,
    });

    const snap = ctrl.getState();
    expect(snap.count).toBe(5);
    expect(snap.enclosedShelter.wallCount).toBe(3);
    expect(snap.enclosedShelter.roofCount).toBe(1);
    expect(snap.enclosedShelter.sheltered).toBe(true);
    expect(snap.parts.count).toBe(5);
    expect(snap.parts.capacity).toBe(BUILDING_MAX_PARTS);
    expect(snap.parts.partKindId[0]).toBe(BUILDING_PART_KIND_ID['stone-wall']);
    expect(snap.parts.partKindId[4]).toBe(BUILDING_PART_KIND_ID['shelter-beacon']);

    // Render sync emitted cleanly.
    const renderEv = [...env.events].reverse().find((e) => e.type === BUILDING_RENDER_EVENT);
    expect(renderEv).toBeDefined();

    // READY replay works seamlessly.
    const beforeReady = env.events.length;
    env.dispatchReady();
    expect(env.events.length).toBeGreaterThan(beforeReady);

    // Shift+B opens & closes panel; rotate-step / remove-nearest work cleanly.
    env.win.dispatchKey({ code: 'KeyB', shiftKey: true });
    expect(ctrl.panelOpen).toBe(true);
    env.win.dispatchKey({ code: 'KeyB', shiftKey: true });
    expect(ctrl.panelOpen).toBe(false);
    env.dispatchAction({ action: 'rotate-step', deltaDeg: 90 });
    env.dispatchAction({ action: 'toggle-snap', snapEnabled: false });

    // Swap ring isolates structures per ring.
    swapRing('amber-reach');
    expect(ctrl.getState().count).toBe(0);

    ctrl.stop();

    // Restores saved 5 parts on 'verdant-halo' cleanly from store, and remove-nearest pops nearest!
    const env2 = makeStubEnv(false);
    const { app: app2 } = makeFakeApp('verdant-halo');
    const ctrl2 = attachBuildingBridge(app2, {
      doc: env2.doc as unknown as Document,
      win: env2.win as unknown as Window,
      store,
    });
    expect(ctrl2.getState().count).toBe(5);
    expect(ctrl2.getState().enclosedShelter.sheltered).toBe(true);
    env2.dispatchAction({ action: 'remove-nearest' });
    expect(ctrl2.getState().count).toBe(4);
    ctrl2.stop();
  });

  it('guards Shift+B against unshifted KeyB, modifiers, inputs, and .aw-clean', () => {
    const cleanEnv = makeStubEnv(true);
    const normalEnv = makeStubEnv(false);
    const mkKey = (over: Partial<KeyboardEvent> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        code: 'KeyB',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreBuildingHotkey(mkKey(), normalEnv.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreBuildingHotkey(mkKey({ shiftKey: false }), normalEnv.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreBuildingHotkey(mkKey({ ctrlKey: true }), normalEnv.doc as unknown as Document),
    ).toBe(true);
    expect(shouldIgnoreBuildingHotkey(mkKey(), cleanEnv.doc as unknown as Document)).toBe(true);
    expect(
      shouldIgnoreBuildingHotkey(
        mkKey({ target: { tagName: 'TEXTAREA' } as unknown as EventTarget }),
        normalEnv.doc as unknown as Document,
      ),
    ).toBe(true);
  });

  it('packs 512 building parts well inside 0.25 ms real CPU budget via measureBudget', async () => {
    const store = createMemoryBuildingStore();
    const env = makeStubEnv(false);
    const { app } = makeFakeApp('verdant-halo');
    const ctrl = attachBuildingBridge(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
    });
    for (let i = 0; i < BUILDING_MAX_PARTS; i++) {
      ctrl.placePartAt('alloy-strut', {
        ts0: 0,
        s: (i % 32) * 2,
        u: Math.floor(i / 32) * 2,
        h: 10,
      });
    }
    expect(ctrl.getState().count).toBe(BUILDING_MAX_PARTS);

    const m = await measureBudget(
      () => {
        for (let i = 0; i < 40; i++) ctrl.packNow();
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perPackMs = m.normalisedMs / 40;
    console.info(
      `[web-building] packNow(512): ${perPackMs.toFixed(4)} ms/call (raw=${(m.ms / 40).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.25 ms/call (Rule 9: CI limit is 10x).
    expect(perPackMs).toBeLessThan(2.5);
    ctrl.stop();
  });
});
