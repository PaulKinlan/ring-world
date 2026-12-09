import type { SimToMain } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import waypointsFlag, { WAYPOINTS_FLAG } from '../flags/waypoints.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachWaypoints, WAYPOINTS_EVENT } from './boot.ts';
import {
  addUserWaypoint,
  computeWaypointBearing,
  curatedRingLandmarks,
  formatDistanceM,
  formatEta,
  loadUserWaypoints,
  MAX_USER_WAYPOINTS,
  removeUserWaypoint,
  sanitizeWaypointLabel,
  saveUserWaypoints,
  shouldIgnoreWaypointHotkey,
  WAYPOINT_CYCLE_KEY,
  WAYPOINT_DROP_KEY,
} from './state.ts';
import { createWaypointsUi } from './ui.ts';

class StubDoc extends EventTarget {
  activeElement: Element | null = null;
  openDialog = false;
  ariaModal = false;
  cleanRoot = false;

  readonly documentElement = {
    classList: {
      contains: (c: string) => c === 'aw-clean' && this.cleanRoot,
    },
  };

  querySelector(sel: string): Element | null {
    if (sel === 'dialog[open]' && this.openDialog) return {} as Element;
    if (sel === '[aria-modal="true"]:not([hidden])' && this.ariaModal) return {} as Element;
    return null;
  }
}

