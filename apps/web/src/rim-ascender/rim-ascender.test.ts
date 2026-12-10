// Deterministic Node tests for `?flags=rim-ascender` barometric/sky-track web bridge (Refs #173).
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  RIM_ASCENDER_EVENT,
  RIM_ASCENDER_READY_EVENT,
  type RimAscenderHudDetail,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import rimAscenderFlag, { RIM_ASCENDER_FLAG } from '../flags/rim-ascender.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  attachRimAscender,
  RIM_ASCENDER_PREVIEW_CODE,
  RIM_ASCENDER_PREVIEW_LABEL,
  RIM_ASCENDER_TOGGLE_CODE,
  RIM_ASCENDER_TOGGLE_LABEL,
  safeRimAscenderDeltaS,
  shouldIgnoreRimAscenderHotkey,
  wrapRimAscenderAbsS,
} from './boot.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function createStubHost() {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const dispatched: RimAscenderHudDetail[] = [];
  const rafQueue = new Map<number, (ts: number) => void>();
  let nextRafId = 1;
  let docHidden = false;
  let cleanHtml = false;
  let cleanBody = false;
  let cleanSelector = false;
  let modalOpen = false;
  let activeEl: unknown = null;

  const doc = {
    get hidden() {
      return docHidden;
    },
    get activeElement() {
      return activeEl;
    },
    documentElement: {
      classList: { contains: (c: string) => c === 'aw-clean' && cleanHtml },
    },
    body: {
      classList: { contains: (c: string) => c === 'aw-clean' && cleanBody },
    },
    querySelector: (sel: string) => {
      if (modalOpen && (sel === 'dialog[open]' || sel.includes('aria-modal'))) return {};
      if (cleanSelector && sel.includes('aw-clean')) return {};
      return null;
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      let s = docListeners.get(type);
      if (!s) {
        s = new Set();
        docListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      if (ev.type === RIM_ASCENDER_EVENT) {
        dispatched.push((ev as CustomEvent<RimAscenderHudDetail>).detail);
      }
      for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };

  const win = {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let s = winListeners.get(type);
      if (!s) {
        s = new Set();
        winListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      winListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: (ts: number) => void) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    dispatchKey(init: Partial<KeyboardEvent>) {
      let prevented = false;
      const ev = {
        code: '',
        key: '',
        keyCode: 0,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        defaultPrevented: false,
        target: null,
        preventDefault() {
          prevented = true;
        },
        ...init,
      } as unknown as KeyboardEvent;
      for (const fn of winListeners.get('keydown') ?? []) fn(ev);
      return prevented;
    },
  };

  return {
    doc,
    win,
    dispatched,
    docListeners,
    winListeners,
    rafQueue,
    setHidden: (v: boolean) => {
      docHidden = v;
    },
    setCleanHtml: (v: boolean) => {
      cleanHtml = v;
    },
    setCleanBody: (v: boolean) => {
      cleanBody = v;
    },
    setCleanSelector: (v: boolean) => {
      cleanSelector = v;
    },
    setModalOpen: (v: boolean) => {
      modalOpen = v;
    },
    setActiveEl: (v: unknown) => {
      activeEl = v;
    },
    fireReady: () => {
      for (const fn of docListeners.get(RIM_ASCENDER_READY_EVENT) ?? []) {
        fn({ type: RIM_ASCENDER_READY_EVENT } as Event);
      }
    },
    fireVisibility: (hidden: boolean) => {
      docHidden = hidden;
      for (const fn of docListeners.get('visibilitychange') ?? []) {
        fn({ type: 'visibilitychange' } as Event);
      }
    },
    stepRaf: (ts: number) => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(ts);
    },
  };
}

