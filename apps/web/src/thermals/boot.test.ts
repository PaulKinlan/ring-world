import type { Feature, RingPos, SimToMain } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  type RingThermalsHudDetail,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachRingThermals, shouldIgnoreThermalsHotkey, THERMALS_HUD_TOGGLE_KEY } from './boot.ts';

class FakeEventBus extends EventTarget {
  activeElement: Element | null = null;
  openDialog = false;
  cleanRoot = false;
  cleanUi = false;

  readonly documentElement = {
    classList: {
      contains: (cls: string) => cls === 'aw-clean' && this.cleanRoot,
    },
  };

  querySelector(sel: string): Element | null {
    if (sel === 'dialog[open]' && this.openDialog) return {} as Element;
    if (sel === '.aw-ui.aw-clean' && this.cleanUi) return {} as Element;
    return null;
  }
}

function fakeKeyEvent(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  let prevented = false;
  return {
    code: THERMALS_HUD_TOGGLE_KEY,
    get defaultPrevented() {
      return prevented || Boolean(overrides.defaultPrevented);
    },
    preventDefault() {
      prevented = true;
    },
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget,
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe('thermals/boot (Node)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('guards KeyL against open dialogs, editable inputs, modifiers, repeat, and clean-view', () => {
    const doc = new FakeEventBus();
    const asDoc = doc as unknown as Document;

    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(false);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ repeat: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ ctrlKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ metaKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ altKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ shiftKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ defaultPrevented: true }), asDoc)).toBe(true);

    doc.openDialog = true;
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(true);
    doc.openDialog = false;

    doc.cleanRoot = true;
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(true);
    doc.cleanRoot = false;

    doc.cleanUi = true;
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(true);
    doc.cleanUi = false;

    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      doc.activeElement = { tagName, type: 'text', isContentEditable: false } as unknown as Element;
      expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(true);
    }
    doc.activeElement = null;

    expect(
      shouldIgnoreThermalsHotkey(
        fakeKeyEvent({
          target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget,
        }),
        asDoc,
      ),
    ).toBe(true);
  });

  it('samples deterministic spire lift at 10 Hz, replays on READY, toggles on KeyL, resets on ring change, and cleans up', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    const altSpec = ringSpecFromName('amber-reach', { ringClass: 'bishop' }).spec;

    const doc = new FakeEventBus();
    const win = new EventTarget();
    const dispatched: RingThermalsHudDetail[] = [];
    doc.addEventListener(RING_THERMALS_EVENT, (ev) => {
      dispatched.push((ev as CustomEvent<RingThermalsHudDetail>).detail);
    });

    const spirePos: RingPos = { ts0: 2, s: 100, u: 0, h: 10 };
    const spireFeature: Feature = {
      id: 1,
      kind: 'peak',
      pos: spirePos,
      score: 0.92,
      sizeM: 400,
      nameSeed: 1,
    };

    let currentPos: RingPos = { ts0: 2, s: 100, u: 0, h: 60 };
    let currentClockMs = 1_000;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
      spec,
      readLiveView: () => ({ tick: 10, pos: currentPos, look: [0, 0] }),
      readCurrentView: () => ({ pos: currentPos, look: [0, 0], timeS: 0, mode: 'walk' }),
      onRingChange: (cb) => {
        ringListeners.add(cb);
        return () => {
          ringListeners.delete(cb);
        };
      },
    };

    const ctrl = attachRingThermals(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      intervalMs: 100,
      getGroundHeightM: () => 10,
      featuresOverride: [spireFeature],
      nowMs: () => currentClockMs,
    });

    expect(ctrl.visible).toBe(true);
    expect(dispatched.length).toBe(1);
    expect(dispatched[0]?.active).toBe(true);
    expect(dispatched[0]?.source).toBe('spire');
    expect(dispatched[0]?.liftMps ?? 0).toBeGreaterThan(5);

    // Ready handshake replays the latest snapshot immediately (#959).
    doc.dispatchEvent(new CustomEvent(RING_THERMALS_READY_EVENT));
    expect(dispatched.length).toBe(2);
    expect(dispatched[1]?.source).toBe('spire');

    // Advancing 100 ms samples gliding motion & airspeed from consecutive poses.
    currentPos = { ts0: 2, s: 101.8, u: 0, h: 60.9 };
    currentClockMs += 100;
    vi.advanceTimersByTime(100);
    const latest = dispatched.at(-1);
    expect(latest?.gliding).toBe(true);
    expect(latest?.airspeedMps ?? 0).toBeGreaterThan(15);

    // KeyL toggles HUD visibility off and back on, while guarded KeyL in dialog is ignored.
    win.dispatchEvent(new CustomEvent('keydown') as unknown as Event); // wrong code ignored
    const keyEvent = fakeKeyEvent({ code: 'KeyL' });
    // Dispatch through EventTarget using a real Event with KeyL properties attached.
    const rawKey = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyL',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    });
    win.dispatchEvent(rawKey);
    expect(ctrl.visible).toBe(false);
    expect(dispatched.at(-1)?.visible).toBe(false);
    expect(keyEvent.code).toBe('KeyL');

    doc.openDialog = true;
    win.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), {
        code: 'KeyL',
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    );
    expect(ctrl.visible).toBe(false);
    doc.openDialog = false;

    win.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), {
        code: 'KeyL',
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    );
    expect(ctrl.visible).toBe(true);
    expect(dispatched.at(-1)?.visible).toBe(true);

    // Ring swap resets column cache and resamples on the new ring.
    for (const cb of ringListeners) {
      cb({
        spec: altSpec,
        address: {
          ring: altSpec.name,
          overrides: { ringClass: 'bishop' },
          flags: ['ring-thermals'],
        },
        spawn: currentPos,
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'small',
        toClass: 'bishop',
        keepView: false,
      });
    }
    expect(dispatched.at(-1)?.active).toBe(true);

    // stop() clears timer, removes listeners, and dispatches inactive snapshot.
    const countBeforeStop = dispatched.length;
    ctrl.stop();
    expect(dispatched.length).toBe(countBeforeStop + 1);
    expect(dispatched.at(-1)?.active).toBe(false);
    expect(dispatched.at(-1)?.visible).toBe(false);

    vi.advanceTimersByTime(500);
    expect(dispatched.length).toBe(countBeforeStop + 1);
  });

  it('tracks artificialRepairs, caches stationary ground height, clamps ocean seabed AGL, and avoids fly-mode EYE_HEIGHT_M subtraction (#1224)', async () => {
    vi.useFakeTimers();
    const base = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const deadArtificial = structuredClone(base);
    deadArtificial.light = {
      kind: 'artificial',
      artificial: { kind: 'axis-line', dayLengthS: 3_600, phase: 0, condition: 0 },
    };

    const seg0AbsS = deadArtificial.circumferenceM * (0.5 / 24);
    const seg0Ts0 = Math.floor(seg0AbsS / 64);
    const seg0S = seg0AbsS - seg0Ts0 * 64;
    const dawnT = timeForDayFraction(deadArtificial, seg0AbsS, 0.25);

    const repairListeners = new Set<
      (m: Extract<SimToMain, { type: 'artificialRepairs' }>) => void
    >();
    const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    let pos: RingPos = { ts0: seg0Ts0, s: seg0S, u: 0, h: 40 };
    let mode: 'walk' | 'fly' = 'walk';
    let groundCalls = 0;
    let groundValueM = 0;
    let clockMs = 1_000;

    const app = {
      spec: deadArtificial,
      sim: {
        on(type: string, cb: (m: unknown) => void) {
          if (type === 'artificialRepairs') {
            const fn = cb as (m: Extract<SimToMain, { type: 'artificialRepairs' }>) => void;
            repairListeners.add(fn);
            return () => repairListeners.delete(fn);
          }
          if (type === 'view') {
            const fn = cb as (m: Extract<SimToMain, { type: 'view' }>) => void;
            viewListeners.add(fn);
            return () => viewListeners.delete(fn);
          }
          return () => {};
        },
      },
      readLiveView: () => ({ tick: 100, pos, look: [0, 0] as [number, number] }),
      readCurrentView: () => ({ pos, look: [0, 0] as [number, number], timeS: dawnT, mode }),
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const doc = new FakeEventBus();
    const win = new EventTarget();
    const ctrl = attachRingThermals(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      intervalMs: 100,
      featuresOverride: [],
      getGroundHeightM: () => {
        groundCalls++;
        return groundValueM;
      },
      nowMs: () => clockMs,
    });

    // 1. Dead artificial ring before repair -> zero terminator lift.
    const beforeRepair = ctrl.sampleNow();
    expect(beforeRepair?.source).toBe('none');
    expect(beforeRepair?.liftMps).toBe(0);
    // Stationary second sample reuses cached ground height (no repeated terrain query).
    expect(groundCalls).toBe(1);

    // 2. Repairing segment 0 activates dawn terminator lift immediately on next sample.
    for (const fn of repairListeners) {
      fn({ v: 1, type: 'artificialRepairs', repairedMask: 1 });
    }
    const afterRepair = ctrl.sampleNow();
    expect(afterRepair?.terminatorPhase).toBe('dawn');
    expect(afterRepair?.source).toBe('terminator');
    expect(afterRepair?.liftMps ?? 0).toBeGreaterThan(0.5);

    // 3. Over deep ocean seabed (-400 m) at h = 2 m moving horizontally -> sea-level AGL < 3 m, so NOT falsely gliding.
    pos = { ts0: seg0Ts0, s: seg0S + 5, u: 0, h: 2.2 };
    groundValueM = -400;
    clockMs += 100;
    ctrl.sampleNow();
    expect(groundCalls).toBe(2);
    pos = { ts0: seg0Ts0, s: seg0S + 7, u: 0, h: 2.2 };
    clockMs += 100;
    const overOcean = ctrl.sampleNow();
    expect(overOcean?.gliding).toBe(false);

    // 4. Ring swap resets repairedMask so the next dead artificial ring starts dark again.
    for (const cb of ringListeners) {
      cb({
        spec: deadArtificial,
        address: {
          ring: deadArtificial.name,
          overrides: { ringClass: 'small' },
          flags: ['ring-thermals'],
        },
        spawn: pos,
        look: [0, 0],
        timeS: dawnT,
        mode: 'walk',
        fromClass: 'small',
        toClass: 'small',
        keepView: false,
      });
    }
    expect(ctrl.sampleNow()?.source).toBe('none');

    // 5. Stationary sampleNow CPU budget via `@arcward/perfkit` `measureBudget`.
    vi.useRealTimers();
    mode = 'fly';
    const budget = await measureBudget(() => {
      for (let i = 0; i < 100; i++) {
        ctrl.sampleNow();
      }
    });
    const perCallMs = budget.normalisedMs / 100;
    console.log(
      `[thermals/boot] stationary sampleNow: ${(perCallMs * 1000).toFixed(2)} us/call (factor ${budget.runnerFactor.toFixed(2)}, budget 50 us)`,
    );
    expect(perCallMs).toBeLessThan(0.5); // real budget 0.05 ms (10x Rule 9 CI guard)

    ctrl.stop();
    expect(repairListeners.size).toBe(0);
    expect(viewListeners.size).toBe(0);
  });

  it('supports progressiveInit without blocking synchronous attach and cleans up cleanly on stop (#1578)', async () => {
    const spec = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    const doc = new FakeEventBus();
    const win = new EventTarget();
    const dispatched: RingThermalsHudDetail[] = [];
    doc.addEventListener(RING_THERMALS_EVENT, (ev) => {
      dispatched.push((ev as CustomEvent<RingThermalsHudDetail>).detail);
    });

    const app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
      spec,
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 100, u: 0, h: 12 }, look: [0, 0] }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 12 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
      }),
      onRingChange: () => () => {},
    };

    const ctrl = attachRingThermals(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      intervalMs: 500,
      progressiveInit: true,
    });

    // Synchronous attach emits initial sample immediately without waiting for progressive column warm-up.
    expect(dispatched.length).toBe(1);
    expect(dispatched[0]?.active).toBe(true);

    // Stopping mid-warmup cancels queued column scans cleanly without throwing or dispatching extra events.
    ctrl.stop();
    const countAfterStop = dispatched.length;
    await new Promise((r) => setTimeout(r, 25));
    expect(dispatched.length).toBe(countAfterStop);
  });

  it('sanitizes NaN/Inf intervalMs & 0/NaN/throwing nowMs, guards nullish hotkey/next.spec/degenerate rings & isolates stop()/ground throws (#2006)', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;

    // Nullish hotkey arguments safely return true (ignore).
    expect(shouldIgnoreThermalsHotkey(null, null)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), undefined)).toBe(true);

    const doc = new FakeEventBus();
    const win = new EventTarget();
    const dispatched: RingThermalsHudDetail[] = [];
    doc.addEventListener(RING_THERMALS_EVENT, (ev) => {
      dispatched.push((ev as CustomEvent<RingThermalsHudDetail>).detail);
    });

    let pos: RingPos = { ts0: 1, s: 10, u: 0, h: 50 };
    let clockValue: number | 'throw' = 0;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as [number, number] }),
      readCurrentView: () => ({
        pos,
        look: [0, 0] as [number, number],
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringListeners.add(cb);
        return () => {
          throw new Error('offRingChange failed');
        };
      },
    } as unknown as App;

    // intervalMs = NaN must fall back to 100 ms (not spin at 0 ms); tMs = 0 must count as a valid first timestamp.
    const ctrl = attachRingThermals(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      intervalMs: Number.NaN,
      featuresOverride: [],
      getGroundHeightM: () => {
        throw new Error('terrain probe failed');
      },
      nowMs: () => {
        if (clockValue === 'throw') throw new Error('clock failed');
        return clockValue;
      },
    });
    expect(dispatched.length).toBe(1);

    // Move 1.5 m in 100 ms starting from tMs = 0 -> airspeed ~ 15 m/s (previously dropped because prevSampleMs === 0).
    pos = { ts0: 1, s: 11.5, u: 0, h: 50 };
    clockValue = 100;
    vi.advanceTimersByTime(100);
    expect(dispatched.length).toBe(2);
    expect(dispatched.at(-1)?.airspeedMps ?? 0).toBeGreaterThan(10);

    // NaN / throwing clock must not poison subsequent samples.
    clockValue = Number.NaN;
    pos = { ts0: 1, s: 13.0, u: 0, h: 50 };
    const nanSample = ctrl.sampleNow();
    expect(Number.isFinite(nanSample?.airspeedMps ?? Number.NaN)).toBe(true);
    clockValue = 'throw';
    expect(() => ctrl.sampleNow()).not.toThrow();

    clockValue = 300;
    ctrl.sampleNow();
    pos = { ts0: 1, s: 14.5, u: 0, h: 50 };
    clockValue = 400;
    const recovered = ctrl.sampleNow();
    expect(recovered?.airspeedMps ?? 0).toBeGreaterThan(10);

    // Malformed onRingChange missing spec must be ignored cleanly, and degenerate spec must stay finite.
    for (const cb of ringListeners) {
      expect(() => cb({} as AppRingUpdate)).not.toThrow();
      cb({
        spec: { ...spec, circumferenceM: 0, gravityG: Number.NaN },
        address: { ring: spec.name, overrides: {}, flags: ['ring-thermals'] },
        spawn: pos,
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'small',
        toClass: 'small',
        keepView: false,
      });
    }
    expect(Number.isFinite(dispatched.at(-1)?.effectiveG ?? Number.NaN)).toBe(true);

    // Throwing offRingChange disposer in stop() must not prevent final inactive dispatch.
    expect(() => ctrl.stop()).not.toThrow();
    expect(dispatched.at(-1)?.active).toBe(false);
  });

  it('guards isComposing, Shadow DOM composedPath, aria-modal, throwing querySelector/dispatchEvent, and malformed sim messages', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;

    const doc = new FakeEventBus();
    const asDoc = doc as unknown as Document;

    // IME composing & Shadow DOM composedPath()[0] editable element must suppress KeyL.
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ isComposing: true }), asDoc)).toBe(true);
    expect(
      shouldIgnoreThermalsHotkey(
        fakeKeyEvent({
          composedPath: () => [
            { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget,
          ],
        }),
        asDoc,
      ),
    ).toBe(true);

    // [aria-modal="true"]:not([hidden]) & throwing querySelector handling.
    const modalDoc = {
      activeElement: null,
      documentElement: doc.documentElement,
      querySelector: (sel: string) =>
        sel === '[aria-modal="true"]:not([hidden])' ? ({} as Element) : null,
    } as unknown as Document;
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), modalDoc)).toBe(true);

    const throwingDoc = {
      activeElement: null,
      documentElement: doc.documentElement,
      querySelector: () => {
        throw new Error('selector failed');
      },
    } as unknown as Document;
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), throwingDoc)).toBe(false);

    // Throwing dispatchEvent, throwing collectThermalColumns, and malformed sim messages stay isolated.
    const win = new EventTarget();
    const listeners = new Map<string, Set<(m: SimToMain) => void>>();
    const app = {
      spec,
      sim: {
        on: (kind: string, cb: (m: SimToMain) => void) => {
          let set = listeners.get(kind);
          if (!set) {
            set = new Set();
            listeners.set(kind, set);
          }
          set.add(cb);
          return () => {
            set?.delete(cb);
          };
        },
      },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 2, s: 100, u: 0, h: 60 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => ({
        pos: { ts0: 2, s: 100, u: 0, h: 60 },
        look: [0, 0] as [number, number],
        timeS: 0,
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const flakyDoc = new FakeEventBus();
    flakyDoc.dispatchEvent = () => {
      throw new Error('dispatch failed');
    };

    const throwingSpec = {
      ...spec,
      get features(): Feature[] {
        throw new Error('features getter threw');
      },
    };

    const ctrl = attachRingThermals(
      { ...app, spec: throwingSpec },
      {
        doc: flakyDoc as unknown as Document,
        win: win as unknown as Window,
        intervalMs: 100,
      },
    );

    // Malformed view & repairedMask payloads must not throw.
    for (const cb of listeners.get('view') ?? []) {
      expect(() => cb(null as unknown as SimToMain)).not.toThrow();
      expect(() =>
        cb({ kind: 'view', tick: Number.NaN, pos: null } as unknown as SimToMain),
      ).not.toThrow();
    }
    for (const cb of listeners.get('repairedMask') ?? []) {
      expect(() => cb(null as unknown as SimToMain)).not.toThrow();
      expect(() =>
        cb({ kind: 'repairedMask', mask: Number.NaN } as unknown as SimToMain),
      ).not.toThrow();
    }

    expect(() => ctrl.sampleNow()).not.toThrow();
    expect(() => ctrl.stop()).not.toThrow();
    expect(() => vi.advanceTimersByTime(200)).not.toThrow();
  });
});
