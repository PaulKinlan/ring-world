import { parseAddress } from '@arcward/address';
import { ringKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppViewSnapshot } from '../app.ts';
import { formatExplorerCountLabel } from '../shared-directory/explorers.ts';
import { addressFromView, buildRing, placeFromAddress, sectorOf, timeForT } from '../world.ts';
import {
  attachSharedWorldEntry,
  buildSharedWorldSwitchUrl,
  findRingExplorerCount,
  SHARED_WORLD_ENTRY_CSS,
} from './entry.ts';

interface StubNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type: string;
  disabled: boolean;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  style: Record<string, string>;
  children: StubNode[];
  parentNode: StubNode | null;
  focused: boolean;
  listeners: Map<string, Array<(ev: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: StubNode[]): void;
  appendChild(node: StubNode): StubNode;
  remove(): void;
  focus(): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatchEvent(ev: { type: string; preventDefault?: () => void }): boolean;
  click(): void;
  querySelectorAll(sel: string): StubNode[];
}

function makeStubNode(tagName: string): StubNode {
  const node: StubNode = {
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    hidden: false,
    type: '',
    disabled: false,
    dataset: {},
    attrs: new Map(),
    style: {},
    children: [],
    parentNode: null,
    focused: false,
    listeners: new Map(),
    setAttribute(name: string, value: string) {
      this.attrs.set(name, value);
      if (name === 'hidden') this.hidden = true;
    },
    getAttribute(name: string) {
      if (name === 'id' && this.id) return this.id;
      return this.attrs.get(name) ?? null;
    },
    removeAttribute(name: string) {
      this.attrs.delete(name);
      if (name === 'hidden') this.hidden = false;
    },
    append(...nodes: StubNode[]) {
      for (const child of nodes) this.appendChild(child);
    },
    appendChild(child: StubNode) {
      if (child.parentNode)
        child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      }
    },
    focus() {
      this.focused = true;
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = this.listeners.get(type);
      if (!list) return;
      this.listeners.set(
        type,
        list.filter((item) => item !== fn),
      );
    },
    dispatchEvent(ev: { type: string; preventDefault?: () => void }) {
      const list = [...(this.listeners.get(ev.type) ?? [])];
      for (const fn of list) fn(ev);
      return true;
    },
    click() {
      this.dispatchEvent({ type: 'click', preventDefault: () => {} });
    },
    querySelectorAll(sel: string) {
      const out: StubNode[] = [];
      const walk = (cur: StubNode) => {
        for (const c of cur.children) {
          if (sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1))) out.push(c);
          else if (sel.toUpperCase() === c.tagName) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  return node;
}

function makeStubDoc() {
  const head = makeStubNode('head');
  const body = makeStubNode('body');
  const documentElement = makeStubNode('html');
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const findById = (root: StubNode, id: string): StubNode | null => {
    if (root.id === id) return root;
    for (const c of root.children) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return null;
  };
  const doc = {
    head,
    body,
    documentElement,
    activeElement: null as StubNode | null,
    createElement(tag: string) {
      return makeStubNode(tag);
    },
    getElementById(id: string) {
      return findById(head, id) ?? findById(body, id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((item) => item !== fn),
      );
    },
    dispatchKeydown(key: string, extra: Record<string, unknown> = {}) {
      let defaultPrevented = false;
      const ev = {
        type: 'keydown',
        key,
        code: key === 'Escape' ? 'Escape' : key,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        keyCode: key === 'Escape' ? 27 : 0,
        target: body,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        ...extra,
      };
      for (const fn of [...(listeners.get('keydown') ?? [])]) fn(ev);
      return ev;
    },
  };
  return {
    doc: doc as unknown as Document & { dispatchKeydown: typeof doc.dispatchKeydown },
    head,
    body,
  };
}

function makeFakeApp(opts: {
  ring?: string;
  shared?: boolean;
  ts0?: number;
  s?: number;
  u?: number;
  t?: number;
  yawDeg?: number;
  pitchDeg?: number;
  flags?: string[];
  gen?: string;
}): App & { triggerRingChange: () => void; expectedSector: string } {
  const ring = opts.ring ?? 'amber-hollow';
  const { spec } = buildRing(ring, {}, { classAtmosphere: true });
  const pos = { ts0: opts.ts0 ?? 12, s: opts.s ?? 14.5, u: opts.u ?? -45.25, h: 0 };
  const sec = sectorOf(spec, pos);
  const baseAddr = parseAddress(
    `/${opts.shared ? 'w' : 'r'}/${ring}/${sec.sector}/${sec.x},${sec.y}?t=${opts.t ?? 0.42}&look=${opts.yawDeg ?? 135},${opts.pitchDeg ?? -12}`,
  );
  if ('error' in baseAddr) throw new Error(baseAddr.error);
  const address = {
    ...baseAddr,
    ...(opts.flags ? { flags: opts.flags } : {}),
    ...(opts.gen ? { gen: opts.gen } : {}),
  };
  const place = placeFromAddress(spec, address);
  if (!place) throw new Error('failed to resolve placeFromAddress');
  const view: AppViewSnapshot = {
    pos: place.pos,
    look: [place.look[0], place.look[1]],
    timeS: timeForT(spec, place.pos, address.t ?? 0.42),
    mode: 'walk',
  };
  const ringListeners = new Set<() => void>();
  return {
    spec,
    address,
    flags: address.flags,
    hub: {} as App['hub'],
    started: Promise.resolve(true),
    firstFrame: Promise.resolve(),
    readCurrentView: () => view,
    readLiveView: () => ({ tick: 1, pos: view.pos, look: view.look }),
    onRingChange: (fn: () => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
    triggerRingChange() {
      for (const fn of ringListeners) fn();
    },
    expectedSector: sec.sector,
    stop: () => {},
  } as unknown as App & { triggerRingChange: () => void; expectedSector: string };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('web shared-world entry (#5909)', () => {
  it('switches /r/ -> /w/ and 1-click /w/ -> /r/ preserving exact ring, sector, coords and look, and t on the way back', () => {
    const soloApp = makeFakeApp({
      ring: 'amber-hollow',
      shared: false,
      ts0: 25,
      s: 41.25,
      u: -75.5,
      t: 0.675,
      yawDeg: 215.5,
      pitchDeg: 14.5,
    });
    const toShared = buildSharedWorldSwitchUrl({
      app: soloApp,
      targetMode: 'shared',
      search: '?telemetry=off&q=high',
    });
    expect(toShared).not.toBeNull();
    const parsedShared = parseAddress(toShared as string);
    expect('error' in parsedShared).toBe(false);
    const curView = soloApp.readCurrentView?.();
    const spec = soloApp.spec;
    if (!curView || !spec) throw new Error('missing curView/spec');
    const expectedFromView = addressFromView(spec, soloApp.address, {
      pos: curView.pos,
      look: [curView.look[0], curView.look[1]],
      timeS: curView.timeS,
    });
    if (!('error' in parsedShared)) {
      expect(parsedShared.shared).toBe(true);
      expect(parsedShared.ring).toBe('amber-hollow');
      expect(parsedShared.sector).toBe(soloApp.expectedSector);
      expect(parsedShared.x).toBeCloseTo(expectedFromView.x ?? 0, 2);
      expect(parsedShared.y).toBeCloseTo(expectedFromView.y ?? 0, 2);
      // Everyone in a shared world is at its own time (design 79).
      expect(parsedShared.t).toBeUndefined();
      expect(parsedShared.look?.[0]).toBeCloseTo(215.5, 0);
      expect(parsedShared.look?.[1]).toBeCloseTo(14.5, 0);
    }
    expect(toShared).toContain('telemetry=off');
    expect(toShared).toContain('q=high');

    // Verify 1-click back to solo preserves pose/time and drops shared-only explicit flags.
    const sharedApp = makeFakeApp({
      ring: 'amber-hollow',
      shared: true,
      ts0: 25,
      s: 41.25,
      u: -75.5,
      t: 0.675,
      yawDeg: 215.5,
      pitchDeg: 14.5,
      flags: ['live-presence', 'shared-edits', 'shared-worlds', 'debug-grid'],
    });
    const backToSolo = buildSharedWorldSwitchUrl({
      app: sharedApp,
      targetMode: 'solo',
      search: '?telemetry=off&flags=live-presence,shared-edits,debug-grid',
    });
    expect(backToSolo).not.toBeNull();
    const parsedSolo = parseAddress(backToSolo as string);
    expect('error' in parsedSolo).toBe(false);
    if (!('error' in parsedSolo)) {
      expect(parsedSolo.shared).toBeUndefined();
      expect(parsedSolo.ring).toBe('amber-hollow');
      expect(parsedSolo.sector).toBe(sharedApp.expectedSector);
      expect(parsedSolo.x).toBeCloseTo(expectedFromView.x ?? 0, 2);
      expect(parsedSolo.y).toBeCloseTo(expectedFromView.y ?? 0, 2);
      expect(parsedSolo.t).toBeCloseTo(0.675, 2);
      expect(parsedSolo.look?.[0]).toBeCloseTo(215.5, 0);
      expect(parsedSolo.look?.[1]).toBeCloseTo(14.5, 0);
      expect(parsedSolo.flags).toEqual(['debug-grid']);
    }
  });

  it('resolves ring explorer count from directory entries and hides when zero or unavailable', () => {
    const { spec } = buildRing('amber-hollow', {}, { classAtmosphere: true });
    const rk = ringKey(spec);
    expect(
      findRingExplorerCount(
        [
          {
            ringKey: 'amber-hollow-other',
            canonicalRingKey: rk,
            worldOpCount: 2,
            editOpCount: 0,
            regionCount: 1,
            lastActivityMs: 1000,
            hasAgentActivity: false,
            agentOpCount: 0,
            explorerCount: 5,
            habitatClass: 'Open Ring',
            generatorId: 'ring-v1',
            generatorLabel: 'Standard Open Ring',
            isCylinder: false,
          },
        ],
        spec,
        'amber-hollow',
      ),
    ).toBe(5);
    expect(formatExplorerCountLabel(5)).toBe('5 explorers on this ring');
    expect(formatExplorerCountLabel(1)).toBe('1 explorer on this ring');
    expect(formatExplorerCountLabel(0)).toBeNull();
    expect(formatExplorerCountLabel(Number.NaN)).toBeNull();
  });

  it('makes ZERO /_/w/directory requests on /r/ until user opens Explore with others, then navigates on confirm', async () => {
    const { doc, body } = makeStubDoc();
    const app = makeFakeApp({
      ring: 'amber-hollow',
      shared: false,
      ts0: 18,
      s: 4,
      u: 12,
      t: 0.35,
      yawDeg: 90,
      pitchDeg: -5,
    });
    const appSpec = app.spec;
    if (!appSpec) throw new Error('missing app.spec');
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        worlds: [
          {
            ringKey: ringKey(appSpec),
            worldOpCount: 4,
            editOpCount: 2,
            regionCount: 1,
            lastActivityMs: Date.now(),
            explorerCount: 3,
          },
        ],
      }),
    }));
    const navigated: string[] = [];

    const ctrl = attachSharedWorldEntry(app, {
      doc,
      pathname: '/r/amber-hollow',
      fetchFn: fetchSpy as unknown as typeof fetch,
      navigate: (url) => navigated.push(url),
    });

    // Zero network requests on initial solo mount or ring changes.
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    app.triggerRingChange();
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    const trigger = body.querySelectorAll('.aw-sw-entry__pill')[0];
    if (!trigger) throw new Error('missing trigger');
    expect(trigger.textContent).toBe('Explore with others');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Opening the control triggers one directory lookup and reveals explorer count.
    trigger.click();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      const countEl = body.querySelectorAll('.aw-sw-entry__count')[0];
      expect(countEl?.hidden).toBe(false);
      expect(countEl?.textContent).toBe('3 explorers on this ring');
    });

    const enterBtn = body.querySelectorAll('.aw-sw-entry__join')[0];
    if (!enterBtn) throw new Error('missing enterBtn');
    enterBtn.click();
    expect(navigated).toHaveLength(1);
    const navUrl = navigated[0];
    if (!navUrl) throw new Error('missing navigated url');
    const parsedDest = parseAddress(navUrl);
    expect('error' in parsedDest).toBe(false);
    if (!('error' in parsedDest)) {
      expect(parsedDest.shared).toBe(true);
      expect(parsedDest.ring).toBe('amber-hollow');
      expect(parsedDest.sector).toBe(app.expectedSector);
      expect(parsedDest.t).toBeUndefined();
    }

    // Escape closes the open card cleanly and restores focus to trigger.
    doc.dispatchKeydown('Escape');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.focused).toBe(true);
    ctrl.stop();
  });

  it('hides explorer count when count is zero or directory is unavailable, and supports 1-click Back to solo on /w/', async () => {
    const { doc, body } = makeStubDoc();
    const soloApp = makeFakeApp({ ring: 'dawn-arch', shared: false });
    const failingFetch = vi.fn(async () => ({ ok: false, status: 503 }));

    const soloCtrl = attachSharedWorldEntry(soloApp, {
      doc,
      pathname: '/',
      fetchFn: failingFetch as unknown as typeof fetch,
      navigate: () => {},
    });
    body.querySelectorAll('.aw-sw-entry__pill')[0]?.click();
    await vi.waitFor(() => {
      expect(failingFetch).toHaveBeenCalledTimes(1);
    });
    expect(body.querySelectorAll('.aw-sw-entry__count')[0]?.hidden).toBe(true);
    soloCtrl.stop();

    // Now test /w/ -> 1-click Back to solo with zero directory requests.
    const sharedDoc = makeStubDoc();
    const sharedFetch = vi.fn();
    const sharedApp = makeFakeApp({
      ring: 'dawn-arch',
      shared: true,
      ts0: 5,
      s: 2,
      u: 10,
      t: 0.55,
      yawDeg: 45,
      pitchDeg: 0,
    });
    const backNav: string[] = [];
    const sharedCtrl = attachSharedWorldEntry(sharedApp, {
      doc: sharedDoc.doc,
      pathname: '/w/dawn-arch',
      fetchFn: sharedFetch as unknown as typeof fetch,
      navigate: (u) => backNav.push(u),
    });
    const soloPill = sharedDoc.body.querySelectorAll('.aw-sw-entry__pill')[0];
    if (!soloPill) throw new Error('missing soloPill');
    expect(soloPill.textContent).toBe('Back to solo');
    soloPill.click();
    expect(sharedFetch).toHaveBeenCalledTimes(0);
    expect(backNav).toHaveLength(1);
    const backUrl = backNav[0];
    if (!backUrl) throw new Error('missing backUrl');
    const parsedBack = parseAddress(backUrl);
    expect('error' in parsedBack).toBe(false);
    if (!('error' in parsedBack)) {
      expect(parsedBack.shared).toBeUndefined();
      expect(parsedBack.ring).toBe('dawn-arch');
      expect(parsedBack.sector).toBe(sharedApp.expectedSector);
      expect(parsedBack.t).toBeCloseTo(0.55, 2);
    }
    sharedCtrl.stop();
  });

  it('includes Clean View CSS suppression, narrow-desktop compass clearance, recovery clearance, and forced-colors hygiene (#6601)', () => {
    expect(SHARED_WORLD_ENTRY_CSS).toContain('html.aw-clean .aw-sw-entry');
    expect(SHARED_WORLD_ENTRY_CSS).toContain('body.aw-clean .aw-sw-entry');
    expect(SHARED_WORLD_ENTRY_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-sw-entry');
    expect(SHARED_WORLD_ENTRY_CSS).toContain('@media (forced-colors: active)');
    expect(SHARED_WORLD_ENTRY_CSS).not.toContain('!important');
    // Desktop and narrow desktop (> 720px without .aw-phone) clear the 12..65.6px compass (top: 72px)
    // and never unconditionally pull up to top: 52px under @media (max-height: 450px).
    expect(SHARED_WORLD_ENTRY_CSS).toContain(
      'top: calc(max(12px, env(safe-area-inset-top, 0px)) + 60px);',
    );
    expect(SHARED_WORLD_ENTRY_CSS).not.toMatch(
      /@media \(max-height: 450px\) \{\s*\.aw-sw-entry\s*\{\s*top:\s*52px;/,
    );
    expect(SHARED_WORLD_ENTRY_CSS).toContain('@media (max-height: 450px) and (max-width: 720px)');
    expect(SHARED_WORLD_ENTRY_CSS).toContain(':where(body:has(.aw-ui.aw-phone)) .aw-sw-entry');
    expect(SHARED_WORLD_ENTRY_CSS).toContain('body:has(#boot-message:not([hidden])) .aw-sw-entry');
  });

  it('preserves Vite BASE_URL prefix across mode-switch URLs, coordinates, and shared pill state (#6210)', () => {
    vi.stubEnv('BASE_URL', '/ring-world/');

    const soloApp = makeFakeApp({
      ring: 'amber-hollow',
      shared: false,
      ts0: 2,
      s: 4,
      u: 8,
      t: 0.35,
    });
    const toShared = buildSharedWorldSwitchUrl({
      app: soloApp,
      targetMode: 'shared',
      search: '?q=high&terrainVersion=2',
    });
    expect(toShared).toMatch(/^\/ring-world\/w\/amber-hollow\//);
    expect(toShared).toContain('q=high');
    expect(toShared).toContain('terrainVersion=2');

    const { doc, body } = makeStubDoc();
    const navigated: string[] = [];
    const sharedApp = makeFakeApp({ ring: 'amber-hollow', shared: false, t: 0.35 });
    const ctrl = attachSharedWorldEntry(sharedApp, {
      doc,
      pathname: '/ring-world/w/amber-hollow',
      navigate: (u) => navigated.push(u),
    });
    expect(ctrl.sharedMode).toBe(true);
    const pill = body.querySelectorAll('.aw-sw-entry__pill')[0];
    expect(pill?.textContent).toBe('Back to solo');
    pill?.click();
    expect(navigated[0]).toMatch(/^\/ring-world\/r\/amber-hollow\//);
    ctrl.stop();

    const wrongPrefixApp = makeFakeApp({ ring: 'amber-hollow', shared: false });
    const wrongDoc = makeStubDoc();
    const wrongCtrl = attachSharedWorldEntry(wrongPrefixApp, {
      doc: wrongDoc.doc,
      pathname: '/ring-world-2/w/amber-hollow',
    });
    expect(wrongCtrl.sharedMode).toBe(false);
    wrongCtrl.stop();

    vi.unstubAllEnvs();
  });
});
