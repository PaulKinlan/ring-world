import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  CORIOLIS_HOPS_EVENT,
  CORIOLIS_HOPS_READY_EVENT,
  type CoriolisHopsHudDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { AppRingUpdate } from '../app.ts';
import coriolisHopsFlag, { CORIOLIS_HOPS_FLAG } from '../flags/coriolis-hops.ts';
import {
  attachCoriolisHops,
  CORIOLIS_HOPS_PREVIEW_CODE,
  CORIOLIS_HOPS_TOGGLE_CODE,
  safeCoriolisDeltaS,
  shouldIgnoreCoriolisHotkey,
  wrapCoriolisAbsS,
} from './boot.ts';

function makeFakeDocAndWin() {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const dispatched: { type: string; detail?: unknown }[] = [];
  let hidden = false;
  let rafCounter = 0;
  const rafQueue = new Map<number, (ts: number) => void>();
  let cleanRoot = false;
  let openModal = false;
  let activeElement: unknown = null;

  const doc = {
    get hidden() {
      return hidden;
    },
    set hidden(v: boolean) {
      hidden = v;
    },
    get activeElement() {
      return activeElement;
    },
    set activeElement(el: unknown) {
      activeElement = el;
    },
    documentElement: {
      classList: {
        contains: (cls: string) => cls === 'aw-clean' && cleanRoot,
      },
    },
    body: {
      classList: {
        contains: () => false,
      },
    },
    querySelector: (sel: string) => {
      if (sel.includes('aw-clean') && cleanRoot) return {};
      if (sel.includes('aria-modal') && openModal) return {};
      if (sel.includes('dialog[open]') && openModal) return {};
      return null;
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      const detail = (ev as CustomEvent<unknown>).detail;
      dispatched.push({ type: ev.type, detail });
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) {
        fn(ev);
      }
      return true;
    },
  } as unknown as Document;

  const win = {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      winListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: (ts: number) => void) {
      const id = ++rafCounter;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
  } as unknown as Window;

  const dispatchKey = (init: Partial<KeyboardEvent>) => {
    let prevented = false;
    const raw = {
      type: 'keydown',
      code: '',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 0,
      defaultPrevented: false,
      target: null as EventTarget | null,
      composedPath: () => [] as EventTarget[],
      preventDefault() {
        prevented = true;
        raw.defaultPrevented = true;
      },
      ...init,
    };
    const ev = raw as unknown as KeyboardEvent;
    for (const fn of [...(winListeners.get('keydown') ?? [])]) {
      fn(ev);
    }
    return { ev, prevented };
  };

  return {
    doc,
    win,
    dispatched,
    rafQueue,
    docListeners,
    winListeners,
    dispatchKey,
    setHidden(v: boolean) {
      hidden = v;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    setCleanRoot(v: boolean) {
      cleanRoot = v;
    },
    setOpenModal(v: boolean) {
      openModal = v;
    },
    setActiveElement(el: unknown) {
      activeElement = el;
    },
    stepRaf(ts: number) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(ts);
    },
  };
}

