import type { RingSpec } from '@arcward/core';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import flag, { RING_ATLAS_FLAG } from '../flags/ring-atlas.ts';
import { ATLAS_CSS, attachRingAtlas } from './boot.ts';
import {
  ATLAS_LANDMARK_FILTERS,
  buildAtlasLandmarks,
  buildAtlasPinShareUrl,
  buildBookmarkShareUrl,
  buildCurrentCoordShareUrl,
  buildFeaturedWorlds,
  describeAtlasStrips,
  detectAtlasPathKind,
  exportBookmarksJson,
  filterAtlasLandmarks,
  hasCuratedAtlasGenerator,
  importBookmarksJson,
  isAtlasCleanView,
  isAtlasCoordinateOnWindowStrip,
  isSafeRelativeAtlasUrl,
  MAX_ATLAS_OPTION_B_STRIPS,
  MAX_RING_ATLAS_STORAGE_BYTES,
  RING_ATLAS_MAX_BOOKMARKS,
  RING_ATLAS_STORAGE_KEY,
  readStoredBookmarks,
  resolveAtlasGeneratorId,
  resolveAtlasHabitatBadge,
  resolveOptionBStripCount,
  resolveRingAtlasOrigin,
  resolveSafeAtlasTeleport,
  sanitizeBookmark,
  sanitizeRingSlug,
  shouldCloseRingAtlasOnEscape,
  shouldToggleRingAtlas,
  wrapAtlasAbsS,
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
    expect(worlds.some((w) => w.url.includes('preset=closed-cylinder&'))).toBe(true);
    expect(
      worlds.some((w) => w.url.includes('preset=banded-cylinder&') && w.url.includes('bands=6')),
    ).toBe(true);
    expect(worlds.some((w) => w.url.includes('preset=deep-cylinder&'))).toBe(true);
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
    expect(shareUrl).toContain('https://arcward.app/w/velvet-ridge?');
    expect(shareUrl).toContain('s=140.5');
    expect(shareUrl).toContain('flags=live-presence%2Cexplorer-avatars%2Cshared-edits');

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

      // Shareable coord URL includes gen, ends=caps, bands=6, and pose.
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
      expect(shareUrl).toContain('https://arcward.app/r/island-three?');
      expect(shareUrl).toContain('gen=oneill-banded-v1');
      expect(shareUrl).toContain('ends=caps');
      expect(shareUrl).toContain('bands=6');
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
    expect(ctrl2.getCurrentCoordShareUrl()).toContain('gen=oneill-banded-v1');
    ctrl2.recenterOnExplorer();
    ctrl2.stop();
  });

  it('v3: builds generator-aware landmarks, filters by category & query, annotates Option B 3+3 sectors (even 6 & odd 3) & copies 1-click Pin Links', async () => {
    expect(ATLAS_LANDMARK_FILTERS.map((f) => f.id)).toEqual([
      'all',
      'peaks',
      'coasts',
      'structures',
      'strips',
    ]);

    const bandedEven = {
      name: 'island-three',
      ends: 'caps',
      bands: 6,
      circumferenceM: 20_480,
      widthM: 32_000,
      radiusM: 3_200,
      generator: 'oneill-banded-v1',
    } as unknown as RingSpec;
    const bandedOdd = { ...bandedEven, bands: 3 } as unknown as RingSpec;

    const stripsEven = describeAtlasStrips(bandedEven);
    const stripsOdd = describeAtlasStrips(bandedOdd);
    expect(stripsEven.map((s) => s.sectorLabel)).toEqual([
      'Land 1/3',
      'Window 1/3',
      'Land 2/3',
      'Window 2/3',
      'Land 3/3',
      'Window 3/3',
    ]);
    expect(stripsOdd.map((s) => s.sectorLabel)).toEqual(stripsEven.map((s) => s.sectorLabel));

    const lmsEven = buildAtlasLandmarks(bandedEven);
    const lmsOdd = buildAtlasLandmarks(bandedOdd);
    expect(lmsEven.length).toBe(10);
    expect(lmsOdd.length).toBe(10);
    expect(filterAtlasLandmarks(lmsEven, 'peaks').length).toBe(2);
    expect(filterAtlasLandmarks(lmsEven, 'coasts').length).toBe(2);
    expect(filterAtlasLandmarks(lmsEven, 'structures').length).toBe(2);
    expect(filterAtlasLandmarks(lmsEven, 'strips').length).toBe(4);
    expect(filterAtlasLandmarks(lmsEven, 'strips', 'land strip 2').map((l) => l.id)).toEqual([
      'strip-land-2',
    ]);

    // All non-window landmarks on Option B cylinders sit cleanly on solid Land Strips.
    for (const lm of lmsEven) {
      if (lm.id !== 'strip-window-1') {
        expect(isAtlasCoordinateOnWindowStrip(bandedEven, lm.s)).toBe(false);
      } else {
        expect(isAtlasCoordinateOnWindowStrip(bandedEven, lm.s)).toBe(true);
      }
    }

    // Generator-aware landmark naming on cloud-forest-v1 & salt-flats-v1
    const tepuiLms = buildAtlasLandmarks({
      name: 'tepui-ring',
      ends: 'rim',
      circumferenceM: 262_144,
      widthM: 64_000,
      radiusM: 3e9,
      generator: 'cloud-forest-v1',
    } as unknown as RingSpec);
    expect(tepuiLms.some((l) => l.title === 'Tepui Emerald Tableland')).toBe(true);
    expect(filterAtlasLandmarks(tepuiLms, 'strips').length).toBe(2);

    // 1-click Pin Link builder + controller copyPinLink seam
    const copied: string[] = [];
    const ctrl = attachRingAtlas(
      {
        spec: bandedEven,
        sim: { send() {} },
        readLiveView: () => ({ pos: { ts0: 0, s: 1700, u: 0, h: 80 }, look: [0, 0] as const }),
        readCurrentView: () => ({
          pos: { ts0: 0, s: 1700, u: 0, h: 80 },
          look: [0, 0] as const,
          timeS: 0,
          mode: 'walk' as const,
        }),
      } as unknown as App,
      {
        mountHud: false,
        storage: null,
        origin: 'https://arcward.app',
        copyText: (text) => {
          copied.push(text);
        },
      },
    );
    ctrl.setLandmarkFilter('strips');
    ctrl.setLandmarkQuery('L2');
    expect(ctrl.getLandmarks().map((l) => l.id)).toEqual(['strip-land-2']);
    const lm = ctrl.getLandmarks()[0];
    const url = await ctrl.copyPinLink(lm);
    expect(url).toBe(
      lm && buildAtlasPinShareUrl(lm, 'island-three', '/r', bandedEven, 'https://arcward.app'),
    );
    expect(copied.at(-1)).toContain('https://arcward.app/r/island-three?');
    expect(copied.at(-1)).toContain('ends=caps');
    expect(copied.at(-1)).toContain('bands=6');
    ctrl.stop();
  });

  it('enforces #3103 WCAG AA hover contrast, forced-colors specificity/controls, and Escape/Clean-View guards', () => {
    // 1. Primary button & pressed chip hover backgrounds maintain >= 4.5:1 against #f8fafc (no #0284c7).
    expect(ATLAS_CSS).not.toContain('#0284c7');
    expect(ATLAS_CSS).toContain('.aw-atlas-btn-primary:hover {\n  background: #0369a1;');
    expect(ATLAS_CSS).toContain(
      '.aw-atlas-chip[aria-pressed="true"]:hover {\n  background: #0369a1;',
    );

    // 2. @media (forced-colors: active) covers hover specificity, ButtonFace/ButtonText, Field/FieldText/GrayText & Highlight focus.
    const fcIdx = ATLAS_CSS.indexOf('@media (forced-colors: active)');
    expect(fcIdx).toBeGreaterThan(-1);
    const fcBlock = ATLAS_CSS.slice(fcIdx);
    for (const token of [
      '.aw-atlas-trigger:hover',
      '.aw-atlas-btn:hover',
      '.aw-atlas-chip:hover',
      '.aw-atlas-btn-primary:hover',
      '.aw-atlas-chip[aria-pressed="true"]:hover',
      'background: ButtonFace;',
      'color: ButtonText;',
      'background: Highlight;',
      'color: HighlightText;',
      '.aw-atlas-search-input,',
      '.aw-atlas-input,',
      '.aw-atlas-textarea',
      '.aw-atlas-sector-summary',
      'background: Field;',
      'color: FieldText;',
      'color: GrayText;',
      'outline: 2px solid Highlight;',
    ]) {
      expect(fcBlock).toContain(token);
    }
    expect(ATLAS_CSS).not.toContain('!important');

    // 3. Escape & Clean View guards
    const ownDialog = { tagName: 'DIALOG' } as unknown as Element;
    const higherDialog = { tagName: 'DIALOG' } as unknown as Element;
    const baseDoc = {
      querySelectorAll: () => [ownDialog],
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
    };

    expect(shouldCloseRingAtlasOnEscape({ code: 'Escape' }, baseDoc, ownDialog)).toBe(true);
    expect(
      shouldCloseRingAtlasOnEscape({ code: 'Escape', isComposing: true }, baseDoc, ownDialog),
    ).toBe(false);
    expect(shouldCloseRingAtlasOnEscape({ code: 'Escape', keyCode: 229 }, baseDoc, ownDialog)).toBe(
      false,
    );
    expect(shouldCloseRingAtlasOnEscape({ code: 'Escape', repeat: true }, baseDoc, ownDialog)).toBe(
      false,
    );
    expect(
      shouldCloseRingAtlasOnEscape({ code: 'Escape', ctrlKey: true }, baseDoc, ownDialog),
    ).toBe(false);
    expect(shouldCloseRingAtlasOnEscape({ code: 'Escape', altKey: true }, baseDoc, ownDialog)).toBe(
      false,
    );
    expect(
      shouldCloseRingAtlasOnEscape({ code: 'Escape', metaKey: true }, baseDoc, ownDialog),
    ).toBe(false);
    expect(
      shouldCloseRingAtlasOnEscape({ code: 'Escape', shiftKey: true }, baseDoc, ownDialog),
    ).toBe(false);

    // Higher stacked modal blocks Atlas Escape
    const stackedDoc = {
      ...baseDoc,
      querySelectorAll: () => [ownDialog, higherDialog],
    };
    expect(shouldCloseRingAtlasOnEscape({ code: 'Escape' }, stackedDoc, ownDialog)).toBe(false);

    // Clean View blocks both Escape and focus restoration helper
    const cleanHtmlDoc = {
      ...baseDoc,
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
    };
    expect(isAtlasCleanView(cleanHtmlDoc)).toBe(true);
    expect(shouldCloseRingAtlasOnEscape({ code: 'Escape' }, cleanHtmlDoc, ownDialog)).toBe(false);

    const cleanUiDoc = {
      ...baseDoc,
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ownDialog : null),
    };
    expect(isAtlasCleanView(cleanUiDoc)).toBe(true);
    expect(shouldCloseRingAtlasOnEscape({ code: 'Escape' }, cleanUiDoc, ownDialog)).toBe(false);
  });

  it('v4: fixes defaulted Option B 3L+3W teleport safety, covers 26/26 live generators (Object.hasOwn-safe + 27+ fallback), and adds 3-tier yield & mobile clamp CSS', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    for (const id of liveIds) {
      expect(hasCuratedAtlasGenerator(id), `missing curated atlas landmarks for ${id}`).toBe(true);
      const lms = buildAtlasLandmarks({
        name: 'test-ring',
        ends: 'rim',
        circumferenceM: 120_000,
        widthM: 32_000,
        radiusM: 19_000,
        generator: id,
      } as unknown as RingSpec);
      expect(lms.length).toBeGreaterThanOrEqual(8);
    }

    // Prototype safety & deterministic 27+ custom generator fallback.
    expect(hasCuratedAtlasGenerator('toString')).toBe(false);
    expect(hasCuratedAtlasGenerator('constructor')).toBe(false);
    expect(hasCuratedAtlasGenerator('__proto__')).toBe(false);
    expect(hasCuratedAtlasGenerator('future-biome-27-v1')).toBe(false);
    const customLms = buildAtlasLandmarks({
      name: 'future-ring',
      ends: 'rim',
      circumferenceM: 120_000,
      widthM: 32_000,
      radiusM: 19_000,
      generator: 'future-biome-27-v1',
    } as unknown as RingSpec);
    expect(customLms.some((l) => l.title === 'High Arch Summit')).toBe(true);

    // Defaulted Option B (`ends: 'caps'` + `oneill-banded-v1` with omitted or NaN `bands`) -> 6 strips (3L+3W),
    // explicit Option A (`bands: 1`) -> 0, and walk teleport onto glass window snaps cleanly to solid Land Strip!
    const defaultedOptB = {
      name: 'island-three-default',
      ends: 'caps',
      generator: 'oneill-banded-v1',
      circumferenceM: 24_000,
      widthM: 32_000,
      radiusM: 3_800,
    } as unknown as RingSpec;
    const nanOptB = { ...defaultedOptB, bands: Number.NaN } as unknown as RingSpec;
    const explicitOptA = { ...defaultedOptB, bands: 1 } as unknown as RingSpec;
    expect(resolveOptionBStripCount(defaultedOptB)).toBe(6);
    expect(resolveOptionBStripCount(nanOptB)).toBe(6);
    expect(resolveOptionBStripCount(explicitOptA)).toBe(0);
    expect(resolveAtlasHabitatBadge(defaultedOptB)).toBe("O'Neill 3+3 Banded");
    expect(resolveAtlasHabitatBadge(explicitOptA)).toBe("O'Neill Solid");

    // s = 6000 is inside Window Strip W1 (4000..8000 of 24000) -> walk teleport snaps onto Land Strip.
    const safeTp = resolveSafeAtlasTeleport(defaultedOptB, 6_000, 0, 'walk');
    expect(safeTp.adjusted).toBe('snapped-to-land');
    expect(isAtlasCoordinateOnWindowStrip(defaultedOptB, safeTp.s)).toBe(false);

    // CSS includes 3-tier top-center yield, dialog Clean View, box-sizing & mobile clamp, zero !important.
    expect(ATLAS_CSS).toContain('top: 152px;');
    expect(ATLAS_CSS).toContain('top: 196px;');
    expect(ATLAS_CSS).toContain('body.aw-clean dialog.aw-atlas-dialog');
    expect(ATLAS_CSS).toContain('box-sizing: border-box;');
    expect(ATLAS_CSS).toContain('@media (max-width: 600px)');
    expect(ATLAS_CSS).toContain('100dvh');
    expect(ATLAS_CSS).toContain('min-height: 44px;');
    expect(ATLAS_CSS).toContain('overflow-wrap: anywhere;');
    expect(ATLAS_CSS).not.toContain('!important');
  });

  it('v5: bounds Option B strips, validates http(s) origins, enforces pre-parse storage/import caps & Object.hasOwn bookmarks, wraps extreme ts0/s, guards spinbutton/modals/storageArea & stale dialog close', () => {
    // 1. Bounded Option B strip count prevents DOM DoS on huge bands values.
    const hugeBandsSpec = {
      name: 'huge-bands',
      ends: 'caps',
      bands: 100_000,
      circumferenceM: 24_000,
      widthM: 32_000,
      radiusM: 3_800,
    } as unknown as RingSpec;
    expect(resolveOptionBStripCount(hugeBandsSpec)).toBe(MAX_ATLAS_OPTION_B_STRIPS);
    expect(describeAtlasStrips(hugeBandsSpec)).toHaveLength(MAX_ATLAS_OPTION_B_STRIPS);

    // 2. Strict http(s) origin validation across coord & bookmark share URLs.
    expect(resolveRingAtlasOrigin('https://arcward.app/')).toBe('https://arcward.app');
    expect(resolveRingAtlasOrigin('javascript:alert(1)')).toBe('');
    expect(resolveRingAtlasOrigin('file:///etc/passwd')).toBe('');
    expect(resolveRingAtlasOrigin('data:text/html,hi')).toBe('');
    expect(
      buildCurrentCoordShareUrl(
        { ringKey: 'amber-hollow', pathKind: '/r', s: 10, u: 0, h: 12, yaw: 0, pitch: 0 },
        'javascript:alert(1)',
      ).startsWith('/r/amber-hollow?'),
    ).toBe(true);
    const sampleBm = sanitizeBookmark({
      id: 'bm-1',
      ringKey: 'amber-hollow',
      pathKind: '/r',
      s: 10,
      u: 0,
      h: 12,
      yaw: 0,
      pitch: 0,
      label: 'C1\u0085\u009bSafe',
      createdAt: 1,
    });
    expect(sampleBm?.label).toBe('C1Safe');
    expect(
      sampleBm &&
        buildBookmarkShareUrl(sampleBm, 'javascript:alert(1)').startsWith('/r/amber-hollow?'),
    ).toBe(true);

    // 3. Object.hasOwn prototype isolation + pre-JSON.parse byte caps on storage & import.
    const protoBm = Object.create({
      id: 'forged',
      ringKey: 'amber-hollow',
      pathKind: '/r',
      s: 0,
      u: 0,
      h: 0,
      yaw: 0,
      pitch: 0,
    });
    expect(sanitizeBookmark(protoBm)).toBeNull();

    const hugeStorage = new MemoryStorage();
    hugeStorage.setItem(RING_ATLAS_STORAGE_KEY, 'x'.repeat(MAX_RING_ATLAS_STORAGE_BYTES + 16));
    expect(readStoredBookmarks(hugeStorage)).toEqual([]);

    const oversizedImport = importBookmarksJson(`[${' '.repeat(MAX_RING_ATLAS_STORAGE_BYTES)}]`);
    expect(oversizedImport.ok).toBe(false);

    // 4. Overflow-safe ts0 = 1e305 / s = 1e308 wrapping.
    const wrappedHuge = wrapAtlasAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 12 }, 262_144);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(262_144);

    // 5. Spinbutton editable guard & foreign modal after ownDialog in DOM order.
    const spinNode = {
      tagName: 'DIV',
      getAttribute: (name: string) => (name === 'role' ? 'spinbutton' : null),
    };
    expect(
      shouldToggleRingAtlas({
        code: 'KeyZ',
        altKey: true,
        shiftKey: true,
        target: spinNode,
      }),
    ).toBe(false);

    const ownDialog = { tagName: 'DIALOG' } as unknown as Element;
    const foreignDialog = { tagName: 'DIALOG' } as unknown as Element;
    expect(
      shouldToggleRingAtlas(
        { code: 'KeyZ', altKey: true, shiftKey: true },
        {
          querySelectorAll: () => [ownDialog, foreignDialog],
          querySelector: () => ownDialog,
        },
        ownDialog,
      ),
    ).toBe(false);

    // 6. Controller: huge ts0/s saveCurrentBookmark, stale async 'close' event guard & storageArea filter.
    const storageA = new MemoryStorage();
    const storageB = new MemoryStorage();
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const createdDialogs: Array<{ open: boolean; dispatch: (t: string) => void }> = [];
    const makeNode = (tag: string) => {
      const listeners = new Map<string, Set<(ev: unknown) => void>>();
      const node = {
        tag,
        className: '',
        hidden: false,
        open: false,
        value: '',
        type: '',
        placeholder: '',
        textContent: '',
        isConnected: true,
        style: {} as Record<string, string>,
        setAttribute() {},
        removeAttribute() {},
        addEventListener(t: string, fn: (ev: unknown) => void) {
          let s = listeners.get(t);
          if (!s) {
            s = new Set();
            listeners.set(t, s);
          }
          s.add(fn);
        },
        removeEventListener(t: string, fn: (ev: unknown) => void) {
          listeners.get(t)?.delete(fn);
        },
        dispatch(t: string) {
          for (const fn of listeners.get(t) ?? []) fn({ type: t, target: node });
        },
        appendChild: (c: unknown) => c,
        replaceChildren() {},
        remove() {},
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
        },
        focus() {},
      };
      if (tag === 'dialog') createdDialogs.push(node);
      return node;
    };
    const docStub = {
      head: makeNode('head'),
      body: makeNode('body'),
      documentElement: { classList: { contains: () => false } },
      createElement: (tag: string) => makeNode(tag),
      createElementNS: (_ns: string, tag: string) => makeNode(tag),
      dispatchEvent: () => true,
    };
    const winStub = {
      location: { origin: 'javascript:alert(1)', pathname: '/r/velvet-ridge' },
      addEventListener(t: string, fn: (ev: unknown) => void) {
        let s = winListeners.get(t);
        if (!s) {
          s = new Set();
          winListeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener(t: string, fn: (ev: unknown) => void) {
        winListeners.get(t)?.delete(fn);
      },
    };
    const hugeApp = {
      spec: { name: 'velvet-ridge', circumferenceM: 262_144 } as unknown as RingSpec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 1e305, s: 1e308, u: 10, h: 20 },
        look: [0.1, 0.2],
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachRingAtlas(hugeApp, {
      doc: docStub as unknown as Document,
      win: winStub as unknown as Window,
      storage: storageA,
    });
    const saved = ctrl.saveCurrentBookmark('Huge Orbit');
    expect(saved).not.toBeNull();
    expect(Number.isFinite(saved?.s)).toBe(true);
    expect(ctrl.getCurrentCoordShareUrl().startsWith('/r/velvet-ridge?')).toBe(true);

    // Stale async 'close' event arriving while dialogEl.open === true must NOT shut the Atlas.
    const dlg = createdDialogs[0];
    ctrl.setOpen(true);
    ctrl.setOpen(false);
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    expect(dlg?.open).toBe(true);
    dlg?.dispatch('close');
    expect(ctrl.open).toBe(true);

    // Foreign storageArea event must be ignored.
    storageA.setItem(RING_ATLAS_STORAGE_KEY, JSON.stringify({ v: 1, bookmarks: [] }));
    for (const fn of winListeners.get('storage') ?? []) {
      fn({ key: RING_ATLAS_STORAGE_KEY, storageArea: storageB });
    }
    expect(ctrl.getBookmarks()).toHaveLength(1);

    ctrl.stop();
  });

  it('coordinates mobile trigger stacking and enforces 44px coarse/mobile interactive targets (#6082)', () => {
    expect(ATLAS_CSS).toContain('top: 108px; --aw-atlas-base: 108px;');
    expect(ATLAS_CSS).toContain('top: 152px; --aw-atlas-base: 152px;');
    expect(ATLAS_CSS).toContain('top: 196px; --aw-atlas-base: 196px;');
    expect(ATLAS_CSS).toContain('.aw-opt-trigger:not([hidden]):where(:not(#arcward-ui *))');
    expect(ATLAS_CSS).toContain('.aw-cg-trigger:not([hidden])');
    expect(ATLAS_CSS).toContain('@media (max-width: 600px), (pointer: coarse)');
    expect(ATLAS_CSS).toContain('.aw-atlas-input, .aw-atlas-search-input { min-height: 44px; }');
  });
});
