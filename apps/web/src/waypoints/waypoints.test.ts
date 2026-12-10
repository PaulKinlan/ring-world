// Unit tests for `?flags=waypoints` (#2282): seam-safe bearings, 6 curated landmarks,
// cap-32 localStorage persistence, adaptive Foot/Flycycle/Ship ETA, shareable Ring-Address
// URLs, and #5106 keyboard/Clean-View/DOM teardown hygiene.
import { parseAddress } from '@arcward/address';
import type { RingSpec, WorldAddress } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import waypointsFlag, { WAYPOINTS_FLAG } from '../flags/waypoints.ts';
import {
  attachWaypoints,
  shouldIgnorePinDropHotkey,
  shouldIgnoreWaypointsDrawerHotkey,
} from './boot.ts';
import {
  buildWaypointShareUrl,
  CURATED_RING_LANDMARKS,
  computeWaypointBearing,
  formatDistanceM,
  formatEtaS,
  resolveCuratedLandmarks,
  resolveEffectiveTravelSpeedMps,
  safeSignedDeltaS,
  type WaypointRecord,
} from './model.ts';
import {
  appendCustomWaypoint,
  loadCustomWaypoints,
  MAX_CUSTOM_WAYPOINTS,
  type StorageLike,
  sanitizeWaypointLabel,
  saveCustomWaypoints,
  waypointStorageKey,
} from './storage.ts';
import { WAYPOINTS_CSS } from './ui.ts';

function makeSpec(ring = 'amber-hollow'): RingSpec {
  return ringSpecFromName(ring).spec;
}

function makeFakeDom() {
  const winListeners = new Map<string, Set<EventListener>>();
  const headNodes: FakeElement[] = [];
  const bodyNodes: FakeElement[] = [];

  class FakeClassList {
    readonly tokens = new Set<string>();
    add(...t: string[]) {
      for (const x of t) this.tokens.add(x);
    }
    remove(...t: string[]) {
      for (const x of t) this.tokens.delete(x);
    }
    contains(t: string) {
      return this.tokens.has(t);
    }
  }

  class FakeElement {
    tagName: string;
    id = '';
    className = '';
    textContent = '';
    value = '';
    type = '';
    placeholder = '';
    maxLength = 0;
    hidden = false;
    isContentEditable = false;
    children: FakeElement[] = [];
    attributes: Record<string, string> = {};
    style: Record<string, string> = {};
    classList = new FakeClassList();
    listeners = new Map<string, Set<EventListener>>();
    parent: FakeElement | null = null;

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    append(...nodes: FakeElement[]) {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(node: FakeElement) {
      node.parent = this;
      this.children.push(node);
      return node;
    }
    replaceChildren(...nodes: FakeElement[]) {
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    setAttribute(k: string, v: string) {
      this.attributes[k] = v;
    }
    getAttribute(k: string) {
      return Object.hasOwn(this.attributes, k) ? this.attributes[k] : null;
    }
    addEventListener(type: string, fn: EventListener) {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }
    removeEventListener(type: string, fn: EventListener) {
      this.listeners.get(type)?.delete(fn);
    }
    click() {
      for (const fn of [...(this.listeners.get('click') ?? [])]) {
        fn({ type: 'click', target: this } as unknown as Event);
      }
    }
    select() {}
    remove() {
      const idx = headNodes.indexOf(this);
      if (idx >= 0) headNodes.splice(idx, 1);
      const bidx = bodyNodes.indexOf(this);
      if (bidx >= 0) bodyNodes.splice(bidx, 1);
      if (this.parent) {
        this.parent.children = this.parent.children.filter((c) => c !== this);
      }
    }
  }

  const head = new FakeElement('head');
  head.appendChild = (node: FakeElement) => {
    headNodes.push(node);
    head.children.push(node);
    return node;
  };
  const body = new FakeElement('body');
  body.appendChild = (node: FakeElement) => {
    bodyNodes.push(node);
    body.children.push(node);
    return node;
  };
  const docEl = new FakeElement('html');

  const doc = {
    head,
    body,
    documentElement: docEl,
    activeElement: null as unknown,
    modalOpen: false,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById(id: string) {
      return headNodes.find((n) => n.id === id) ?? bodyNodes.find((n) => n.id === id) ?? null;
    },
    querySelector(sel: string) {
      if (sel === 'dialog[open]' || sel === '[aria-modal="true"]:not([hidden])') {
        return doc.modalOpen ? ({} as Element) : null;
      }
      if (sel === '.aw-ui.aw-clean' || sel === '.aw-clean') {
        return docEl.classList.contains('aw-clean') || body.classList.contains('aw-clean')
          ? ({} as Element)
          : null;
      }
      return null;
    },
  };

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
    dispatchKey(opts: Record<string, unknown>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault() {
          ev.defaultPrevented = true;
        },
        ...opts,
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) {
        fn(ev as unknown as Event);
      }
      return ev;
    },
  };

  return { doc, win, headNodes, bodyNodes, docEl, body, winListeners, FakeElement };
}