describe('?flags=coriolis-hops lazy flag, seam math, physics bridge & hotkey guards (#173)', () => {
  it('stays opt-in under Deep Sweep (#5374, lazy, 0 eager bytes), returns undefined without spec, and cancels cleanly if stopped mid-load', async () => {
    expect(CORIOLIS_HOPS_FLAG).toBe('coriolis-hops');
    expect(coriolisHopsFlag.name).toBe('coriolis-hops');
    expect(coriolisHopsFlag.defaultEnabled).toBeUndefined();
    expect(coriolisHopsFlag.configure).toBeUndefined();

    expect(coriolisHopsFlag.apply?.({ spec: undefined } as never)).toBeUndefined();

    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    const stopImmediate = coriolisHopsFlag.apply?.({
      spec,
      readLiveView: () => null,
      readCurrentView: () => null,
    } as never);
    expect(typeof stopImmediate).toBe('function');
    stopImmediate?.();
    await vi.dynamicImportSettled();
  });

  it('wraps s=0 seam deltas and extreme ts0=1e308 coordinates cleanly without NaN or -0', () => {
    const circM = 1_000_000;
    const nearEnd: RingPos = { ts0: 0, s: circM - 12, u: 0, h: 0 };
    const nearStart: RingPos = { ts0: 0, s: 18, u: 0, h: 0 };
    expect(safeCoriolisDeltaS(nearEnd, nearStart, circM)).toBeCloseTo(30, 6);
    expect(safeCoriolisDeltaS(nearStart, nearEnd, circM)).toBeCloseTo(-30, 6);

    const hugeA: RingPos = { ts0: 1e308, s: 100, u: 0, h: 0 };
    const hugeB: RingPos = { ts0: 1e308, s: 145, u: 0, h: 0 };
    expect(Number.isFinite(wrapCoriolisAbsS(hugeA, circM))).toBe(true);
    expect(safeCoriolisDeltaS(hugeA, hugeB, circM)).toBeCloseTo(45, 6);
    expect(Object.is(wrapCoriolisAbsS({ ts0: -0, s: -0, u: 0, h: 0 }, circM), 0)).toBe(true);
    expect(safeCoriolisDeltaS(null, nearStart, circM)).toBe(0);
    expect(safeCoriolisDeltaS(nearEnd, nearStart, Number.NaN)).toBe(0);
  });

  it('evaluates live anti-spin/spinward gravity, replays READY, steps preview hop, pauses when hidden, resets on ring change, and re-dormants on stop()', () => {
    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    const env = makeFakeDocAndWin();
    let now = 1000;
    const pos: RingPos = { ts0: 0, s: 500, u: 0, h: 0 };
    const ringListeners: Array<(next: AppRingUpdate) => void> = [];

    const ctrl = attachCoriolisHops(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ...pos },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
        onRingChange: (fn) => {
          ringListeners.push(fn);
          return () => {
            const idx = ringListeners.indexOf(fn);
            if (idx >= 0) ringListeners.splice(idx, 1);
          };
        },
      },
      { doc: env.doc, win: env.win, nowMs: () => now, intervalMs: 100 },
    );

    // Initial static sample emits ~1g nominal plus asymmetric anti-spin > spinward hop previews.
    const first = env.dispatched.at(-1)?.detail as CoriolisHopsHudDetail;
    expect(first.active).toBe(true);
    expect(first.visible).toBe(true);
    expect(first.gRatio).toBeCloseTo(1, 2);
    expect(first.antiSpinHop).toBeDefined();
    expect(first.spinwardHop).toBeDefined();
    expect(first.antiSpinHop?.rangeM ?? 0).toBeGreaterThan(first.spinwardHop?.rangeM ?? 0);

    // Move anti-spinward (-300 m/s over 0.2 s = -60 m) -> lighter apparent gravity (< 1g).
    now += 200;
    pos.s -= 60;
    const antiDetail = ctrl.sampleNow(now);
    expect(antiDetail?.tangentialSpeedMps).toBeCloseTo(-300, 3);
    expect(antiDetail?.gRatio ?? 1).toBeLessThan(1);

    // Move spinward (+300 m/s over 0.2 s = +60 m) -> heavier apparent gravity (> 1g) & grip boost.
    now += 200;
    pos.s += 60;
    const spinDetail = ctrl.sampleNow(now);
    expect(spinDetail?.tangentialSpeedMps).toBeCloseTo(300, 3);
    expect(spinDetail?.gRatio ?? 1).toBeGreaterThan(1);
    expect(spinDetail?.spinwardGripFactor ?? 1).toBeGreaterThan(1);

    // Teleport jump (> 500 m in one sample) resets derived velocity to 0 instead of spiking gravity.
    now += 100;
    pos.s += 900;
    const teleportDetail = ctrl.sampleNow(now);
    expect(teleportDetail?.tangentialSpeedMps).toBe(0);
    expect(teleportDetail?.gRatio).toBeCloseTo(1, 2);

    // CORIOLIS_HOPS_READY_EVENT replays latest snapshot cleanly (#959).
    const beforeReplay = env.dispatched.length;
    env.doc.dispatchEvent(new CustomEvent(CORIOLIS_HOPS_READY_EVENT));
    expect(env.dispatched.length).toBe(beforeReplay + 2); // READY + replayed EVENT
    expect(env.dispatched.at(-1)?.type).toBe(CORIOLIS_HOPS_EVENT);

    // Interactive sample hop preview steps airborne -> progress > 0.
    expect(ctrl.triggerPreviewHop('anti-spin')).toBe(true);
    expect(ctrl.previewActive).toBe(true);
    now += 80;
    const hopStep = ctrl.sampleNow(now);
    expect(hopStep?.airborne).toBe(true);
    expect(hopStep?.hopDirection).toBe('anti-spin');
    expect(hopStep?.hopProgress ?? 0).toBeGreaterThan(0);

    // visibilitychange pauses rAF when hidden and resumes when shown.
    expect(env.rafQueue.size).toBe(1);
    env.setHidden(true);
    expect(env.rafQueue.size).toBe(0);
    env.setHidden(false);
    expect(env.rafQueue.size).toBe(1);

    // onRingChange resets preview state and updates to new ring spec.
    const nextSpec: RingSpec = ringSpecFromName('small', presets.small).spec;
    for (const fn of ringListeners) {
      fn({ spec: nextSpec } as unknown as AppRingUpdate);
    }
    expect(ctrl.previewActive).toBe(false);

    // stop() cleans all listeners/rAF and emits active:false so the UI panel returns to dormant.
    ctrl.stop();
    expect(env.rafQueue.size).toBe(0);
    expect(env.winListeners.get('keydown')?.size ?? 0).toBe(0);
    const finalEvent = env.dispatched.at(-1)?.detail as CoriolisHopsHudDetail;
    expect(finalEvent.active).toBe(false);
    expect(finalEvent.visible).toBe(false);
  });

  it('guards Alt+Shift+\\ and Alt+Shift+- strictly against wrong modifiers, repeats, IME 229, editables, modals, and Clean View', () => {
    const env = makeFakeDocAndWin();
    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    const ctrl = attachCoriolisHops(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: 0, s: 0, u: 0, h: 0 },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
      },
      { doc: env.doc, win: env.win },
    );

    // Reject bare Backslash, Shift+Backslash, Ctrl+Alt+Shift+Backslash, repeat, defaultPrevented, IME 229.
    expect(env.dispatchKey({ code: CORIOLIS_HOPS_TOGGLE_CODE }).prevented).toBe(false);
    expect(env.dispatchKey({ code: CORIOLIS_HOPS_TOGGLE_CODE, shiftKey: true }).prevented).toBe(
      false,
    );
    expect(
      env.dispatchKey({
        code: CORIOLIS_HOPS_TOGGLE_CODE,
        altKey: true,
        shiftKey: true,
        ctrlKey: true,
      }).prevented,
    ).toBe(false);
    expect(
      env.dispatchKey({
        code: CORIOLIS_HOPS_TOGGLE_CODE,
        altKey: true,
        shiftKey: true,
        repeat: true,
      }).prevented,
    ).toBe(false);
    expect(
      env.dispatchKey({
        code: CORIOLIS_HOPS_TOGGLE_CODE,
        altKey: true,
        shiftKey: true,
        keyCode: 229,
      }).prevented,
    ).toBe(false);
    expect(
      env.dispatchKey({
        code: CORIOLIS_HOPS_TOGGLE_CODE,
        altKey: true,
        shiftKey: true,
        isComposing: true,
      }).prevented,
    ).toBe(false);
    expect(
      shouldIgnoreCoriolisHotkey(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          keyCode: 0,
          target: { tagName: 'INPUT' },
          composedPath: () => [{ tagName: 'TEXTAREA' }],
        } as unknown as KeyboardEvent,
        env.doc,
      ),
    ).toBe(true);

    // Clean View and open modal block toggles.
    env.setCleanRoot(true);
    expect(
      env.dispatchKey({ code: CORIOLIS_HOPS_TOGGLE_CODE, altKey: true, shiftKey: true }).prevented,
    ).toBe(false);
    env.setCleanRoot(false);

    env.setOpenModal(true);
    expect(
      env.dispatchKey({ code: CORIOLIS_HOPS_TOGGLE_CODE, altKey: true, shiftKey: true }).prevented,
    ).toBe(false);
    env.setOpenModal(false);

    // Exact Alt+Shift+\ toggles visible true -> false -> true.
    expect(ctrl.visible).toBe(true);
    expect(
      env.dispatchKey({ code: CORIOLIS_HOPS_TOGGLE_CODE, altKey: true, shiftKey: true }).prevented,
    ).toBe(true);
    expect(ctrl.visible).toBe(false);

    // Exact Alt+Shift+- triggers preview hop and auto-shows the gauge.
    expect(
      env.dispatchKey({ code: CORIOLIS_HOPS_PREVIEW_CODE, altKey: true, shiftKey: true }).prevented,
    ).toBe(true);
    expect(ctrl.visible).toBe(true);
    expect(ctrl.previewActive).toBe(true);

    ctrl.stop();
  });

  it('stays well inside its Rule-9 0.05 ms/call CPU budget for steady-state sampleNow() updates', async () => {
    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    const env = makeFakeDocAndWin();
    let now = 0;
    const pos: RingPos = { ts0: 0, s: 1000, u: 0, h: 0 };

    const ctrl = attachCoriolisHops(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ...pos },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
      },
      { doc: env.doc, win: env.win, nowMs: () => now, intervalMs: 100 },
    );

    const N = 400;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        now += 100;
        pos.s += 12;
        ctrl.sampleNow(now);
      }
    });
    const perCallRawMs = m.ms / N;
    const perCallNormMs = m.normalisedMs / N;
    console.info(
      `[coriolis-hops-web node] sampleNow raw=${perCallRawMs.toFixed(4)}ms norm=${perCallNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    // Real steady-state sampleNow CPU budget is <= 0.05 ms; Rule-9 10x shared-CI cap = 0.50 ms.
    expect(perCallNormMs).toBeLessThan(0.5);

    ctrl.stop();
  });
});