describe('?flags=rim-ascender live web bridge (Refs #173 Mechanic #3)', () => {
  it('registers lazily as a core default-on flag (Wave 7) outside SKELETON_DEFAULT_FLAGS and cancels cleanly if stopped mid-load', async () => {
    expect(rimAscenderFlag.name).toBe(RIM_ASCENDER_FLAG);
    expect(rimAscenderFlag.task).toBe('sim-rim-ascender');
    expect(rimAscenderFlag.defaultEnabled).toBe(true);
    expect(rimAscenderFlag.configure).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(RIM_ASCENDER_FLAG);
    expect(allFlags().some((f) => f.name === RIM_ASCENDER_FLAG)).toBe(true);

    // Missing spec returns undefined cleanly.
    expect(rimAscenderFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();

    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const stop = rimAscenderFlag.apply?.({
      spec,
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    expect(typeof stop).toBe('function');
    stop?.();
    await import('./boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });

  it('wraps ring positions safely across s = 0 seams and extreme ts0 = 1e308 without NaN or -0', () => {
    const circM = 60_000_000;
    const acrossSeam = safeRimAscenderDeltaS(
      { ts0: 0, s: circM - 15, u: 0, h: 0 },
      { ts0: 0, s: 25, u: 0, h: 0 },
      circM,
    );
    expect(acrossSeam).toBeCloseTo(40, 6);

    const extremeWrap = wrapRimAscenderAbsS({ ts0: 1e308, s: -0, u: 0, h: 0 }, circM);
    expect(Number.isFinite(extremeWrap)).toBe(true);
    expect(Object.is(extremeWrap, -0)).toBe(false);

    const extremeDelta = safeRimAscenderDeltaS(
      { ts0: 1e308, s: 100, u: 0, h: 0 },
      { ts0: 1e308, s: 150, u: 0, h: 0 },
      circM,
    );
    expect(Number.isFinite(extremeDelta)).toBe(true);
    expect(extremeDelta).toBeCloseTo(50, 4);
  });

  it('dispatches live barometric telemetry, replays on READY, resets on +900 m teleport & ring swap, pauses on visibilitychange, and cleans up on stop()', () => {
    const host = createStubHost();
    let spec: RingSpec = ringSpecFromName('amber-hollow', presets.great).spec;
    let pos: RingPos = { ts0: 0, s: 1_000, u: 5_000, h: 12_000 };
    let tMs = 1_000;
    let ringListener: ((u: AppRingUpdate) => void) | undefined;

    const ctrl = attachRimAscender(
      {
        get spec() {
          return spec;
        },
        readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
        readCurrentView: () => null,
        onRingChange: (fn) => {
          ringListener = fn;
          return () => {
            ringListener = undefined;
          };
        },
      },
      {
        doc: host.doc as unknown as Document,
        win: host.win as unknown as Window,
        nowMs: () => tMs,
        intervalMs: 100,
      },
    );

    expect(ctrl.visible).toBe(true);
    expect(host.dispatched.length).toBeGreaterThanOrEqual(1);
    const first = host.dispatched.at(-1);
    expect(first?.active).toBe(true);
    expect(first?.visible).toBe(true);
    expect(first?.altitudeM).toBe(12_000);
    expect(first?.requiresPressurization).toBe(true);
    expect(first?.inVacuum).toBe(false);
    expect(first?.rimSide).toBe('north');
    expect(first?.vacuumSavingsPercent).toBeGreaterThan(0);

    // READY replay re-emits the latest snapshot (#959).
    const beforeReadyCount = host.dispatched.length;
    host.fireReady();
    expect(host.dispatched.length).toBe(beforeReadyCount + 1);
    expect(host.dispatched.at(-1)?.altitudeM).toBe(12_000);

    // Normal climb motion produces finite positive climb speed.
    tMs += 100;
    pos = { ts0: 0, s: 1_010, u: 5_000, h: 12_015 };
    const climbing = ctrl.sampleNow(tMs);
    expect(climbing?.climbSpeedMps).toBeCloseTo(150, 4);
    expect(climbing?.skyTrackSpeedMps).toBeCloseTo(100, 4);

    // +900 m horizontal teleport jump (> 500 m threshold) resets derived velocity cleanly to 0.
    tMs += 100;
    pos = { ts0: 0, s: 1_910, u: 5_000, h: 12_015 };
    const afterTeleport = ctrl.sampleNow(tMs);
    expect(afterTeleport?.skyTrackSpeedMps).toBe(0);
    expect(afterTeleport?.climbSpeedMps).toBe(0);

    // Entering hard vacuum altitude switches inferred phase to vacuum-cruise.
    tMs += 5_000;
    pos = { ts0: 0, s: 1_910, u: -8_000, h: 55_000 };
    const inVac = ctrl.sampleNow(tMs);
    expect(inVac?.inVacuum).toBe(true);
    expect(inVac?.phase).toBe('vacuum-cruise');
    expect(inVac?.rimSide).toBe('south');

    // visibilitychange pauses rAF when hidden and resumes cleanly when visible again.
    expect(host.rafQueue.size).toBe(1);
    host.fireVisibility(true);
    expect(host.rafQueue.size).toBe(0);
    host.fireVisibility(false);
    expect(host.rafQueue.size).toBe(1);

    // onRingChange resets caches & samples the new ring immediately.
    spec = ringSpecFromName('bishop', presets.bishop).spec;
    pos = { ts0: 0, s: 0, u: 0, h: 4_000 };
    ringListener?.({
      spec,
      address: { ring: 'bishop', overrides: {}, flags: [] },
      spawn: pos,
      look: [0, 0],
      timeS: 0,
      altM: 4_000,
      mode: 'fly',
      fromClass: 'great',
      toClass: 'bishop',
      keepView: false,
    });
    expect(host.dispatched.at(-1)?.rimWallHeightM).toBe(spec.rimWallHeightM);

    // Idempotent stop() removes listeners, cancels rAF, and dispatches dormant { active: false, visible: false }.
    ctrl.stop();
    expect(host.rafQueue.size).toBe(0);
    expect(host.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(host.docListeners.get(RIM_ASCENDER_READY_EVENT)?.size ?? 0).toBe(0);
    expect(host.docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    expect(host.dispatched.at(-1)).toMatchObject({ active: false, visible: false });
    expect(() => ctrl.stop()).not.toThrow();
  });

  it('steps full 3-phase climb -> vacuum-cruise -> stepRimReentry preview via Alt+Shift+` and enforces full hotkey guards', () => {
    const host = createStubHost();
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    let tMs = 1_000;

    const ctrl = attachRimAscender(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: 0, s: 0, u: 0, h: 100 },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
      },
      {
        doc: host.doc as unknown as Document,
        win: host.win as unknown as Window,
        nowMs: () => tMs,
        intervalMs: 100,
      },
    );

    expect(RIM_ASCENDER_TOGGLE_LABEL).toBe("Alt+Shift+'");
    expect(RIM_ASCENDER_PREVIEW_LABEL).toBe('Alt+Shift+`');

    // Alt+Shift+' toggles visibility.
    expect(
      host.win.dispatchKey({ code: RIM_ASCENDER_TOGGLE_CODE, altKey: true, shiftKey: true }),
    ).toBe(true);
    expect(ctrl.visible).toBe(false);

    // Alt+Shift+` triggers the 3-phase preview and makes panel visible.
    expect(
      host.win.dispatchKey({ code: RIM_ASCENDER_PREVIEW_CODE, altKey: true, shiftKey: true }),
    ).toBe(true);
    expect(ctrl.visible).toBe(true);
    expect(ctrl.previewActive).toBe(true);
    expect(ctrl.previewPhase).toBe('climb');

    // Step through climb -> vacuum-cruise -> reentry -> touchdown.
    const seenPhases = new Set<string>();
    let maxComfortG = 0;
    for (let i = 0; i < 200 && ctrl.previewActive; i++) {
      tMs += 100;
      const d = ctrl.sampleNow(tMs);
      if (d?.phase) seenPhases.add(d.phase);
      if (d?.comfortG !== undefined && d.comfortG > maxComfortG) {
        maxComfortG = d.comfortG;
      }
    }
    expect(seenPhases.has('climb')).toBe(true);
    expect(seenPhases.has('vacuum-cruise')).toBe(true);
    expect(seenPhases.has('reentry')).toBe(true);
    expect(ctrl.previewActive).toBe(false);
    expect(maxComfortG).toBeGreaterThan(0);
    expect(maxComfortG).toBeLessThanOrEqual(3.5);

    // Hotkey guards: IME 229, editable target, Shadow DOM composedPath, modal, Clean View, wrong modifiers.
    const validEv = {
      code: RIM_ASCENDER_TOGGLE_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 222,
      defaultPrevented: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreRimAscenderHotkey(validEv, host.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreRimAscenderHotkey(
        { ...validEv, keyCode: 229 } as unknown as KeyboardEvent,
        host.doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreRimAscenderHotkey(
        { ...validEv, ctrlKey: true } as unknown as KeyboardEvent,
        host.doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreRimAscenderHotkey(
        {
          ...validEv,
          composedPath: () => [{ tagName: 'INPUT' }],
        } as unknown as KeyboardEvent,
        host.doc as unknown as Document,
      ),
    ).toBe(true);

    host.setModalOpen(true);
    expect(shouldIgnoreRimAscenderHotkey(validEv, host.doc as unknown as Document)).toBe(true);
    host.setModalOpen(false);

    host.setCleanHtml(true);
    expect(shouldIgnoreRimAscenderHotkey(validEv, host.doc as unknown as Document)).toBe(true);
    host.setCleanHtml(false);

    host.setCleanBody(true);
    expect(shouldIgnoreRimAscenderHotkey(validEv, host.doc as unknown as Document)).toBe(true);
    host.setCleanBody(false);

    host.setCleanSelector(true);
    expect(shouldIgnoreRimAscenderHotkey(validEv, host.doc as unknown as Document)).toBe(true);
    host.setCleanSelector(false);

    ctrl.stop();
  });

  it('meets steady-state sampleNow CPU budget (< 0.05 ms real) via measureBudget', async () => {
    // Real budget: <= 0.05 ms/call at 10 Hz sampling (Rule 9 10x CI cap = 0.50 ms/call).
    const host = createStubHost();
    const spec = ringSpecFromName('amber-hollow', presets.great).spec;
    let tMs = 1_000;
    let s = 1_000;

    const ctrl = attachRimAscender(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: 0, s, u: 5_000, h: 18_500 },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
      },
      {
        doc: host.doc as unknown as Document,
        win: host.win as unknown as Window,
        nowMs: () => tMs,
        intervalMs: 100,
      },
    );

    const ITERS = 400;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ITERS; i++) {
          tMs += 100;
          s += 12;
          ctrl.sampleNow(tMs);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const perCallMs = m.normalisedMs / ITERS;
    // eslint-disable-next-line no-console
    console.log(
      `[rim-ascender/web] sampleNow normalised=${perCallMs.toFixed(5)} ms/call (raw=${(m.ms / ITERS).toFixed(5)} ms, factor=${m.runnerFactor.toFixed(2)}, budget=0.05 ms)`,
    );
    expect(perCallMs).toBeLessThan(0.05 * 10);
    ctrl.stop();
  });
});