function fakeKey(code: string, overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  let prevented = false;
  return {
    code,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    get defaultPrevented() {
      return prevented || Boolean(overrides.defaultPrevented);
    },
    preventDefault() {
      prevented = true;
    },
    target: { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget,
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe('waypoints & compass math, CRUD, #5106 guards, and controller', () => {
  it('computes shortest-arc ring-seam distance, 0/90/180/270 azimuth bearings, and adaptive ETAs', () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const c = spec.circumferenceM;

    // 100 m behind s=0 (c - 100) to s=100 crosses the seam forward (+s): ds = +200 m, azimuth = 0 deg.
    const seamOrigin = { ts0: Math.floor((c - 100) / 64), s: (c - 100) % 64, u: 0, h: 10 };
    const seamBearing = computeWaypointBearing(
      spec,
      seamOrigin,
      0,
      {
        id: 't0',
        label: 'Ahead',
        kind: 'user',
        pos: { ts0: 1, s: 36, u: 0, h: 30 },
        summary: '',
      },
      'walk',
    );
    expect(seamBearing.dsM).toBeCloseTo(200, 6);
    expect(seamBearing.duM).toBe(0);
    expect(seamBearing.dhM).toBe(20);
    expect(seamBearing.distanceM).toBeCloseTo(200, 6);
    expect(seamBearing.azimuthDeg).toBeCloseTo(0, 6);
    expect(seamBearing.etaS).toBeCloseTo(40, 6); // 200 m / 5 m/s walk

    // Starboard (+u) -> 90 deg; relative to viewer looking 90 deg is 0 deg straight ahead.
    const stbd = computeWaypointBearing(
      spec,
      { ts0: 0, s: 0, u: 0, h: 0 },
      Math.PI / 2,
      {
        id: 't1',
        label: 'Starboard',
        kind: 'user',
        pos: { ts0: 0, s: 0, u: 1200, h: 0 },
        summary: '',
      },
      'ship',
    );
    expect(stbd.azimuthDeg).toBeCloseTo(90, 6);
    expect(stbd.relativeDeg).toBeCloseTo(0, 6);
    expect(stbd.etaS).toBeCloseTo(2, 6); // 1200 m / 600 m/s ship

    // Antispinward (-s) -> 180 deg; Port (-u) -> 270 deg.
    const anti = computeWaypointBearing(
      spec,
      { ts0: 0, s: 100, u: 0, h: 0 },
      0,
      { id: 't2', label: 'Anti', kind: 'user', pos: { ts0: 0, s: 0, u: 0, h: 0 }, summary: '' },
      'flycycle',
    );
    expect(anti.azimuthDeg).toBeCloseTo(180, 6);

    const port = computeWaypointBearing(
      spec,
      { ts0: 0, s: 0, u: 100, h: 0 },
      0,
      { id: 't3', label: 'Port', kind: 'user', pos: { ts0: 0, s: 0, u: 0, h: 0 }, summary: '' },
      'flycycle',
    );
    expect(port.azimuthDeg).toBeCloseTo(270, 6);
    expect(formatDistanceM(2500)).toBe('2.50 km');
    expect(formatEta(180)).toBe('3.0 min');
  });

  it('builds 6 curated landmarks, caps user pins at 32, sanitizes labels, and isolates storage errors', () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const landmarks = curatedRingLandmarks(spec);
    expect(landmarks).toHaveLength(6);
    expect(new Set(landmarks.map((l) => l.id)).size).toBe(6);

    expect(sanitizeWaypointLabel('  \x00Peak\t\nRidge  ')).toBe('Peak Ridge');

    let pins = [] as ReturnType<typeof addUserWaypoint>;
    for (let i = 0; i < MAX_USER_WAYPOINTS + 5; i++) {
      pins = addUserWaypoint(pins, `Pin ${i}`, { ts0: 0, s: i, u: 0, h: 1 }, i);
    }
    expect(pins).toHaveLength(MAX_USER_WAYPOINTS);
    expect(pins[0]?.label).toBe('Pin 5');
    pins = removeUserWaypoint(pins, pins[0]?.id ?? '');
    expect(pins).toHaveLength(MAX_USER_WAYPOINTS - 1);

    const backing = new Map<string, string>();
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
    };
    expect(saveUserWaypoints(spec.name, pins, storage)).toBe(true);
    expect(loadUserWaypoints(spec.name, storage)).toHaveLength(MAX_USER_WAYPOINTS - 1);

    // Throwing & corrupt storage never propagate exceptions.
    expect(
      saveUserWaypoints(spec.name, pins, {
        getItem: () => null,
        setItem: () => {
          throw new Error('quota exceeded');
        },
      }),
    ).toBe(false);
    expect(
      loadUserWaypoints(spec.name, {
        getItem: () => '{not json',
        setItem: () => {},
      }),
    ).toEqual([]);
  });

  it('guards Shift+M / Shift+N against isComposing, Shadow DOM targets, aria-modal, and .aw-clean (#5106)', () => {
    const doc = new StubDoc();
    const asDoc = doc as unknown as Document;

    expect(shouldIgnoreWaypointHotkey(null, null, WAYPOINT_DROP_KEY)).toBe(true);
    expect(shouldIgnoreWaypointHotkey(fakeKey(WAYPOINT_DROP_KEY), asDoc, WAYPOINT_DROP_KEY)).toBe(
      false,
    );
    expect(
      shouldIgnoreWaypointHotkey(
        fakeKey(WAYPOINT_CYCLE_KEY, { isComposing: true }),
        asDoc,
        WAYPOINT_CYCLE_KEY,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreWaypointHotkey(
        fakeKey(WAYPOINT_DROP_KEY, {
          composedPath: () => [
            { tagName: 'TEXTAREA', isContentEditable: false } as unknown as EventTarget,
          ],
        }),
        asDoc,
        WAYPOINT_DROP_KEY,
      ),
    ).toBe(true);

    doc.ariaModal = true;
    expect(shouldIgnoreWaypointHotkey(fakeKey(WAYPOINT_DROP_KEY), asDoc, WAYPOINT_DROP_KEY)).toBe(
      true,
    );
    doc.ariaModal = false;

    doc.cleanRoot = true;
    expect(shouldIgnoreWaypointHotkey(fakeKey(WAYPOINT_CYCLE_KEY), asDoc, WAYPOINT_CYCLE_KEY)).toBe(
      true,
    );
  });

  it('handles Shift+M drop, Shift+N cycle, copy link fallback, ring swaps, and idempotent stop()', async () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const alt = ringSpecFromName('kulnon-berosrus', { ringClass: 'great' }).spec;
    const pos = { ts0: 1, s: 10, u: 5, h: 42 };
    const viewListeners = new Set<(m: SimToMain) => void>();
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: [WAYPOINTS_FLAG] },
      flags: [WAYPOINTS_FLAG],
      sim: {
        on: (kind: string, cb: (m: SimToMain) => void) => {
          if (kind === 'view') {
            viewListeners.add(cb);
            return () => viewListeners.delete(cb);
          }
          return () => {};
        },
      },
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'walk' as const }),
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const doc = new StubDoc();
    const win = Object.assign(new EventTarget(), {
      location: { origin: 'https://arcward.app' },
    });
    const snapshots: unknown[] = [];
    doc.addEventListener(WAYPOINTS_EVENT, (ev) => {
      snapshots.push((ev as CustomEvent).detail);
    });

    const obsSpy = vi.spyOn(obs, 'event').mockImplementation(() => {
      throw new Error('obs failure');
    });

    const store = new Map<string, string>();
    try {
      const ctrl = attachWaypoints(app, {
        doc: doc as unknown as Document,
        win: win as unknown as Window,
        mountUi: false,
        storage: {
          getItem: (k) => store.get(k) ?? null,
          setItem: (k, v) => {
            store.set(k, v);
          },
        },
        copyText: async () => {
          throw new Error('clipboard denied');
        },
      });

      expect(ctrl.snapshot.landmarks).toHaveLength(6);

      win.dispatchEvent(
        Object.assign(new Event('keydown'), {
          code: WAYPOINT_DROP_KEY,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          isComposing: false,
        }),
      );
      expect(ctrl.snapshot.userPins).toHaveLength(1);
      const pinnedId = ctrl.snapshot.userPins[0]?.id ?? '';
      expect(ctrl.snapshot.activeId).toBe(pinnedId);

      const copied = await ctrl.copyShareLink();
      expect(copied).toContain('https://arcward.app/r/amber-reach');

      win.dispatchEvent(
        Object.assign(new Event('keydown'), {
          code: WAYPOINT_CYCLE_KEY,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          isComposing: false,
        }),
      );
      expect(ctrl.snapshot.activeId).not.toBe(pinnedId);

      for (const cb of ringListeners) {
        cb({
          spec: alt,
          address: { ring: alt.name, overrides: {}, flags: [WAYPOINTS_FLAG] },
          spawn: pos,
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
          fromClass: 'small',
          toClass: 'great',
          keepView: false,
        });
      }
      expect(ctrl.snapshot.landmarks).toHaveLength(6);
      expect(snapshots.length).toBeGreaterThan(2);

      ctrl.stop();
      ctrl.stop();
      expect(viewListeners.size).toBe(0);
      expect(ringListeners.size).toBe(0);
    } finally {
      obsSpy.mockRestore();
    }

    expect(SKELETON_DEFAULT_FLAGS).not.toContain(WAYPOINTS_FLAG);
    expect(allFlags().some((f) => f.name === WAYPOINTS_FLAG)).toBe(true);
    expect(waypointsFlag.configure).toBeUndefined();
  });

  it('isolates keydown propagation on mounted UI container except Escape and Shift+M/N', () => {
    const createNode = () => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      return {
        hidden: false,
        textContent: '',
        style: { left: '' },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        append() {},
        appendChild() {},
        replaceChildren() {},
        remove() {},
        addEventListener(t: string, fn: (ev: unknown) => void) {
          const arr = listeners.get(t) ?? [];
          arr.push(fn);
          listeners.set(t, arr);
        },
        removeEventListener(t: string, fn: (ev: unknown) => void) {
          listeners.set(
            t,
            (listeners.get(t) ?? []).filter((f) => f !== fn),
          );
        },
        dispatchKey(ev: unknown) {
          for (const fn of listeners.get('keydown') ?? []) fn(ev);
        },
      };
    };
    const rootRef: { current?: ReturnType<typeof createNode> } = {};
    const stubDoc = {
      head: { appendChild() {} },
      body: {
        appendChild(node: ReturnType<typeof createNode>) {
          rootRef.current = node;
        },
      },
      createElement: () => createNode(),
    } as unknown as Document;

    const ui = createWaypointsUi(stubDoc, {
      onToggleOpen() {},
      onDropPin() {},
      onCycleNext() {},
      onSetProfile() {},
      onSelect() {},
      onCopyLink() {},
      onDeletePin() {},
    });
    const root = rootRef.current;
    expect(root).toBeDefined();

    let spaceStopped = false;
    root?.dispatchKey({
      code: 'Space',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        spaceStopped = true;
      },
    });
    expect(spaceStopped).toBe(true);

    for (const code of [WAYPOINT_DROP_KEY, WAYPOINT_CYCLE_KEY]) {
      let stopped = false;
      root?.dispatchKey({
        code,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation() {
          stopped = true;
        },
      });
      expect(stopped).toBe(false);
    }

    let escapeStopped = false;
    root?.dispatchKey({
      code: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        escapeStopped = true;
      },
    });
    expect(escapeStopped).toBe(false);

    ui.dispose();
  });
});