function makeFakeApp(spec = makeSpec()): {
  app: App;
  emitView: () => void;
  setPos: (s: number, u: number, h: number, yaw?: number) => void;
} {
  let pos = { ts0: 0, s: 100, u: 0, h: 12 };
  let look: [number, number] = [0, 0];
  const mode: 'walk' | 'fly' = 'walk';
  const viewListeners = new Set<(m: unknown) => void>();

  const app = {
    spec,
    address: { ring: spec.name, overrides: {}, flags: ['waypoints'] } as WorldAddress,
    flags: ['waypoints'],
    sim: {
      on(type: string, fn: (m: unknown) => void) {
        if (type === 'view') viewListeners.add(fn);
        return () => viewListeners.delete(fn);
      },
    },
    readCurrentView: () => ({ pos, look, timeS: 0, mode }),
    exitPointerLock: vi.fn(),
  } as unknown as App;

  return {
    app,
    emitView() {
      for (const fn of viewListeners) fn({ pos, look, mode, timeS: 0 });
    },
    setPos(s: number, u: number, h: number, yaw = 0) {
      pos = { ts0: 0, s, u, h };
      look = [yaw, 0];
    },
  };
}

describe('waypoints flag & model (#2282)', () => {
  it('registers lazy waypoints flag with zero bare-/ side effects', () => {
    expect(WAYPOINTS_FLAG).toBe('waypoints');
    expect(waypointsFlag.name).toBe('waypoints');
    expect(waypointsFlag.turnsOn).toMatch(/compass|landmarks|pins/i);
  });

  it('projects 6 curated landmarks onto any RingSpec with seam-safe bearings, adaptive ETA, and shareable URLs', () => {
    const spec = makeSpec('tessaly-dawn');
    const addr: WorldAddress = { ring: spec.name, overrides: {}, flags: ['waypoints'] };
    const landmarks = resolveCuratedLandmarks(spec);
    expect(landmarks).toHaveLength(6);
    expect(CURATED_RING_LANDMARKS).toHaveLength(6);

    // Seam wrapping across s = 0: viewer near end of ring looking at target near start of ring.
    const circ = spec.circumferenceM;
    const fromEnd = { ts0: 0, s: circ - 200, u: 0, h: 10 };
    const toStart = { ts0: 0, s: 300, u: 0, h: 10 };
    expect(safeSignedDeltaS(fromEnd, toStart, circ)).toBeCloseTo(500, 3);
    expect(safeSignedDeltaS(toStart, fromEnd, circ)).toBeCloseTo(-500, 3);

    // Extreme ts0 = 1e305 & -0 guard.
    const extremeDelta = safeSignedDeltaS(
      { ts0: 1e305, s: -0, u: 0, h: 0 },
      { ts0: 1e305, s: 250, u: 0, h: 0 },
      circ,
    );
    expect(Number.isFinite(extremeDelta)).toBe(true);
    expect(
      Object.is(
        safeSignedDeltaS({ ts0: 0, s: -0, u: 0, h: 0 }, { ts0: 0, s: 0, u: 0, h: 0 }, circ),
        0,
      ),
    ).toBe(true);

    // Bearing 0 deg = +s, 90 deg = +u, 270 deg = -u.
    const targetEast: WaypointRecord = {
      id: 'pin:east',
      kind: 'pin',
      name: 'Starboard Marker',
      category: 'pin',
      summary: 'Test',
      pos: { ts0: 0, s: 0, u: 500, h: 10 },
      createdAtMs: 1,
    };
    const bEast = computeWaypointBearing(
      spec,
      addr,
      { ts0: 0, s: 0, u: 0, h: 10 },
      [Math.PI / 2, 0],
      targetEast,
      { mode: 'flycycle' },
    );
    expect(bEast.bearingDeg).toBeCloseTo(90, 4);
    expect(bEast.relativeAngleDeg).toBeCloseTo(0, 4);
    expect(bEast.cardinal).toBe('STBD');
    expect(bEast.etaS).toBeCloseTo(500 / 185, 3);

    // Shareable Ring-Address URL round-trips cleanly via parseAddress.
    const firstLandmark = landmarks[0];
    expect(firstLandmark).toBeDefined();
    const shareUrl = buildWaypointShareUrl(spec, addr, (firstLandmark as WaypointRecord).pos);
    expect(shareUrl.startsWith(`/r/${spec.name}/`)).toBe(true);
    const parsed = parseAddress(shareUrl);
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) {
      expect(parsed.ring).toBe(spec.name);
      expect(parsed.sector).toBeTruthy();
    }

    expect(formatDistanceM(420)).toBe('420 m');
    expect(formatDistanceM(2_450)).toBe('2.45 km');
    expect(formatEtaS(75)).toBe('1m 15s');
    expect(resolveEffectiveTravelSpeedMps({ mode: 'ship' })).toBe(720);
  });

  it('persists up to 32 pins safely in localStorage and resists corrupt/blocked storage', () => {
    const store = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    let pins: WaypointRecord[] = [];
    for (let i = 1; i <= 35; i += 1) {
      pins = appendCustomWaypoint(pins, {
        id: `pin:${i}`,
        kind: 'pin',
        name: `Pin ${i}`,
        category: 'pin',
        summary: 'Pin',
        pos: { ts0: 0, s: i * 10, u: 0, h: 10 },
        createdAtMs: i,
      });
    }
    expect(pins).toHaveLength(MAX_CUSTOM_WAYPOINTS);
    expect(pins[0]?.id).toBe('pin:4');
    expect(saveCustomWaypoints('amber-hollow', 'great', pins, storage)).toBe(true);

    const loaded = loadCustomWaypoints('amber-hollow', 'great', storage);
    expect(loaded).toHaveLength(32);
    expect(loaded[31]?.id).toBe('pin:35');

    // Control char sanitization & prototype-polluted JSON payloads rejected safely.
    expect(sanitizeWaypointLabel('  Ridge\u0007\u001b Pin  ')).toBe('Ridge   Pin');
    store.set(
      waypointStorageKey('amber-hollow', 'great'),
      '[{"id":"bad","pos":{"ts0":null}},{"__proto__":{"polluted":true}}]',
    );
    expect(loadCustomWaypoints('amber-hollow', 'great', storage)).toEqual([]);

    // Blocked private localStorage never throws.
    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadCustomWaypoints('amber-hollow', 'great', throwingStorage)).toEqual([]);
    expect(saveCustomWaypoints('amber-hollow', 'great', loaded, throwingStorage)).toBe(false);
  });

  it('enforces #5106 CSS, Shift+M / Alt+Shift+, guards, Escape drawer close, copy URL & idempotent stop()', async () => {
    expect(WAYPOINTS_CSS).not.toContain('!important');
    expect(WAYPOINTS_CSS).not.toContain('.aw-ui[hidden]');
    expect(WAYPOINTS_CSS).toContain('body:has(.aw-ui.aw-clean)');

    const dom = makeFakeDom();
    const { app, emitView, setPos } = makeFakeApp();
    const copied: string[] = [];
    const store = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };

    const handle = attachWaypoints(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window & typeof globalThis,
      storage,
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
    });

    expect(dom.headNodes.some((n) => n.id === 'aw-waypoints-style')).toBe(true);
    expect(dom.bodyNodes.some((n) => n.className === 'aw-waypoints-root')).toBe(true);

    // Hotkey guards: IME 229, editable target, modal, Clean View all block Shift+M and Alt+Shift+,.
    expect(
      shouldIgnorePinDropHotkey(
        { code: 'KeyM', shiftKey: true, isComposing: true },
        dom.doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreWaypointsDrawerHotkey(
        { code: 'Comma', altKey: true, shiftKey: true, keyCode: 229 },
        dom.doc as unknown as Document,
      ),
    ).toBe(true);
    const inputEl = new dom.FakeElement('input');
    inputEl.type = 'text';
    expect(
      shouldIgnorePinDropHotkey(
        { code: 'KeyM', shiftKey: true, target: inputEl as unknown as EventTarget },
        dom.doc as unknown as Document,
      ),
    ).toBe(true);

    dom.doc.modalOpen = true;
    expect(dom.win.dispatchKey({ code: 'KeyM', shiftKey: true }).defaultPrevented).toBe(false);
    dom.doc.modalOpen = false;

    dom.docEl.classList.add('aw-clean');
    expect(
      dom.win.dispatchKey({ code: 'Comma', altKey: true, shiftKey: true }).defaultPrevented,
    ).toBe(false);
    dom.docEl.classList.remove('aw-clean');

    // Valid Alt+Shift+, opens drawer & releases pointer lock; Escape closes it cleanly.
    const openEv = dom.win.dispatchKey({ code: 'Comma', altKey: true, shiftKey: true });
    expect(openEv.defaultPrevented).toBe(true);
    expect(app.exitPointerLock).toHaveBeenCalledTimes(1);

    const escEv = dom.win.dispatchKey({ code: 'Escape' });
    expect(escEv.defaultPrevented).toBe(true);

    // Valid Shift+M drops a pin at live coordinates and persists to storage.
    setPos(450, 120, 42, 0.5);
    emitView();
    const pinEv = dom.win.dispatchKey({ code: 'KeyM', shiftKey: true });
    expect(pinEv.defaultPrevented).toBe(true);
    const activeSpec = app.spec as RingSpec;
    expect(loadCustomWaypoints(activeSpec.name, activeSpec.ringClass, storage)).toHaveLength(1);
    expect(handle.getBearings()[0]?.shareUrl).toContain(`/r/${activeSpec.name}/`);

    // Copy Link button works asynchronously without error.
    handle.toggleDrawer(true);
    const copyBtns: Array<{ click(): void }> = [];
    const walk = (n: InstanceType<typeof dom.FakeElement>) => {
      if (n.tagName === 'BUTTON' && n.textContent === 'Copy Link') copyBtns.push(n);
      for (const c of n.children) walk(c);
    };
    walk(handle.ui.root as unknown as InstanceType<typeof dom.FakeElement>);
    expect(copyBtns.length).toBeGreaterThan(0);
    copyBtns[0]?.click();
    await Promise.resolve();
    expect(copied.length).toBe(1);

    // Idempotent stop() removes DOM, <style>, and listeners cleanly.
    handle.stop();
    handle.stop();
    expect(dom.headNodes.some((n) => n.id === 'aw-waypoints-style')).toBe(false);
    expect(dom.bodyNodes.some((n) => n.className === 'aw-waypoints-root')).toBe(false);
    expect(dom.winListeners.get('keydown')?.size ?? 0).toBe(0);
  });
});
