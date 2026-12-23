// Deterministic unit and measureBudget tests for `?flags=building` runtime bridge
// (docs/tasks/web-building-flag.md, #1382, #1527).
import type {
  BuildingAudioHandle,
  BuildingAudioParams,
  StartBuildingAudioOptions,
} from '@arcward/audio';
import { fromAbsS, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { A11Y_SETTINGS_CHANGE_EVENT, AUDIO_SOUNDSCAPE_CUE_EVENT } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { AUDIO_A11Y_SETTINGS_EVENT, AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import * as sidekickFlag from '../flags/sidekick.ts';
import { registerSharedEditsHost } from '../shared-edits/player-tools.ts';
import { SHARED_EDITS_DELTA_EVENT } from '../shared-edits/types.ts';
import {
  computeBuildingAcoustics,
  computeBuildingPartPan,
  createBuildingAudioBridge,
} from './audio.ts';
import { attachBuildingBridge, shouldIgnoreBuildingHotkey, snapBuildingPos } from './boot.ts';
import { createMemoryBuildingStore, sanitizeBuildingRecord } from './store.ts';
import {
  BUILDING_ACTION_EVENT,
  BUILDING_AUDIO_CUE_EVENT,
  BUILDING_FLAG,
  BUILDING_GRID_M,
  BUILDING_HUD_EVENT,
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  BUILDING_PART_KINDS,
  BUILDING_READY_EVENT,
  BUILDING_RENDER_EVENT,
  BUILDING_STEP_H_M,
  type BuildingHudDetail,
  type BuildingPartRecord,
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
    dispatchPointerDown() {
      const set = winListeners.get('pointerdown');
      if (set) for (const fn of set) fn({ type: 'pointerdown' });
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
  it.each(['filter', 'reset', 'rollback'])('keeps local-only parts on shared %s', (reason) => {
    const { app } = makeFakeApp();
    const env = makeStubEnv();
    const doc = env.doc as unknown as Document;
    const ctrl = attachBuildingBridge(
      { ...app, flags: ['building', 'sidekick', 'sidekick-build'] },
      {
        doc,
        win: env.win as unknown as Window,
        sharedMode: true,
        store: createMemoryBuildingStore(),
      },
    );
    const ringKey = ctrl.getState().ringKey;
    const unregister = registerSharedEditsHost(doc, {
      ringKey: () => ringKey,
      authorId: () => 'p_alice',
      verifiedAuthorId: () => null,
      activeOps: () => [],
      submitEdit: () => {},
    });
    const pos = { ts0: 0, s: 10, u: 0, h: 10 };
    expect(ctrl.placePartAt('arch', pos)).toBe(true);
    expect(ctrl.placePartAt('stone-wall', { ...pos, s: 14 })).toBe(true);
    expect(ctrl.placePartAt('stone-wall', { ...pos, s: 18 }, 0, 2)).toBe(true);
    env.doc.dispatchEvent({ type: SHARED_EDITS_DELTA_EVENT, detail: { reason, ringKey } });
    const { parts } = ctrl.getState();
    expect(parts.count).toBe(2);
    expect(parts.partKindId[0]).toBe(BUILDING_PART_KIND_ID.arch);
    expect(parts.partKindId[1]).toBe(BUILDING_PART_KIND_ID['stone-wall']);
    expect(parts.mat?.[1]).toBe(2);
    unregister();
    ctrl.stop();
  });

  it('does not treat an unregistered URL token as a resolved feature', () => {
    const { app } = makeFakeApp();
    const ctrl = attachBuildingBridge(
      { ...app, flags: ['building', 'sidekick', 'sidekick-build'] },
      { registeredFlags: [], store: createMemoryBuildingStore() },
    );
    expect(ctrl.placePartAt('arch', { ts0: 0, s: 10, u: 0, h: 10 })).toBe(false);
    ctrl.stop();
  });
  it('gates direct choices, placement and both cycle directions, not saved materials', () => {
    const store = createMemoryBuildingStore();
    const pos = { ts0: 0, s: 10, u: 0, h: 10 };
    for (const flags of [
      ['building', 'sidekick', 'sidekick-build'],
      ['building'],
      ['building', 'sidekick'],
      ['building', 'sidekick-build'],
      ['sidekick', 'sidekick-build'],
    ]) {
      const expanded = flags.length === 3;
      const env = makeStubEnv(false);
      const { app } = makeFakeApp();
      const ctrl = attachBuildingBridge(
        { ...app, flags },
        {
          doc: env.doc as unknown as Document,
          win: env.win as unknown as Window,
          store,
        },
      );
      const hud = () =>
        env.events.filter((e) => e.type === BUILDING_HUD_EVENT).at(-1)?.detail as BuildingHudDetail;
      if (flags.includes('building')) {
        if (!ctrl.panelOpen) env.win.dispatchKey({ code: 'KeyB', shiftKey: true });
        env.dispatchAction({ action: 'select-part', partKind: 'timber-beam' });
        env.win.dispatchKey({ code: 'BracketLeft' });
        expect(hud().selectedPart).toBe(expanded ? 'canopy' : 'shelter-beacon');
        env.win.dispatchKey({ code: 'BracketRight' });
        expect(hud().selectedPart).toBe('timber-beam');
        env.dispatchAction({ action: 'select-part', partKind: 'arch' });
        expect(hud().selectedPart).toBe(expanded ? 'arch' : 'timber-beam');
        expect(hud().unlockedKinds).toEqual(BUILDING_PART_KINDS.slice(0, expanded ? 20 : 5));
        const before = ctrl.getState().count;
        env.dispatchAction({ action: 'place-part', partKind: 'arch', mat: expanded ? 3 : 1 });
        expect(ctrl.getState().count).toBe(before);
      } else expect(ctrl.placePartAt('stone-wall', pos)).toBe(false);
      expect(ctrl.placePartAt('arch', pos, 0, 99)).toBe(false);
      expect(ctrl.placePartAt('arch', pos, 0, 1)).toBe(expanded);
      if (flags.includes('building')) {
        expect(ctrl.getState().parts.partKindId[0]).toBe(9);
        expect(ctrl.getState().parts.mat?.[0]).toBe(1);
      }
      if (expanded) {
        for (const [id, kind] of BUILDING_PART_KINDS.entries()) {
          env.dispatchAction({ action: 'select-part', partKind: kind, mat: 2 });
          expect(hud()).toMatchObject({ selectedPart: kind, selectedMat: 2 });
          expect(ctrl.placePartAt(kind, { ...pos, s: 12 + id * 2 }, 0, 2)).toBe(true);
          expect(ctrl.getState().parts.partKindId[id + 1]).toBe(id);
        }
      }
      ctrl.stop();
    }
  });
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
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perPackMs = m.normalisedMs / 40;
    console.info(
      `[web-building] packNow(512): ${perPackMs.toFixed(4)} ms/call (raw=${(m.ms / 40).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.25 ms/call (Rule 9: CI limit is 10x).
    expect(perPackMs).toBeLessThan(2.5);
    ctrl.stop();
  });

  it('keeps AudioWorklet gesture-gated, tracks enclosure/a11y/vacuum params, dispatches WCAG captions, and cleans up (#1527)', () => {
    const store = createMemoryBuildingStore();
    const env = makeStubEnv(false);
    const { app, setPos, swapRing } = makeFakeApp('verdant-halo');

    const created: Array<{
      seed: unknown;
      active: boolean | undefined;
      volume: number | undefined;
      params: Partial<BuildingAudioParams>[];
      volumes: number[];
      placements: Array<{ kind: string; pan: number; enclosed: boolean }>;
      removals: Array<{ kind: string; pan: number }>;
      stopped: number;
    }> = [];

    const ctrl = attachBuildingBridge(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
      storage: null,
      createAudio: (_spec, opts: StartBuildingAudioOptions): BuildingAudioHandle => {
        const rec = {
          seed: opts.seed,
          active: opts.active,
          volume: opts.volume,
          params: [opts.initialParams ?? {}],
          volumes: [] as number[],
          placements: [] as Array<{ kind: string; pan: number; enclosed: boolean }>,
          removals: [] as Array<{ kind: string; pan: number }>,
          stopped: 0,
        };
        created.push(rec);
        let isActive = Boolean(opts.active);
        const handle: BuildingAudioHandle = {
          ready: Promise.resolve(),
          output: null,
          underruns: null,
          get active() {
            return isActive;
          },
          setActive(a) {
            isActive = a;
            rec.active = a;
          },
          setVolume(v) {
            rec.volumes.push(v);
          },
          setParams(p) {
            rec.params.push({ ...p });
          },
          triggerPlacement(kind, pan = 0, enclosed = false) {
            isActive = true;
            rec.placements.push({ kind, pan, enclosed });
            opts.onCue?.({
              kind,
              action: 'place',
              pan,
              enclosed,
              caption: `${kind} placed${enclosed ? ' — shelter enclosed' : ''}`,
            });
          },
          triggerRemoval(kind, pan = 0) {
            isActive = true;
            rec.removals.push({ kind, pan });
            opts.onCue?.({
              kind,
              action: 'remove',
              pan,
              enclosed: false,
              caption: `${kind} removed`,
            });
          },
          stats: async () => ({ blocks: 0, activeTriggers: 0, totalTriggers: 0, underruns: null }),
          stop() {
            isActive = false;
            rec.stopped++;
          },
        };
        return handle;
      },
    });

    // Zero audio context/worklet instantiated before first user gesture!
    expect(created).toHaveLength(0);

    // Pre-gesture programmatic place still emits WCAG caption once without booting Web Audio.
    setPos({ ts0: 0, s: 10, u: 0, h: 10 });
    ctrl.placePartAt('stone-wall', { ts0: 0, s: 10, u: 0, h: 10 });
    expect(created).toHaveLength(0);
    expect(env.events.filter((e) => e.type === BUILDING_AUDIO_CUE_EVENT)).toHaveLength(1);
    expect(env.events.filter((e) => e.type === AUDIO_SOUNDSCAPE_CUE_EVENT)).toHaveLength(1);

    // First user gesture unlocks AudioWorklet handle cleanly with existing saved parts active.
    env.win.dispatchPointerDown();
    expect(created).toHaveLength(1);
    expect(created[0]?.active).toBe(true);
    expect(created[0]?.seed).toBe(app.spec?.seed);

    // Build remaining enclosure parts -> shelter becomes enclosed, sanctuary acoustics & beacon warmth update.
    for (let i = 0; i < 2; i++) {
      setPos({ ts0: 0, s: 12 + i * 2, u: 0, h: 10 });
      env.dispatchAction({
        action: 'place-part',
        partKind: 'stone-wall',
        yawDeg: 0,
        snapEnabled: true,
      });
    }
    env.dispatchAction({
      action: 'place-part',
      partKind: 'roof-slate',
      yawDeg: 0,
      snapEnabled: true,
    });
    env.dispatchAction({
      action: 'place-part',
      partKind: 'shelter-beacon',
      yawDeg: 0,
      snapEnabled: true,
    });
    const h0 = created[0];
    const lastParams = h0?.params.at(-1);
    if (!h0 || !lastParams) throw new Error('expected unlocked AudioWorklet handle and params');
    expect(h0.placements.at(-1)?.enclosed).toBe(true);
    expect(lastParams.shelterEnclosure).toBe(1);
    expect(lastParams.beaconWarmth).toBeGreaterThan(0.5);
    expect(lastParams.windStrength).toBeGreaterThan(0);

    // Live a11y changes route into mono + volume smoothly.
    env.doc.dispatchEvent({
      type: A11Y_SETTINGS_CHANGE_EVENT,
      detail: { monoAudio: true, effectsGain: 0.4 },
    });
    expect(h0.params.at(-1)?.mono).toBe(true);
    expect(h0.volumes.at(-1)).toBeCloseTo(0.22, 6);

    // Removal triggers exactly 1 cue pair.
    const cuesBeforeRemove = env.events.filter((e) => e.type === AUDIO_SOUNDSCAPE_CUE_EVENT).length;
    env.dispatchAction({ action: 'remove-nearest' });
    expect(h0.removals).toHaveLength(1);
    expect(
      env.events.filter((e) => e.type === AUDIO_SOUNDSCAPE_CUE_EVENT).length - cuesBeforeRemove,
    ).toBe(1);

    // Ring swap stops previous handle cleanly and restarts on next ring with updated seed.
    swapRing('pale-ash');
    expect(h0.stopped).toBe(1);
    expect(created).toHaveLength(2);
    expect(created[1]?.seed).toBe(app.spec?.seed);

    ctrl.stop();
    expect(created[1]?.stopped).toBe(1);
  });

  it('computes seam-wrapped viewer-relative pan, vacuum wind=0, and acoustic sync within Rule-9 budget', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const viewPos = { ts0: 0, s: 2, u: 0, h: 10 };
    const rightPos = fromAbsS(spec.circumferenceM - 1, spec.circumferenceM);
    // Part at u = +4 sits strictly to the right at yaw = 0, shifting left at yaw = PI.
    expect(
      computeBuildingPartPan({ ...rightPos, u: 4, h: 10 }, viewPos, 0, spec.circumferenceM),
    ).toBeGreaterThan(0.4);
    expect(
      computeBuildingPartPan({ ...rightPos, u: 4, h: 10 }, viewPos, Math.PI, spec.circumferenceM),
    ).toBeLessThan(-0.4);

    // Vacuum ring zeroes windStrength and reports airDensity <= 0.005.
    const vacuumSpec = { ...spec, atmosphere: { ...spec.atmosphere, density: 0 } };
    const vacOut = computeBuildingAcoustics(
      [],
      { sheltered: false, shelterCenter: null, radiusM: 0, wallCount: 0, roofCount: 0 },
      vacuumSpec,
      viewPos,
      false,
    );
    expect(vacOut.windStrength).toBe(0);
    expect(vacOut.airDensity).toBe(0);

    // Benchmark 512-part acoustic parameter derivation cleanly via measureBudget.
    const parts512: BuildingPartRecord[] = Array.from({ length: BUILDING_MAX_PARTS }, (_, i) => ({
      id: i + 1,
      kind: i % 8 === 0 ? 'shelter-beacon' : 'stone-wall',
      kindId:
        i % 8 === 0 ? BUILDING_PART_KIND_ID['shelter-beacon'] : BUILDING_PART_KIND_ID['stone-wall'],
      pos: { ts0: 0, s: (i % 32) * 2, u: Math.floor(i / 32) * 2, h: 10 },
      yawRad: 0,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      enclosed: false,
      patina: 0,
      seed: i + 1,
      createdTick: 0,
    }));
    const shelter = {
      sheltered: true,
      shelterCenter: viewPos,
      radiusM: 12,
      wallCount: 400,
      roofCount: 60,
    };
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 40; i++)
          computeBuildingAcoustics(parts512, shelter, spec, viewPos, false);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = m.normalisedMs / 40;
    console.info(
      `[web-building] computeBuildingAcoustics(512): ${perCallMs.toFixed(4)} ms/call (raw=${(m.ms / 40).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 0.25 ms/call (Rule 9: CI limit is 10x).
    expect(perCallMs).toBeLessThan(2.5);
  });

  it('detects enclosed shelter away from an earlier stray beacon, assigns unique IDs across removals, guards non-finite pos, and deduplicates saved IDs (#1708)', () => {
    const store = createMemoryBuildingStore();
    const env = makeStubEnv(false);
    const { app, setPos } = makeFakeApp('verdant-halo');
    const ctrl = attachBuildingBridge(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      store,
    });

    // Place a stray beacon far away first (0, 0), then build a complete shelter at s = 100 m.
    expect(ctrl.placePartAt('shelter-beacon', { ts0: 0, s: 0, u: 0, h: 10 })).toBe(true);
    expect(ctrl.placePartAt('stone-wall', { ts0: 0, s: 100, u: 0, h: 10 })).toBe(true);
    expect(ctrl.placePartAt('stone-wall', { ts0: 0, s: 102, u: 0, h: 10 })).toBe(true);
    expect(ctrl.placePartAt('stone-wall', { ts0: 0, s: 104, u: 0, h: 10 })).toBe(true);
    expect(ctrl.placePartAt('stone-wall', { ts0: 0, s: 106, u: 0, h: 10 })).toBe(true);
    expect(ctrl.placePartAt('roof-slate', { ts0: 0, s: 102, u: 0, h: 13 })).toBe(true);

    const snap = ctrl.getState();
    expect(snap.enclosedShelter.sheltered).toBe(true);
    expect(snap.enclosedShelter.wallCount).toBe(4);
    expect(snap.enclosedShelter.roofCount).toBe(1);

    // Non-finite positions are rejected cleanly without mutating state.
    expect(ctrl.placePartAt('stone-wall', { ts0: Number.NaN, s: 0, u: 0, h: 10 })).toBe(false);
    expect(ctrl.getState().count).toBe(6);

    // Removing the stray beacon and placing a new part assigns a unique monotonic ID (no collision with ID 6).
    setPos({ ts0: 0, s: 0, u: 0, h: 10 });
    env.dispatchAction({ action: 'remove-nearest' });
    expect(ctrl.placePartAt('alloy-strut', { ts0: 0, s: 108, u: 0, h: 10 })).toBe(true);
    const saved = store.load(snap.ringKey);
    const ids = saved.parts.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.max(...ids)).toBe(7);

    // sanitizeBuildingRecord deduplicates IDs and replaces MAX_SAFE_INTEGER IDs without hanging
    // even when a saved part has id = MAX_SAFE_INTEGER - 1 followed by duplicates/invalid IDs.
    const nearMax = Number.MAX_SAFE_INTEGER - 1;
    const sanitized = sanitizeBuildingRecord(
      {
        version: 1,
        parts: [
          null,
          { id: nearMax, kind: 'stone-wall', pos: { ts0: 0, s: 0, u: 0, h: 0 } },
          { id: nearMax, kind: 'roof-slate', pos: { ts0: 0, s: 2, u: 0, h: 3 } },
          { id: 0, kind: 'alloy-strut', pos: { ts0: 0, s: 4, u: 0, h: 0 } },
          {
            id: Number.MAX_SAFE_INTEGER,
            kind: 'shelter-beacon',
            pos: { ts0: 0, s: 6, u: 0, h: 0 },
          },
        ],
      },
      'ring-x',
    );
    expect(sanitized.parts).toHaveLength(4);
    expect(new Set(sanitized.parts.map((p) => p.id)).size).toBe(4);
    expect(sanitized.parts.every((p) => p.id > 0 && p.id < Number.MAX_SAFE_INTEGER)).toBe(true);

    // Loading a ring containing near-MAX_SAFE_INTEGER + ID 1 allocates collision-free ID 2.
    const nearMaxStore = createMemoryBuildingStore();
    nearMaxStore.save({ version: 1, ringKey: snap.ringKey, parts: sanitized.parts });
    const env3 = makeStubEnv(false);
    const { app: app3 } = makeFakeApp('verdant-halo');
    const ctrl3 = attachBuildingBridge(app3, {
      doc: env3.doc as unknown as Document,
      win: env3.win as unknown as Window,
      store: nearMaxStore,
    });
    expect(ctrl3.placePartAt('stone-wall', { ts0: 0, s: 8, u: 0, h: 0 })).toBe(true);
    const saved3 = nearMaxStore.load(snap.ringKey);
    const ids3 = saved3.parts.map((p) => p.id);
    expect(new Set(ids3).size).toBe(ids3.length);
    expect(ids3.every((id) => id > 0 && id < Number.MAX_SAFE_INTEGER)).toBe(true);
    ctrl3.stop();

    ctrl.stop();
  });

  it('composes trusted committed parts with manual placements and drops them on undo and ring switch', async () => {
    const { app, swapRing } = makeFakeApp('amber-reach');
    Object.assign(app, { flags: ['building', 'sidekick', 'sidekick-build'] });
    const simWorker = new EventTarget();
    const controller = { ownerId: 'alice', sidekick: 'alice:1' };
    const unsubscribe = vi.fn();
    const spy = vi
      .spyOn(sidekickFlag, 'subscribeSidekick')
      .mockImplementationOnce((target, notify) => {
        expect(target).toBe(app);
        notify({ controller, simWorker } as sidekickFlag.ActiveSidekick);
        return unsubscribe;
      });
    const env = makeStubEnv();
    const channel = new MessageChannel();
    const batches: import('./render-bridge.ts').BuildingRenderBatchPayload[] = [];
    channel.port2.onmessage = ({ data }) => {
      if (data.batch) batches.push(data.batch);
    };
    const ctrl = attachBuildingBridge(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      enableAudio: false,
      storage: null,
      renderPort: channel.port1,
    });
    try {
      ctrl.placePartAt('stone-wall', { ts0: 0, s: 10, u: 0, h: 10 }, 0);
      const part = {
        id: 1,
        kind: 'roof-slate',
        pos: { ts0: 0, s: 20, u: 4, h: 14 },
        yawRad: 1.25,
        mat: 1,
        scaleX: 2,
        scaleY: 1,
        scaleZ: 1,
        patina: 0,
        seed: 3,
      };
      const data = {
        v: 1,
        type: '__arcwardSidekickParts',
        ...controller,
        ringKey: ctrl.getState().ringKey,
        parts: [part],
      };
      const send = (payload: unknown) =>
        simWorker.dispatchEvent(new MessageEvent('message', { data: payload }));
      send({ ...data, ownerId: 'bob' });
      send({ ...data, ringKey: 'elsewhere' });
      send(data);
      await vi.waitFor(() => expect(batches.at(-1)?.count).toBe(2));
      expect(batches.filter((b) => b.count === 2)).toHaveLength(1);
      expect(Array.from(batches.at(-1)?.s ?? [])).toEqual([10, 20]);
      expect(batches.at(-1)?.yawRad[1]).toBe(1.25);
      expect(batches.at(-1)?.scaleX[1]).toBe(2);
      send({ ...data, parts: [] });
      await vi.waitFor(() => expect(batches.at(-1)?.count).toBe(1));
      expect(batches.at(-1)?.s[0]).toBe(10);
      send({
        ...data,
        parts: Array.from({ length: BUILDING_MAX_PARTS }, (_, i) => ({ ...part, id: i + 1 })),
      });
      await vi.waitFor(() => expect(batches.at(-1)?.count).toBe(BUILDING_MAX_PARTS));
      expect(batches.at(-1)?.s[0]).toBe(10);
      expect(batches.at(-1)?.s[BUILDING_MAX_PARTS - 1]).toBe(20);
      swapRing('verdant-halo');
      send(data);
      expect(ctrl.packNow().count).toBe(0);
    } finally {
      ctrl.stop();
      channel.port2.close();
      spy.mockRestore();
    }
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('streams placed shelter batches from attachBuildingBridge over renderPort into attachBuildingRenderBridge and clears on stop()', async () => {
    const { app } = makeFakeApp('amber-reach');
    const env = makeStubEnv();
    const channel = new MessageChannel();
    const { attachBuildingRenderBridge } = await import('./render-bridge.ts');
    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const hooks = attachBuildingRenderBridge({
      addEventListener: ((_t: string, fn: (ev: MessageEvent) => void) => {
        scopeListeners.add(fn);
      }) as Parameters<typeof attachBuildingRenderBridge>[0]['addEventListener'],
    });
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardBuildingRenderPort: true, port: channel.port2 } } as MessageEvent);
    }

    const received: Array<{ count: number } | null> = [];
    hooks.onPasses?.(
      [
        {
          name: 'building',
          order: 212,
          init: async () => {},
          encode: () => {},
          destroy: () => {},
          setBuildingBatch(b: { count: number } | null) {
            received.push(b ? { count: b.count } : null);
          },
        } as unknown as Parameters<NonNullable<typeof hooks.onPasses>>[0][number],
      ],
      app.spec as NonNullable<typeof app.spec>,
    );

    const ctrl = attachBuildingBridge(app, {
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      enableAudio: false,
      storage: null,
      renderPort: channel.port1,
    });

    ctrl.placePartAt('stone-wall', { ts0: 0, s: 10, u: 0, h: 10 }, 0);
    ctrl.placePartAt('roof-slate', { ts0: 0, s: 12, u: 0, h: 12 }, 90);
    await vi.waitFor(() => expect(received.at(-1)?.count).toBe(2), { interval: 1 });

    ctrl.stop();
    await vi.waitFor(() => expect(received.at(-1)).toBeNull(), { interval: 1 });
    channel.port2.close();
  });

  it('hardens stub-doc Shift+B hotkeys, live a11y replay, tampered/mutated stores, NaN positions, and throwing listeners', () => {
    // 1. Minimal document lacking querySelector does NOT block Shift+B hotkey.
    const minimalDoc = new EventTarget() as unknown as Document;
    expect(
      shouldIgnoreBuildingHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          code: 'KeyB',
          target: { tagName: 'BODY', isContentEditable: false },
        } as unknown as KeyboardEvent,
        minimalDoc,
      ),
    ).toBe(false);

    // 2. Store rejects array/tampered records, prototype pollution keys, and isolates caller mutations.
    const memStore = createMemoryBuildingStore();
    expect(sanitizeBuildingRecord([], 'r-bad').parts).toHaveLength(0);
    const firstPart: BuildingPartRecord = {
      id: 1,
      kind: 'stone-wall',
      kindId: BUILDING_PART_KIND_ID['stone-wall'],
      pos: { ts0: 0, s: 10, u: 0, h: 10 },
      yawRad: 0,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      enclosed: false,
      patina: 0,
      seed: 7,
      createdTick: 0,
    };
    const savedParts: BuildingPartRecord[] = [firstPart];
    memStore.save({ version: 1, ringKey: 'ring-iso', parts: savedParts });
    firstPart.pos.s = Number.NaN;
    savedParts.push({ ...firstPart, id: 99 });
    const reloaded = memStore.load('ring-iso');
    expect(reloaded.parts).toHaveLength(1);
    expect(reloaded.parts[0]?.pos.s).toBe(10);

    // 3. building/audio handles AUDIO_A11Y_SETTINGS_EVENT replay, invalid circumferenceM, and post-stop safety.
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;
    const captions: unknown[] = [];
    const origDispatch = doc.dispatchEvent.bind(doc);
    doc.dispatchEvent = (ev: Event) => {
      origDispatch(ev);
      if (ev.type === AUDIO_CAPTIONS_CUE_EVENT) throw new Error('caption boom');
      return true;
    };
    doc.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, (ev) => {
      captions.push((ev as CustomEvent).detail);
    });
    const audio = createBuildingAudioBridge({
      doc,
      win,
      enableAudio: false,
      storage: null,
    });
    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_SETTINGS_EVENT, {
        detail: { active: true, preferences: { monoAudio: true, effectsGain: 0.25 } },
      }),
    );
    const spec = ringSpecFromName('amber-reach').spec;
    const synced = audio.sync(
      [],
      { sheltered: false, shelterCenter: null, radiusM: 0, wallCount: 0, roofCount: 0 },
      spec,
      undefined,
    );
    expect(synced.mono).toBe(true);
    expect(
      computeBuildingPartPan({ ts0: 0, s: 10, u: 2, h: 0 }, { ts0: 0, s: 0, u: 0, h: 0 }, 0, 0),
    ).toBe(0);
    audio.onPlace(
      'stone-wall',
      { ts0: 0, s: 10, u: 2, h: 0 },
      { sheltered: false, shelterCenter: null, radiusM: 0, wallCount: 0, roofCount: 0 },
      spec,
      { ts0: 0, s: 0, u: 0, h: 0 },
      0,
    );
    expect(captions).toHaveLength(1);
    audio.stop();
    doc.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, {
        detail: { monoAudio: false, effectsGain: 1 },
      }),
    );

    // 4. boot controller ignores tampered BUILDING_ACTION_EVENT fields & isolates store/DOM/render faults.
    const throwingEnv = makeStubEnv(false);
    const origStubDispatch = throwingEnv.doc.dispatchEvent.bind(throwingEnv.doc);
    throwingEnv.doc.dispatchEvent = (ev: { type: string; detail?: unknown }) => {
      if (ev.type === BUILDING_HUD_EVENT || ev.type === BUILDING_RENDER_EVENT) {
        throw new Error('dom boom');
      }
      return origStubDispatch(ev);
    };
    const { app } = makeFakeApp('amber-reach');
    const ctrl = attachBuildingBridge(app, {
      doc: throwingEnv.doc as unknown as Document,
      win: throwingEnv.win as unknown as Window,
      enableAudio: false,
      storage: null,
      store: {
        load: () => {
          throw new Error('load fail');
        },
        save: () => {
          throw new Error('save fail');
        },
      },
      onRenderSync: () => {
        throw new Error('render callback fail');
      },
    });
    throwingEnv.dispatchAction({
      action: 'select-part',
      partKind: '__proto__' as unknown as 'stone-wall',
    });
    expect(ctrl.getState().count).toBe(0);
    expect(ctrl.placePartAt('stone-wall', { ts0: 0, s: 10, u: 0, h: 10 }, 0)).toBe(true);
    ctrl.stop();
  });

  it('detaches building gesture listeners once AudioContext runs and keeps AudioContext construction synchronous (#5078)', async () => {
    const winListeners = new Map<string, Set<EventListener>>();
    const docListeners = new Map<string, Set<EventListener>>();
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;
    const doc = {
      addEventListener(type: string, fn: EventListener) {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent() {
        return true;
      },
    } as unknown as Document;

    let ctorCalls = 0;
    let resumeCalls = 0;
    let nextState: 'suspended' | 'running' = 'suspended';
    class FakeAudioCtx {
      state: 'suspended' | 'running' | 'closed' = 'suspended';
      destination = {};
      audioWorklet = {};
      resume(): Promise<void> {
        resumeCalls += 1;
        this.state = nextState;
        return Promise.resolve();
      }
      close(): Promise<void> {
        this.state = 'closed';
        return Promise.resolve();
      }
    }

    class TrackedAudioCtx extends FakeAudioCtx {
      constructor() {
        super();
        ctorCalls += 1;
        ctxInstance = this;
      }
    }
    let ctxInstance: FakeAudioCtx | null = null;

    vi.stubGlobal('AudioContext', TrackedAudioCtx);

    try {
      const bridge = createBuildingAudioBridge({
        doc,
        win,
        enableAudio: true,
        storage: null,
        createAudio: () =>
          ({
            setParams: () => {},
            triggerPlace: () => {},
            triggerRemove: () => {},
            triggerSelect: () => {},
            stop: () => {},
          }) as unknown as BuildingAudioHandle,
      });
      const spec = ringSpecFromName('amber-reach').spec;
      bridge.sync(
        [],
        { sheltered: false, shelterCenter: null, radiusM: 0, wallCount: 0, roofCount: 0 },
        spec,
        undefined,
      );

      // Gesture listeners must be armed on pointerdown.
      expect(winListeners.get('pointerdown')?.size).toBe(1);
      for (const fn of [...(winListeners.get('pointerdown') ?? [])]) {
        fn({ type: 'pointerdown' } as Event);
      }
      await Promise.resolve();
      // With createAudio hook, gesture detaches immediately once unlocked if no ownedCtx holds it.
      bridge.stop();

      // Now verify ownedCtx path with suspended -> running WebKit retry detaches once running.
      ctxInstance = null;
      ctorCalls = 0;
      resumeCalls = 0;
      nextState = 'suspended';
      const bridge2 = createBuildingAudioBridge({
        doc,
        win,
        enableAudio: true,
        storage: null,
      });
      bridge2.sync(
        [],
        { sheltered: false, shelterCenter: null, radiusM: 0, wallCount: 0, roofCount: 0 },
        spec,
        undefined,
      );
      for (const fn of [...(winListeners.get('pointerdown') ?? [])]) {
        fn({ type: 'pointerdown' } as Event);
      }
      await Promise.resolve();
      expect(ctorCalls).toBe(1);
      expect(resumeCalls).toBe(1);
      // Listeners remain armed while context is still suspended.
      expect(winListeners.get('touchend')?.size).toBe(1);

      nextState = 'running';
      for (const fn of [...(winListeners.get('touchend') ?? [])]) {
        fn({ type: 'touchend' } as Event);
      }
      await Promise.resolve();
      expect(winListeners.get('pointerdown')?.size ?? 0).toBe(0);
      expect(winListeners.get('touchend')?.size ?? 0).toBe(0);
      expect(ctxInstance).not.toBeNull();
      bridge2.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('emits part-specific audio cues and WCAG captions for expanded building kinds (#7301)', () => {
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const doc = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent(ev: Event) {
        dispatched.push({ type: ev.type, detail: (ev as CustomEvent).detail });
        return true;
      },
    } as unknown as Document;

    const spec = ringSpecFromName('amber-reach').spec;
    const shelter = {
      sheltered: false,
      shelterCenter: null,
      radiusM: 0,
      wallCount: 0,
      roofCount: 0,
    };
    const pos = fromAbsS(10, spec.circumferenceM, 0, 2);
    const bridge = createBuildingAudioBridge({ doc, enableAudio: false, storage: null });

    bridge.onPlace('arch', pos, shelter, spec, pos, 0);
    bridge.onRemove('arch', pos, shelter, spec, pos, 0);
    bridge.onPlace('stone-wall', pos, shelter, spec, pos, 0);
    bridge.onPlace('lamp', pos, { ...shelter, sheltered: true }, spec, pos, 0);
    bridge.onRemove('bridge-deck', pos, shelter, spec, pos, 0);
    // Invalid / prototype kinds are ignored cleanly instead of emitting a fallback caption.
    bridge.onPlace('toString' as never, pos, shelter, spec, pos, 0);
    bridge.onRemove('unknown-part' as never, pos, shelter, spec, pos, 0);

    const buildingCues = dispatched
      .filter((e) => e.type === BUILDING_AUDIO_CUE_EVENT)
      .map((e) => e.detail as { kind: string; action: string; caption: string });
    const captions = dispatched
      .filter((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)
      .map((e) => e.detail as { kind: string; label: string });

    expect(buildingCues.map((c) => c.caption)).toEqual([
      'Arch placed (ahead)',
      'Arch removed (ahead)',
      'Stone wall placed (ahead)',
      'Lamp placed (ahead) — shelter enclosed',
      'Bridge deck removed (ahead)',
    ]);
    expect(captions.map((c) => `${c.kind}: ${c.label}`)).toEqual([
      'building-place: Arch placed (ahead)',
      'building-remove: Arch removed (ahead)',
      'building-place: Stone wall placed (ahead)',
      'building-shelter-enclosed: Lamp placed (ahead) — shelter enclosed',
      'building-remove: Bridge deck removed (ahead)',
    ]);

    bridge.stop();
  });
});
