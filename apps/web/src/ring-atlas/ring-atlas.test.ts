import { parseAddress } from '@arcward/address';
import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import flag, { RING_ATLAS_FLAG } from '../flags/ring-atlas.ts';
import { attachRingAtlas } from './boot.ts';
import {
  buildBookmarkShareUrl,
  buildCurrentCoordShareUrl,
  buildFeaturedWorlds,
  describeAtlasStrips,
  detectAtlasPathKind,
  exportBookmarksJson,
  importBookmarksJson,
  isAtlasCoordinateOnWindowStrip,
  isSafeRelativeAtlasUrl,
  RING_ATLAS_MAX_BOOKMARKS,
  RING_ATLAS_STORAGE_KEY,
  readStoredBookmarks,
  resolveAtlasGeneratorId,
  resolveAtlasHabitatBadge,
  resolveOptionBStripCount,
  resolveSafeAtlasTeleport,
  sanitizeBookmark,
  sanitizeRingSlug,
  shouldToggleRingAtlas,
  writeStoredBookmarks,
} from './types.ts';

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
}

function makeFakeApp(name = 'velvet-ridge'): App {
  const live: LiveViewPose = {
    tick: 1,
    pos: { ts0: 2, s: 12.5, u: -45.25, h: 120.5 },
    look: [0.42, 0.15],
  };
  return {
    spec: { name, circumferenceM: 262_144 } as unknown as RingSpec,
    readLiveView: () => live,
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('apps/web/src/ring-atlas', () => {
  it('builds all 6 Featured Worlds with safe relative URLs and dynamic /w/ shared world toggle', () => {
    const worlds = buildFeaturedWorlds('Velvet Ridge!');
    expect(worlds.length).toBe(6);
    for (const w of worlds) {
      expect(isSafeRelativeAtlasUrl(w.url)).toBe(true);
    }
    expect(worlds.some((w) => w.url.includes('preset=island-three&'))).toBe(true);
    expect(
      worlds.some(
        (w) => w.url.includes('preset=island-three-banded&') && w.url.includes('bands=6'),
      ),
    ).toBe(true);
    expect(worlds.some((w) => w.url.includes('preset=rama&'))).toBe(true);
    expect(worlds.some((w) => w.url === '/r/velvet-ridge?flags=living-explore')).toBe(true);
    expect(
      worlds.some(
        (w) => w.url === '/w/velvet-ridge?flags=live-presence,explorer-avatars,shared-edits',
      ),
    ).toBe(true);

    expect(isSafeRelativeAtlasUrl('//evil.example/x')).toBe(false);
    expect(isSafeRelativeAtlasUrl('https://evil.example')).toBe(false);
    expect(detectAtlasPathKind('/w/velvet-ridge')).toBe('/w');
    expect(detectAtlasPathKind('/r/velvet-ridge')).toBe('/r');
    expect(sanitizeRingSlug('  Amber--Hollow  ')).toBe('amber--hollow');
  });

  it('persists personal bookmarks in arcward.atlas.v1, enforces 50-entry cap, and validates JSON import/export', () => {
    const storage = new MemoryStorage();
    const ctrl = attachRingAtlas(makeFakeApp('velvet-ridge'), {
      doc: null,
      win: null,
      storage,
      pathname: '/w/velvet-ridge',
      now: () => 5_000,
      mountHud: false,
    });

    const saved = ctrl.saveCurrentBookmark('Ridge Overlook');
    expect(saved).not.toBeNull();
    expect(saved?.ringKey).toBe('velvet-ridge');
    expect(saved?.pathKind).toBe('/w');
    expect(saved?.s).toBe(140.5); // 2 * 64 + 12.5
    expect(saved?.u).toBe(-45.25);
    expect(saved?.h).toBe(120.5);

    const shareUrl = saved ? buildBookmarkShareUrl(saved, 'https://arcward.app') : '';
    expect(shareUrl).toContain('https://arcward.app/w/velvet-ridge/');
    const shareParams = new URL(shareUrl).searchParams;
    expect(shareParams.has('s')).toBe(false);
    expect(shareParams.has('u')).toBe(false);
    expect(shareParams.has('h')).toBe(false);
    const parsedShare = parseAddress(shareUrl);
    expect('error' in parsedShare).toBe(false);
    if (!('error' in parsedShare)) {
      expect(parsedShare.ring).toBe('velvet-ridge');
      expect(parsedShare.shared).toBe(true);
      expect(parsedShare.sector).toBeTruthy();
      expect(parsedShare.alt).toBe(120.5);
      expect(parsedShare.flags).toEqual(['explorer-avatars', 'live-presence', 'shared-edits']);
    }

    // Stored cleanly under arcward.atlas.v1
    expect(storage.getItem(RING_ATLAS_STORAGE_KEY)).toBeTruthy();
    expect(readStoredBookmarks(storage).length).toBe(1);

    // Export -> Import validation & deduplication
    const exported = ctrl.exportJson();
    expect(importBookmarksJson('{bad json').ok).toBe(false);
    expect(importBookmarksJson('{"v":1,"bookmarks":[]}').ok).toBe(false);
    const reimportSame = ctrl.importJson(exported);
    expect(reimportSame.ok).toBe(true);
    if (reimportSame.ok) expect(reimportSame.added).toBe(0);

    // Import 60 synthetic entries -> strictly capped at RING_ATLAS_MAX_BOOKMARKS (50)
    const many = Array.from({ length: 60 }, (_, idx) => ({
      id: `imp-${idx}`,
      ringKey: 'amber-hollow',
      pathKind: '/r' as const,
      s: idx * 10,
      u: 0,
      h: 5,
      yaw: 0,
      pitch: 0,
      label: `Spot ${idx}`,
      createdAt: 100 + idx,
    }));
    const bulk = ctrl.importJson(exportBookmarksJson(many));
    expect(bulk.ok).toBe(true);
    expect(ctrl.getBookmarks().length).toBe(RING_ATLAS_MAX_BOOKMARKS);

    // Delete works and persists
    expect(saved && ctrl.deleteBookmark(saved.id)).toBe(true);
    expect(ctrl.getBookmarks().length).toBe(RING_ATLAS_MAX_BOOKMARKS - 1);

    // Malformed records rejected cleanly
    expect(
      sanitizeBookmark({ id: 'x', ringKey: 'ok', s: Number.NaN, u: 0, h: 0, yaw: 0, pitch: 0 }),
    ).toBeNull();
    writeStoredBookmarks([], storage);
    expect(readStoredBookmarks(storage)).toEqual([]);

    ctrl.stop();
  });

  it('guards collision-free Alt+Shift+Z against bare KeyZ, modifiers, IME, inputs, foreign modals & Clean View', () => {
    expect(RING_ATLAS_FLAG).toBe('ring-atlas');
    expect(flag.name).toBe('ring-atlas');

    // Bare KeyZ (transit) must NOT trigger ring-atlas
    expect(shouldToggleRingAtlas({ code: 'KeyZ' })).toBe(false);
    expect(shouldToggleRingAtlas({ code: 'KeyZ', altKey: true, shiftKey: true })).toBe(true);
    expect(
      shouldToggleRingAtlas({ code: 'KeyZ', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleRingAtlas({ code: 'KeyZ', altKey: true, shiftKey: true, isComposing: true }),
    ).toBe(false);
    expect(
      shouldToggleRingAtlas({ code: 'KeyZ', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleRingAtlas({
        code: 'KeyZ',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'TEXTAREA' }],
      }),
    ).toBe(false);
    expect(
      shouldToggleRingAtlas(
        { code: 'KeyZ', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ({} as Element) : null) },
      ),
    ).toBe(false);
    // Foreign open dialog blocks, while own dialog allows closing via Alt+Shift+Z
    const ownDialog = {} as Element;
    const otherDialog = {} as Element;
    expect(
      shouldToggleRingAtlas(
        { code: 'KeyZ', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel.includes('dialog') ? otherDialog : null) },
        ownDialog,
      ),
    ).toBe(false);
    expect(
      shouldToggleRingAtlas(
        { code: 'KeyZ', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel.includes('dialog') ? ownDialog : null) },
        ownDialog,
      ),
    ).toBe(true);

    // Regression (#2575): html.aw-clean, doc.activeElement editable controls, and throwing DOM accessors.
    expect(
      shouldToggleRingAtlas(
        { code: 'KeyZ', altKey: true, shiftKey: true },
        { documentElement: { classList: { contains: (cls: string) => cls === 'aw-clean' } } },
      ),
    ).toBe(false);
    expect(
      shouldToggleRingAtlas(
        { code: 'KeyZ', altKey: true, shiftKey: true },
        { activeElement: { tagName: 'INPUT' } },
      ),
    ).toBe(false);
    expect(
      shouldToggleRingAtlas(
        { code: 'KeyZ', altKey: true, shiftKey: true },
        {
          querySelector: () => {
            throw new Error('detached');
          },
        },
      ),
    ).toBe(false);
  });

  it('syncs dialogOpen, aria-expanded, focus, and listener cleanup on native dialog.close() (#2575)', () => {
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    interface NodeStub {
      tagName: string;
      className: string;
      textContent: string;
      open: boolean;
      focused: boolean;
      attrs: Map<string, string>;
      listeners: Map<string, Set<(ev: Event) => void>>;
      setAttribute(k: string, v: string): void;
      getAttribute(k: string): string | null;
      removeAttribute(k: string): void;
      appendChild<T>(c: T): T;
      replaceChildren(..._nodes: unknown[]): void;
      addEventListener(type: string, fn: (ev: Event) => void): void;
      removeEventListener(type: string, fn: (ev: Event) => void): void;
      dispatch(type: string): void;
      showModal(): void;
      close(): void;
      focus(): void;
      remove(): void;
    }
    const makeNode = (tag: string): NodeStub => {
      const node: NodeStub = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        open: false,
        focused: false,
        attrs: new Map(),
        listeners: new Map(),
        setAttribute(k, v) {
          this.attrs.set(k, v);
        },
        getAttribute(k) {
          return this.attrs.get(k) ?? null;
        },
        removeAttribute(k) {
          this.attrs.delete(k);
        },
        appendChild(c) {
          return c;
        },
        replaceChildren() {},
        addEventListener(type, fn) {
          let set = this.listeners.get(type);
          if (!set) {
            set = new Set();
            this.listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type, fn) {
          this.listeners.get(type)?.delete(fn);
        },
        dispatch(type) {
          for (const fn of this.listeners.get(type) ?? []) fn({ type } as Event);
        },
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
          this.dispatch('close');
        },
        focus() {
          this.focused = true;
        },
        remove() {},
      };
      return node;
    };

    const head = makeNode('head');
    const body = makeNode('body');
    const created: NodeStub[] = [];
    const doc = {
      head,
      body,
      createElement(tag: string) {
        const el = makeNode(tag);
        created.push(el);
        return el;
      },
      getElementById: () => null,
      querySelector: () => null,
    } as unknown as Document;
    const win = {
      addEventListener(t: string, fn: (ev: Event) => void) {
        let set = winListeners.get(t);
        if (!set) {
          set = new Set();
          winListeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener(t: string, fn: (ev: Event) => void) {
        winListeners.get(t)?.delete(fn);
      },
    } as unknown as Window;

    const app = {
      address: { ring: 'amber-hollow', flags: ['ring-atlas'] },
      readLiveView: () => ({ pos: { ts0: 0, s: 100, u: 0, h: 5 }, look: [0, 0] as const }),
    } as unknown as App;

    const ctrl = attachRingAtlas(app, { doc, win, storage: null });
    const triggerBtn = created.find((e) => e.className.includes('aw-atlas-trigger'));
    const dialogEl = created.find((e) => e.tagName === 'DIALOG');
    expect(triggerBtn).toBeDefined();
    expect(dialogEl).toBeDefined();
    if (!triggerBtn || !dialogEl) return;

    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    expect(triggerBtn.getAttribute('aria-expanded')).toBe('true');

    // Direct native dialog.close() without calling setOpen(false) syncs state cleanly.
    triggerBtn.focused = false;
    dialogEl.close();
    expect(ctrl.open).toBe(false);
    expect(triggerBtn.getAttribute('aria-expanded')).toBe('false');
    expect(triggerBtn.focused).toBe(true);

    // Next toggle opens cleanly (was not stuck at dialogOpen=true).
    expect(ctrl.toggleOpen()).toBe(true);
    expect(dialogEl.open).toBe(true);

    ctrl.stop();
    expect(dialogEl.listeners.get('close')?.size ?? 0).toBe(0);
  });

  it('computes O’Neill Option B strips (even & odd bands), generator/habitat badges, safe teleport & shareable coord URLs (v2 #3812)', () => {
    const openRing = {
      name: 'amber-hollow',
      ends: 'rim',
      circumferenceM: 262_144,
      widthM: 64_000,
      radiusM: 41_721,
      generator: 'alpine-fjord-v1',
    } as unknown as RingSpec;
    expect(resolveAtlasGeneratorId(openRing)).toBe('alpine-fjord-v1');
    expect(resolveAtlasHabitatBadge(openRing)).toBe('Open Ring');
    expect(resolveOptionBStripCount(openRing)).toBe(0);
    expect(describeAtlasStrips(openRing)).toEqual([]);

    const solidCyl = {
      ...openRing,
      ends: 'caps',
      bands: 1,
      circumferenceM: 20_480,
      widthM: 32_000,
      radiusM: 3_260,
    } as unknown as RingSpec;
    expect(resolveAtlasHabitatBadge(solidCyl)).toBe("O'Neill Solid");
    expect(describeAtlasStrips(solidCyl)).toEqual([]);

    // Both odd (`bands: 3`) and even (`bands: 6`) Option B band specs resolve to 6 alternating 3L+3W strips.
    for (const bands of [3, 6]) {
      const banded = {
        ...solidCyl,
        bands,
        generator: 'oneill-banded-v1',
      } as unknown as RingSpec;
      expect(resolveOptionBStripCount(banded)).toBe(6);
      expect(resolveAtlasHabitatBadge(banded)).toBe("O'Neill 3+3 Banded");
      const strips = describeAtlasStrips(banded);
      expect(strips.length).toBe(6);
      expect(strips.map((s) => `${s.label}:${s.kind}`)).toEqual([
        'L1:land',
        'W1:window',
        'L2:land',
        'W2:window',
        'L3:land',
        'W3:window',
      ]);

      // Midpoint of Land Strip 0 (`1/12` C) is land; midpoint of Window Strip 1 (`3/12` C) is window.
      const landMidS = (20_480 * 1) / 12;
      const winMidS = (20_480 * 3) / 12;
      expect(isAtlasCoordinateOnWindowStrip(banded, landMidS)).toBe(false);
      expect(isAtlasCoordinateOnWindowStrip(banded, winMidS)).toBe(true);

      // Walk mode click on a window strip snaps cleanly onto the nearest Land Strip edge.
      const walkRes = resolveSafeAtlasTeleport(banded, winMidS, 99_999, 'walk');
      expect(walkRes.adjusted).toBe('snapped-to-land');
      expect(walkRes.mode).toBe('walk');
      expect(isAtlasCoordinateOnWindowStrip(banded, walkRes.s)).toBe(false);
      expect(Math.abs(walkRes.u)).toBeLessThanOrEqual(32_000 * 0.42 + 0.01);

      // Fly mode click on a window strip keeps coordinate at safe interior flight altitude.
      const flyRes = resolveSafeAtlasTeleport(banded, winMidS, 0, 'fly');
      expect(flyRes.adjusted).toBe('window-fly');
      expect(flyRes.mode).toBe('fly');
      expect(flyRes.h).toBeGreaterThanOrEqual(40);
      expect(flyRes.h).toBeLessThanOrEqual(3_260 * 0.82);

      // Canonical @arcward/address coordinate URL includes sector, pose, gen & cylinder overrides/flag (no ?s=&u=&h=).
      const shareUrl = buildCurrentCoordShareUrl(
        {
          ringKey: 'island-three',
          pathKind: '/r',
          s: landMidS,
          u: 120,
          h: 25,
          yaw: 0.5,
          pitch: -0.1,
          spec: banded,
        },
        'https://arcward.app',
      );
      expect(shareUrl).toContain('https://arcward.app/r/island-three/');
      const coordParams = new URL(shareUrl).searchParams;
      expect(coordParams.has('s')).toBe(false);
      expect(coordParams.has('u')).toBe(false);
      expect(coordParams.has('h')).toBe(false);
      const parsedCoord = parseAddress(shareUrl);
      expect('error' in parsedCoord).toBe(false);
      if (!('error' in parsedCoord)) {
        expect(parsedCoord.ring).toBe('island-three');
        expect(parsedCoord.sector).toBeTruthy();
        expect(parsedCoord.alt).toBe(25);
        expect(parsedCoord.gen).toBe('oneill-banded-v1');
        expect(parsedCoord.overrides.radiusM).toBe(3260);
        expect(parsedCoord.overrides.widthM).toBe(32000);
        expect(parsedCoord.flags).toContain('oneill-cylinder');
      }
    }

    // Controller teleportToCoord forwards safe teleport message to app.sim.send().
    const sent: unknown[] = [];
    const bandedSpec = {
      name: 'island-three',
      ends: 'caps',
      bands: 6,
      circumferenceM: 20_480,
      widthM: 32_000,
      radiusM: 3_260,
      generator: 'oneill-banded-v1',
    } as unknown as RingSpec;
    const ctrl2 = attachRingAtlas(
      {
        spec: bandedSpec,
        sim: { send: (m: unknown) => sent.push(m) },
        readLiveView: () => ({ pos: { ts0: 0, s: 1700, u: 0, h: 12 }, look: [0.2, 0] as const }),
        readCurrentView: () => ({
          pos: { ts0: 0, s: 1700, u: 0, h: 12 },
          look: [0.2, 0] as const,
          timeS: 0,
          mode: 'walk' as const,
        }),
      } as unknown as App,
      { mountHud: false, storage: null, origin: 'https://arcward.app' },
    );
    const tp = ctrl2.teleportToCoord((20_480 * 3) / 12, 0);
    expect(tp.adjusted).toBe('snapped-to-land');
    expect(sent.length).toBe(1);
    expect((sent[0] as { type: string }).type).toBe('teleport');
    const liveCoordUrl = ctrl2.getCurrentCoordShareUrl();
    const parsedLive = parseAddress(liveCoordUrl);
    expect('error' in parsedLive).toBe(false);
    if (!('error' in parsedLive)) {
      expect(parsedLive.gen).toBe('oneill-banded-v1');
    }
    ctrl2.recenterOnExplorer();
    ctrl2.stop();
  });

  it('guards capture-phase Escape, Clean View focus, and dialog padding clicks (#2902)', () => {
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    let cleanView = false;
    let foreignModal: Record<string, unknown> | null = null;
    interface StubNode {
      tagName: string;
      className: string;
      textContent: string;
      open: boolean;
      focused: boolean;
      attrs: Map<string, string>;
      listeners: Map<string, Set<(ev: Event) => void>>;
      setAttribute(k: string, v: string): void;
      getAttribute(k: string): string | null;
      hasAttribute(k: string): boolean;
      removeAttribute(k: string): void;
      appendChild<T>(c: T): T;
      replaceChildren(): void;
      addEventListener(type: string, fn: (ev: Event) => void): void;
      removeEventListener(type: string, fn: (ev: Event) => void): void;
      dispatch(type: string, ev?: Record<string, unknown>): void;
      getBoundingClientRect(): {
        left: number;
        right: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
      };
      showModal(): void;
      close(): void;
      focus(): void;
      remove(): void;
    }
    const makeNode = (tag: string): StubNode => ({
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      open: false,
      focused: false,
      attrs: new Map(),
      listeners: new Map(),
      setAttribute(k, v) {
        this.attrs.set(k, v);
      },
      getAttribute(k) {
        return this.attrs.get(k) ?? null;
      },
      hasAttribute(k) {
        return this.attrs.has(k);
      },
      removeAttribute(k) {
        this.attrs.delete(k);
      },
      appendChild(c) {
        return c;
      },
      replaceChildren() {},
      addEventListener(type, fn) {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type, fn) {
        this.listeners.get(type)?.delete(fn);
      },
      dispatch(type, ev = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn({ type, ...ev } as unknown as Event);
      },
      getBoundingClientRect: () => ({
        left: 100,
        right: 700,
        top: 80,
        bottom: 520,
        width: 600,
        height: 440,
      }),
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
        this.dispatch('close');
      },
      focus() {
        this.focused = true;
      },
      remove() {},
    });
    const created: StubNode[] = [];
    const doc = {
      head: makeNode('head'),
      body: makeNode('body'),
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' && cleanView } },
      activeElement: null as unknown,
      createElement(tag: string) {
        const el = makeNode(tag);
        created.push(el);
        return el;
      },
      createElementNS: (_ns: string, tag: string) => makeNode(tag),
      querySelectorAll: (sel: string) => {
        if ((sel === 'dialog[open]' || sel.includes('aria-modal')) && foreignModal) {
          return [foreignModal];
        }
        return [];
      },
      querySelector: (sel: string) => {
        if (sel === '.aw-ui.aw-clean') return cleanView ? {} : null;
        if ((sel === 'dialog[open]' || sel.includes('aria-modal')) && foreignModal) {
          return foreignModal;
        }
        return null;
      },
    } as unknown as Document;
    const win = {
      addEventListener(t: string, fn: (ev: Event) => void) {
        let set = winListeners.get(t);
        if (!set) {
          set = new Set();
          winListeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener(t: string, fn: (ev: Event) => void) {
        winListeners.get(t)?.delete(fn);
      },
    } as unknown as Window;

    const ctrl = attachRingAtlas(makeFakeApp('amber-hollow'), { doc, win, storage: null });
    const triggerBtn = created.find((e) => e.className.includes('aw-atlas-trigger'));
    const dialogEl = created.find((e) => e.tagName === 'DIALOG');
    expect(triggerBtn).toBeDefined();
    expect(dialogEl).toBeDefined();
    if (!triggerBtn || !dialogEl) return;

    const dispatchEsc = (extra: Record<string, unknown> = {}) => {
      for (const fn of winListeners.get('keydown') ?? []) {
        fn({
          key: 'Escape',
          code: 'Escape',
          preventDefault() {},
          stopPropagation() {},
          ...extra,
        } as unknown as Event);
      }
    };

    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);

    // Editable target, IME 229, stacked modal, and Clean View do NOT close dialog on Escape.
    dispatchEsc({ target: { tagName: 'INPUT', type: 'text' } });
    expect(ctrl.open).toBe(true);
    dispatchEsc({ keyCode: 229 });
    expect(ctrl.open).toBe(true);
    foreignModal = {};
    dispatchEsc();
    expect(ctrl.open).toBe(true);
    foreignModal = null;

    cleanView = true;
    dispatchEsc();
    expect(ctrl.open).toBe(true);
    // Clean View active suppresses trigger focus even on native dialog.close()
    triggerBtn.focused = false;
    dialogEl.close();
    expect(ctrl.open).toBe(false);
    expect(triggerBtn.focused).toBe(false);
    cleanView = false;

    // Padding click inside <dialog> rect does NOT close; outer backdrop click DOES close.
    ctrl.setOpen(true);
    dialogEl.dispatch('click', { target: dialogEl, clientX: 200, clientY: 200 });
    expect(ctrl.open).toBe(true);
    dialogEl.dispatch('click', { target: dialogEl, clientX: 10, clientY: 10 });
    expect(ctrl.open).toBe(false);
    expect(triggerBtn.focused).toBe(true);

    ctrl.stop();
  });
});
