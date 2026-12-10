// Unit & lifecycle tests for `?flags=fast-travel` Scenic Waypoint Warp & Express Transit (#331, #2219).
import { parseAddress } from '@arcward/address';
import { absS, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flag, { FAST_TRAVEL_FLAG } from '../flags/fast-travel.ts';
import { placeFromAddress } from '../world.ts';
import { attachFastTravel, FAST_TRAVEL_CSS } from './boot.ts';
import {
  addFastTravelBookmark,
  applyArrivalProfile,
  buildBookmarkShareUrl,
  buildGeneratorCuratedDestinations,
  buildOneillAxisVistaShortcut,
  buildOneillLandStripShortcuts,
  buildOnlineRelayDestination,
  buildShelterBeaconDestination,
  computeSwoopPose,
  FAST_TRAVEL_ARRIVAL_PROFILES,
  FAST_TRAVEL_BEACON_EVENT,
  FAST_TRAVEL_CATEGORIES,
  FAST_TRAVEL_GENERATOR_CATALOG,
  FAST_TRAVEL_MAX_BREADCRUMB,
  FAST_TRAVEL_MAX_HISTORY,
  FAST_TRAVEL_RELAY_EVENT,
  FAST_TRAVEL_STORAGE_KEY,
  filterCuratedCatalogDestinations,
  filterFastTravelDestinations,
  GENERATOR_CURATED_SPOTS,
  getFastTravelGeneratorMeta,
  guardOneillWarpTarget,
  hasCuratedFastTravelGenerator,
  isWindowStripAt,
  loadFastTravelBookmarks,
  MAX_FAST_TRAVEL_STORAGE_BYTES,
  MAX_FAST_TRAVEL_STORED_RINGS,
  parseFastTravelImport,
  pushWarpHistory,
  removeFastTravelBookmark,
  resolveOneillBandPairs,
  resolveOptionBStripCount,
  saveFastTravelBookmarks,
  scanScenicDestinations,
  shouldToggleFastTravelKey,
  snapToSafeLandStripS,
  wrapFastTravelAbsS,
} from './model.ts';

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    gen: 'test',
    name: 'amber-hollow',
    seed: 42n,
    ringClass: 'bishop',
    radiusM: 1_000_000,
    widthM: 64_000,
    circumferenceM: 262_144,
    gravityG: 1,
    spinMps: 3_131,
    rotationS: 2_007,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 2_007, phase: 0 } },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 50_000,
    ...overrides,
  };
}

function makeMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem(k: string) {
      return data.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      data.set(k, v);
    },
  };
}

describe('fast-travel model: scenic scanner, O’Neill window safety, swoop-warp & bookmarks (#331, #2219)', () => {
  it('enforces collision-free Alt+Shift+2 hotkey guard (rejects bare Digit2, Shift+2 & repeat)', () => {
    expect(
      shouldToggleFastTravelKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
      }),
    ).toBe(true);
    expect(
      shouldToggleFastTravelKey({
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
      }),
    ).toBe(false);
    expect(
      shouldToggleFastTravelKey({
        altKey: false,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
      }),
    ).toBe(false);
    expect(
      shouldToggleFastTravelKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
        repeat: true,
      }),
    ).toBe(false);
  });

  it('discovers Coastline, High Alpine Peak, Deep Valley & Spinward +25 km Hop on open rings', () => {
    const spec = makeSpec();
    // Deterministic synthetic relief with shoreline near s = +1500, peak at u = +4000, valley at u = -3000
    const sampler = (ts0: number, s: number, u: number): number => {
      const sAbs = ts0 * 64 + s;
      if (sAbs > 1600 && sAbs < 3200 && Math.abs(u) < 2500) return -18;
      if (sAbs >= 1200 && sAbs <= 1600 && Math.abs(u) < 2500) return 8;
      return 120 + 0.09 * u + 40 * Math.sin(sAbs / 1200);
    };

    const list = scanScenicDestinations(spec, { ts0: 0, s: 0, u: 0, h: 120 }, sampler);
    const kinds = list.map((d) => d.kind);
    expect(kinds).toContain('coastline');
    expect(kinds).toContain('peak');
    expect(kinds).toContain('valley');
    expect(kinds).toContain('spinward-hop');
    expect(kinds).not.toContain('axial-core');
    expect(kinds).not.toContain('opposite-strip');

    const peak = list.find((d) => d.kind === 'peak');
    const valley = list.find((d) => d.kind === 'valley');
    expect(peak && valley && peak.groundH > valley.groundH).toBe(true);
  });

  it('adds Zero-G Axial Core & Opposite Land Strip on O’Neill Banded cylinders and NEVER lands on window glass', () => {
    const banded = makeSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
    });
    const sampler = (_ts0: number, _s: number, u: number): number => 45 + Math.abs(u) * 0.01;
    // Start centered in Land Strip 0 (sNorm = 1/12)
    const originS = banded.circumferenceM / 12;
    const origin = {
      ts0: Math.floor(originS / 64),
      s: originS % 64,
      u: 0,
      h: 47,
    };

    const list = scanScenicDestinations(banded, origin, sampler);
    const axial = list.find((d) => d.kind === 'axial-core');
    const opp = list.find((d) => d.kind === 'opposite-strip');
    expect(axial).toBeDefined();
    expect(axial?.mode).toBe('fly');
    expect(axial?.pos.h).toBeCloseTo(3_200 * 0.88, -1);
    expect(opp).toBeDefined();

    // Every single destination (including spinward-hop and opposite-strip) must avoid Option B window strips!
    for (const dest of list) {
      const sAbs = absS(dest.pos);
      expect(isWindowStripAt(banded, sAbs)).toBe(false);
    }

    // Snapping from deep inside Window Strip 0 (sNorm = 0.25 -> phase 0.75) moves strictly onto land
    const winS = banded.circumferenceM * 0.25;
    expect(isWindowStripAt(banded, winS)).toBe(true);
    const snapped = snapToSafeLandStripS(banded, winS);
    expect(isWindowStripAt(banded, snapped)).toBe(false);
  });

  it('computes wrap-safe swoop arc clearing terrain & cylinder axis, and instant-snaps under reducedMotion', () => {
    const spec = makeSpec({
      ends: 'caps',
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
    });
    const from = {
      pos: { ts0: 319, s: 54, u: 0, h: 40 }, // 10 m before s = C wrap
      look: [0, 0] as const,
      mode: 'walk' as const,
    };
    const to = {
      pos: { ts0: 1, s: 10, u: 200, h: 60 }, // 74 m past s = 0 wrap -> total ds = +84 m!
      look: [0.5, -0.1] as const,
      mode: 'walk' as const,
    };

    // Mid-swoop arcs cleanly above high terrain obstacle (ground = 400 m) without piercing axis
    const mid = computeSwoopPose(from, to, 0.5, spec, 400, false);
    expect(mid.mode).toBe('fly');
    expect(mid.pos.h).toBeGreaterThanOrEqual(414);
    expect(mid.pos.h).toBeLessThanOrEqual(3_200 * 0.92);

    // Reduced-motion snaps immediately to destination mode & pose even at t = 0.2
    const snap = computeSwoopPose(from, to, 0.2, spec, 400, true);
    expect(snap.mode).toBe('walk');
    expect(snap.pos.h).toBe(60);
    expect(snap.pos.u).toBe(200);
  });

  it('persists, deletes & validates per-ring bookmarks and builds safe shareable links', () => {
    const storage = makeMemoryStorage();
    const ringKey = 'amber-hollow:42:rim:ring-v1';
    const initial = addFastTravelBookmark(
      [],
      ringKey,
      '  Fjord\nOverlook  ',
      { pos: { ts0: 10, s: 12, u: -400, h: 180 }, look: [1.1, -0.1], mode: 'walk' },
      262_144,
      1_000,
    );
    expect(initial).toHaveLength(1);
    expect(initial[0]?.name).toBe('Fjord Overlook');
    expect(saveFastTravelBookmarks(storage, ringKey, initial)).toBe(true);

    const loaded = loadFastTravelBookmarks(storage, ringKey);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.name).toBe('Fjord Overlook');

    const spec = makeSpec();
    const bm = loaded[0] as (typeof loaded)[number];
    const url = buildBookmarkShareUrl('/w/amber-hollow', 'amber-hollow', bm, spec, {
      overrides: { ringClass: 'bishop' },
      flags: [FAST_TRAVEL_FLAG],
    });
    expect(url.startsWith('/w/amber-hollow/')).toBe(true);
    expect(url).not.toContain('?s=');
    expect(url).not.toContain('&u=');

    const parsed = parseAddress(url);
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) {
      expect(parsed.ring).toBe('amber-hollow');
      expect(parsed.shared).toBe(true);
      expect(parsed.sector).toBeDefined();
      expect(parsed.flags).toContain(FAST_TRAVEL_FLAG);
      const placed = placeFromAddress(spec, parsed);
      expect(placed).not.toBeNull();
      if (placed) {
        expect(Math.abs(absS(placed.pos) - absS(bm.pos))).toBeLessThan(2);
        expect(Math.abs(placed.pos.u - bm.pos.u)).toBeLessThan(2);
      }
    }

    // Fly bookmark preserves altitude & /r/ prefix through parseAddress.
    const flyUrl = buildBookmarkShareUrl(
      '/r/amber-hollow',
      'amber-hollow',
      { pos: { ts0: 10, s: 12, u: -400, h: 180 }, look: [0.5, -0.1], mode: 'fly' },
      spec,
    );
    expect(flyUrl.startsWith('/r/amber-hollow/')).toBe(true);
    const parsedFly = parseAddress(flyUrl);
    expect('error' in parsedFly).toBe(false);
    if (!('error' in parsedFly)) {
      expect(parsedFly.shared).toBeUndefined();
      expect(parsedFly.alt).toBe(180);
    }

    const afterDelete = removeFastTravelBookmark(loaded, loaded[0]?.id ?? '');
    expect(afterDelete).toHaveLength(0);

    // Corrupt storage degrades gracefully to empty list
    storage.setItem(FAST_TRAVEL_STORAGE_KEY, '{broken');
    expect(loadFastTravelBookmarks(storage, ringKey)).toEqual([]);
  });

  it('registers cold-boot-diet-safe lazy flag and executes swoop-warp & clean stop()', async () => {
    expect(flag.name).toBe(FAST_TRAVEL_FLAG);
    expect(flag.configure).toBeUndefined();

    const spec = makeSpec();
    const simSent: unknown[] = [];
    const ringListeners = new Set<() => void>();
    const storage = makeMemoryStorage();
    let clockMs = 100;
    const rafQueue: FrameRequestCallback[] = [];
    const mockWin = {
      location: { pathname: '/r/amber-hollow' },
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Window;

    const app = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: (msg: unknown) => simSent.push(msg),
        on: () => () => {},
      },
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 50 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: (fn: () => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachFastTravel(app, {
      doc: undefined,
      win: mockWin,
      storage,
      nowMs: () => clockMs,
      reducedMotion: false,
      swoopDurationMs: 1_000,
      sampleHeightM: () => 25,
    });

    const found = await ctrl.refreshDestinations();
    expect(found.length).toBeGreaterThanOrEqual(2);

    const saved = ctrl.saveCurrentBookmark('Camp Alpha');
    expect(saved?.name).toBe('Camp Alpha');
    expect(ctrl.bookmarks).toHaveLength(1);

    // Start swoop-warp and step through midpoint + completion
    ctrl.warpTo({ pos: { ts0: 40, s: 0, u: 500, h: 80 }, look: [0.4, 0], mode: 'walk' }, 'Camp');
    expect(ctrl.swooping).toBe(true);
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });

    clockMs = 600;
    rafQueue.shift()?.(clockMs);
    expect(ctrl.swooping).toBe(true);

    clockMs = 1_200;
    rafQueue.shift()?.(clockMs);
    expect(ctrl.swooping).toBe(false);
    expect(simSent[simSent.length - 2]).toEqual({
      v: PROTOCOL_VERSION,
      type: 'setMode',
      mode: 'walk',
    });

    ctrl.stop();
    ctrl.stop();
    expect(ringListeners.size).toBe(0);
  });

  it('hardens Alt+Shift+2, capture Escape, dialog close sync, Clean View focus, backdrop padding & AA/forced-colors CSS (#2757)', () => {
    expect(
      shouldToggleFastTravelKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
        isComposing: true,
      }),
    ).toBe(false);
    expect(
      shouldToggleFastTravelKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
        keyCode: 229,
      }),
    ).toBe(false);
    expect(
      shouldToggleFastTravelKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'Digit2',
        defaultPrevented: true,
      }),
    ).toBe(false);

    // Lightweight DOM harness supporting dialog open/close, bounding rects, modals, and Clean View.
    let pillFocused = 0;
    let hasHtmlClean = false;
    let hasUiClean = false;
    let hasOtherDialog = false;
    let hasAriaModal = false;
    const otherDialog = { tagName: 'DIALOG', open: true };
    const otherAriaModal = { tagName: 'DIV' };
    const winKeyListeners = new Set<(ev: unknown) => void>();

    interface FakeNode {
      tag: string;
      id: string;
      className: string;
      textContent: string;
      value: string;
      hidden: boolean;
      open: boolean;
      dataset: Record<string, string>;
      attrs: Record<string, string>;
      children: FakeNode[];
      listeners: Map<string, Set<(ev: unknown) => void>>;
      get firstChild(): FakeNode | null;
      append(...nodes: FakeNode[]): void;
      appendChild(node: FakeNode): FakeNode;
      removeChild(node: FakeNode): FakeNode;
      setAttribute(k: string, v: string): void;
      removeAttribute(k: string): void;
      hasAttribute(k: string): boolean;
      addEventListener(type: string, fn: (ev: unknown) => void): void;
      removeEventListener(type: string, fn: (ev: unknown) => void): void;
      dispatch(type: string, ev: unknown): void;
      focus(): void;
      showModal(): void;
      close(): void;
      getBoundingClientRect(): {
        left: number;
        top: number;
        right: number;
        bottom: number;
        width: number;
        height: number;
      };
      remove(): void;
    }

    const created: FakeNode[] = [];
    const makeEl = (tag: string): FakeNode => {
      const node: FakeNode = {
        tag,
        id: '',
        className: '',
        textContent: '',
        value: '',
        hidden: false,
        open: false,
        dataset: {},
        attrs: {},
        children: [],
        listeners: new Map(),
        get firstChild() {
          return this.children[0] ?? null;
        },
        append(...nodes: FakeNode[]) {
          this.children.push(...nodes);
        },
        appendChild(n: FakeNode) {
          this.children.push(n);
          return n;
        },
        removeChild(n: FakeNode) {
          const i = this.children.indexOf(n);
          if (i >= 0) this.children.splice(i, 1);
          return n;
        },
        setAttribute(k: string, v: string) {
          this.attrs[k] = v;
          if (k === 'open') this.open = true;
        },
        removeAttribute(k: string) {
          delete this.attrs[k];
          if (k === 'open') this.open = false;
        },
        hasAttribute(k: string) {
          return k in this.attrs;
        },
        addEventListener(type: string, fn: (ev: unknown) => void) {
          let set = this.listeners.get(type);
          if (!set) {
            set = new Set();
            this.listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          this.listeners.get(type)?.delete(fn);
        },
        dispatch(type: string, ev: unknown) {
          for (const fn of this.listeners.get(type) ?? []) fn(ev);
        },
        focus() {
          if (this.className === 'aw-ft-pill') pillFocused++;
        },
        showModal() {
          this.open = true;
          this.attrs.open = '';
        },
        close() {
          const wasOpen = this.open;
          this.open = false;
          delete this.attrs.open;
          if (wasOpen) this.dispatch('close', { type: 'close' });
        },
        getBoundingClientRect() {
          return { left: 200, top: 100, right: 760, bottom: 560, width: 560, height: 460 };
        },
        remove() {},
      };
      created.push(node);
      return node;
    };

    const fakeDoc = {
      head: makeEl('head'),
      body: makeEl('body'),
      activeElement: null as unknown,
      documentElement: {
        classList: { contains: (cls: string) => cls === 'aw-clean' && hasHtmlClean },
      },
      createElement: (tag: string) => makeEl(tag),
      getElementById: (id: string) => created.find((n) => n.id === id) ?? null,
      querySelector: (sel: string) => {
        if (sel.includes('.aw-ui.aw-clean') && hasUiClean) return { tagName: 'DIV' };
        if (sel.includes('dialog[open]')) {
          if (hasOtherDialog) return otherDialog;
          const own = created.find((n) => n.tag === 'dialog' && n.open);
          return own ?? null;
        }
        if (sel.includes('[aria-modal="true"]') && hasAriaModal) return otherAriaModal;
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel.includes('dialog[open]')) {
          const res: unknown[] = [];
          const own = created.find((n) => n.tag === 'dialog' && n.open);
          if (own) res.push(own);
          if (hasOtherDialog) res.push(otherDialog);
          return res;
        }
        if (sel.includes('[aria-modal="true"]')) {
          return hasAriaModal ? [otherAriaModal] : [];
        }
        return [];
      },
    };

    const fakeWin = {
      location: { pathname: '/r/amber-hollow' },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === 'keydown') winKeyListeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === 'keydown') winKeyListeners.delete(fn);
      },
      dispatchKey(over: Record<string, unknown>) {
        const ev = {
          key: '',
          code: '',
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 0,
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          target: null,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {},
          ...over,
        };
        for (const fn of winKeyListeners) fn(ev);
        return ev;
      },
    };

    const app = {
      spec: makeSpec(),
      address: { ring: 'amber-hollow', overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: { send: () => {}, on: () => () => {} },
      readCurrentView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 50 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachFastTravel(app, {
      doc: fakeDoc as unknown as Document,
      win: fakeWin as unknown as Window,
      storage: makeMemoryStorage(),
      sampleHeightM: () => 25,
    });

    const dialogNode = created.find((n) => n.tag === 'dialog');
    const surfaceNode = created.find((n) => n.className === 'aw-ft-surface');
    const pillNode = created.find((n) => n.className === 'aw-ft-pill');
    const styleNode = created.find((n) => n.tag === 'style');
    expect(dialogNode).toBeDefined();
    expect(surfaceNode).toBeDefined();

    // Clean View blocks Alt+Shift+2 toggle.
    hasHtmlClean = true;
    fakeWin.dispatchKey({ code: 'Digit2', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(false);
    hasHtmlClean = false;

    // Editable target via composedPath / ARIA role blocks Alt+Shift+2.
    fakeWin.dispatchKey({
      code: 'Digit2',
      altKey: true,
      shiftKey: true,
      composedPath: () => [{ getAttribute: (k: string) => (k === 'role' ? 'textbox' : null) }],
    });
    expect(ctrl.open).toBe(false);

    // Valid Alt+Shift+2 opens dialog cleanly.
    fakeWin.dispatchKey({ code: 'Digit2', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);
    expect(dialogNode?.open).toBe(true);

    // Clicking inner surface OR clicking inside dialog bounding box does NOT falsely close!
    dialogNode?.dispatch('click', { target: surfaceNode, clientX: 205, clientY: 105 });
    expect(ctrl.open).toBe(true);
    dialogNode?.dispatch('click', { target: dialogNode, clientX: 208, clientY: 108 });
    expect(ctrl.open).toBe(true);

    // Clicking outside dialog bounding box (true ::backdrop) DOES close!
    pillFocused = 0;
    dialogNode?.dispatch('click', { target: dialogNode, clientX: 50, clientY: 50 });
    expect(ctrl.open).toBe(false);
    expect(pillFocused).toBe(1);

    // Reopen and verify capture Escape guards: IME, repeat, modifiers, editable, other modal, aria-modal, Clean View.
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    for (const blocked of [
      { code: 'Escape', isComposing: true },
      { code: 'Escape', keyCode: 229 },
      { code: 'Escape', repeat: true },
      { code: 'Escape', defaultPrevented: true },
      { code: 'Escape', shiftKey: true },
      { code: 'Escape', target: { tagName: 'INPUT', type: 'text' } },
      {
        code: 'Escape',
        target: { getAttribute: (k: string) => (k === 'role' ? 'combobox' : null) },
      },
    ]) {
      fakeWin.dispatchKey(blocked);
      expect(ctrl.open).toBe(true);
    }

    hasAriaModal = true;
    fakeWin.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(true);
    hasAriaModal = false;

    hasOtherDialog = true;
    fakeWin.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(true);
    hasOtherDialog = false;

    hasUiClean = true;
    fakeWin.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(true);
    // Native dialog close during Clean View syncs open=false and NEVER focuses hidden pill!
    pillFocused = 0;
    dialogNode?.close();
    expect(ctrl.open).toBe(false);
    expect(pillNode?.attrs['aria-expanded']).toBe('false');
    expect(pillFocused).toBe(0);
    hasUiClean = false;

    // Plain Escape when only our own dialog is open closes cleanly and restores focus.
    ctrl.setOpen(true);
    pillFocused = 0;
    const escEv = fakeWin.dispatchKey({ code: 'Escape' });
    expect(escEv.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);
    expect(pillFocused).toBe(1);

    // CSS hygiene, padding surface, WCAG 2.2 AA .aw-ft-progress contrast (>= 4.5:1 over white sky) & forced-colors.
    const css = styleNode?.textContent ?? '';
    expect(css).toContain('.aw-ft-surface');
    expect(css).toContain('padding: 0;');
    expect(css).toContain('rgba(8, 22, 38, 0.94)');
    expect(css).toContain('#f0f9ff');
    expect(css).not.toContain('!important');
    expect(css).not.toContain('.aw-ui[hidden]');

    // Exact WCAG 2.2 luminance contrast check for #f0f9ff over rgba(8, 22, 38, 0.94) on #ffffff backdrop.
    const toLin = (c: number) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const lum = (r: number, g: number, b: number) =>
      0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
    const bgLum = lum(8 * 0.94 + 255 * 0.06, 22 * 0.94 + 255 * 0.06, 38 * 0.94 + 255 * 0.06);
    const fgLum = lum(0xf0, 0xf9, 0xff);
    const ratio = (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(4.5);

    // Forced-colors block covers progress, kbd, danger button, status, and focus-visible without hex colors.
    const fcStart = css.indexOf('@media (forced-colors: active)');
    expect(fcStart).toBeGreaterThan(0);
    const fcBlock = css.slice(fcStart);
    expect(fcBlock).toContain('.aw-ft-progress');
    expect(fcBlock).toContain('.aw-ft-kbd');
    expect(fcBlock).toContain('.aw-ft-btn-danger');
    expect(fcBlock).toContain(':focus-visible');
    expect(fcBlock).not.toMatch(/#[0-9a-f]{3,8}\b/i);

    ctrl.stop();
    expect(dialogNode?.listeners.get('close')?.size ?? 0).toBe(0);
    expect(winKeyListeners.size).toBe(0);
  });

  it('supports Fast Travel v2 Arrival Profiles, Option B Window-Strip Guard & Land Strip 1/2/3 shortcuts, and Session Warp History (#3905)', async () => {
    const openSpec = makeSpec();
    const oneillEven = makeSpec({
      name: 'island-three-banded',
      generator: 'oneill-banded-v1',
      radiusM: 3_259,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps',
      bands: 6,
      rimWallHeightM: 0,
    });
    const oneillOdd = makeSpec({ ...oneillEven, bands: 3 });

    // 1. Both even (bands: 6) and odd (bands: 3) normalize to 6 alternating 3L+3W strips.
    expect(resolveOptionBStripCount(openSpec)).toBe(0);
    expect(resolveOptionBStripCount(oneillEven)).toBe(6);
    expect(resolveOptionBStripCount(oneillOdd)).toBe(6);

    // 2. Arrival Altitude Profiles: Ground Walk, Low Cruise 180 m, High Soar 750 m, Vista 1,800 m.
    expect(FAST_TRAVEL_ARRIVAL_PROFILES.map((p) => p.id)).toEqual([
      'walk',
      'low-cruise',
      'high-soar',
      'vista',
    ]);
    const basePose = {
      pos: { ts0: 10, s: 0, u: 0, h: 42 },
      look: [0, 0] as const,
      mode: 'walk' as const,
    };
    const lowCruise = applyArrivalProfile(basePose, 'low-cruise', openSpec, 40);
    expect(lowCruise.mode).toBe('fly');
    expect(lowCruise.pos.h).toBe(220);

    const highSoar = applyArrivalProfile(basePose, 'high-soar', openSpec, 40);
    expect(highSoar.mode).toBe('fly');
    expect(highSoar.pos.h).toBe(790);

    // Vista 1,800 m clamps safely below 0.85 * R inside closed O'Neill cylinders.
    const compactCylinder = { ...oneillEven, radiusM: 1_000 };
    const cylVista = applyArrivalProfile(basePose, 'vista', compactCylinder, 40);
    expect(cylVista.mode).toBe('fly');
    expect(cylVista.pos.h).toBeLessThanOrEqual(850);

    // Ground Walk over open water automatically promotes to safe fly clearance.
    const overWater = applyArrivalProfile(basePose, 'walk', openSpec, -8);
    expect(overWater.mode).toBe('fly');
    expect(overWater.pos.h).toBeGreaterThanOrEqual(48);

    // 3. O'Neill Option B Window-Strip Guard nudges glass-strip targets safely onto nearest Land Strip.
    const windowAbsS = oneillEven.circumferenceM * (0.72 / 3);
    const windowTarget = {
      pos: { ts0: Math.floor(windowAbsS / 64), s: windowAbsS % 64, u: 200, h: 40 },
      look: [0, 0] as const,
      mode: 'walk' as const,
    };
    const guardedEven = guardOneillWarpTarget(windowTarget, oneillEven, () => 28);
    expect(guardedEven.nudgedFromWindow).toBe(true);
    expect(guardedEven.totalLandStrips).toBe(3);
    expect(isWindowStripAt(oneillEven, absS(guardedEven.pose.pos))).toBe(false);

    const guardedOdd = guardOneillWarpTarget(windowTarget, oneillOdd, () => 28);
    expect(guardedOdd.nudgedFromWindow).toBe(true);
    expect(guardedOdd.totalLandStrips).toBe(3);
    expect(isWindowStripAt(oneillOdd, absS(guardedOdd.pose.pos))).toBe(false);

    // 4. Quick Land Strip 1/3, 2/3, 3/3 shortcuts on Option B cylinders (none on open rings).
    expect(buildOneillLandStripShortcuts(openSpec, basePose.pos, () => 20)).toEqual([]);
    const strips = buildOneillLandStripShortcuts(oneillEven, basePose.pos, () => 30);
    expect(strips.map((s) => s.label)).toEqual([
      'Land Strip 1/3',
      'Land Strip 2/3',
      'Land Strip 3/3',
    ]);
    for (const s of strips) {
      expect(isWindowStripAt(oneillEven, absS(s.pos))).toBe(false);
    }

    // 5. Session Warp History caps at 6 newest-first and dedupes near-identical stops.
    let hist = pushWarpHistory([], 'Start', basePose, openSpec.circumferenceM, 1);
    hist = pushWarpHistory(hist, 'Duplicate', basePose, openSpec.circumferenceM, 2);
    expect(hist).toHaveLength(1);
    for (let i = 1; i <= 8; i++) {
      hist = pushWarpHistory(
        hist,
        `Stop ${i}`,
        { pos: { ts0: i * 10, s: 0, u: 0, h: 50 }, look: [0, 0], mode: 'fly' },
        openSpec.circumferenceM,
        100 + i,
      );
    }
    expect(hist).toHaveLength(FAST_TRAVEL_MAX_HISTORY);
    expect(hist[0]?.label).toBe('Stop 8');

    // 6. Controller integration: arrivalProfile, window-strip nudge, warpBack, and copyCurrentCoords.
    const simSent: Array<Record<string, unknown>> = [];
    const copied: string[] = [];
    let currentPose = {
      pos: { ts0: 26, s: 44, u: 0, h: 32 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as 'walk' | 'fly',
    };
    const app = {
      spec: oneillEven,
      address: { ring: oneillEven.name, overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: (msg: Record<string, unknown>) => {
          simSent.push(msg);
          if (msg.type === 'teleport' && msg.pos) {
            currentPose = {
              ...currentPose,
              pos: msg.pos as typeof currentPose.pos,
            };
          }
          if (msg.type === 'setMode' && (msg.mode === 'fly' || msg.mode === 'walk')) {
            currentPose = { ...currentPose, mode: msg.mode };
          }
        },
        on: () => () => {},
      },
      readCurrentView: () => currentPose,
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachFastTravel(app, {
      doc: undefined,
      win: { location: { pathname: '/r/island-three-banded' } } as unknown as Window,
      storage: makeMemoryStorage(),
      reducedMotion: true,
      sampleHeightM: () => 25,
      copyText: (txt) => {
        copied.push(txt);
      },
    });

    await ctrl.refreshDestinations();
    expect(ctrl.stripShortcuts).toHaveLength(3);

    ctrl.setArrivalProfile('high-soar');
    expect(ctrl.arrivalProfile).toBe('high-soar');
    ctrl.warpTo(windowTarget, 'Window Probe');
    expect(ctrl.history).toHaveLength(1);
    const lastTeleport = [...simSent].reverse().find((m) => m.type === 'teleport');
    const landedPos = lastTeleport?.pos as { ts0: number; s: number; u: number; h: number };
    expect(isWindowStripAt(oneillEven, absS(landedPos))).toBe(false);
    expect(landedPos.h).toBe(775); // 25 m ground + 750 m High Soar

    // Back returns to departure pose and pops history
    expect(ctrl.warpBack()).toBe(true);
    expect(ctrl.history).toHaveLength(0);
    expect(ctrl.warpBack()).toBe(false);

    ctrl.copyCurrentCoords();
    expect(copied.length).toBe(1);
    expect(copied[0]).toContain('/r/island-three-banded/');

    ctrl.stop();
  });

  it('builds 3 generator-curated destinations across all 18 generators with Option B land-strip snapping & 0.85 R cap', () => {
    const allGenerators = [
      'ring-v1',
      'oneill-habitat-v1',
      'oneill-banded-v1',
      'archipelago-v1',
      'canyon-rift-v1',
      'alpine-fjord-v1',
      'terraced-garden-v1',
      'volcanic-caldera-v1',
      'coral-atoll-v1',
      'desert-dunes-v1',
      'glacial-icecap-v1',
      'fist-of-god-v1',
      'karst-towers-v1',
      'braided-delta-v1',
      'mesa-buttes-v1',
      'basalt-columns-v1',
      'salt-flats-v1',
      'cloud-forest-v1',
    ] as const;

    const origin = { ts0: 2, s: 10, u: 0, h: 40 };
    for (const gen of allGenerators) {
      expect(GENERATOR_CURATED_SPOTS[gen]).toHaveLength(3);
      const spec = makeSpec({ generator: gen });
      const curated = buildGeneratorCuratedDestinations(spec, origin, () => 25);
      expect(curated).toHaveLength(3);
      expect(curated.every((d) => d.kind === 'curated')).toBe(true);
    }

    // Unknown generator falls back cleanly to ring-v1 curated spots
    const fallback = buildGeneratorCuratedDestinations(
      makeSpec({ generator: 'custom-future-v99' as RingSpec['generator'] }),
      origin,
      () => 25,
    );
    expect(fallback).toHaveLength(3);

    // Closed O'Neill Option B cylinder (both even bands=6 and odd bands=3):
    // every curated stop snaps cleanly off glass window strips & clamps strictly <= 0.85 * R
    const oneillEven = makeSpec({
      name: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      generator: 'mesa-buttes-v1',
    });
    const oneillOdd = makeSpec({ ...oneillEven, bands: 3 });

    for (const cylSpec of [oneillEven, oneillOdd]) {
      const curated = buildGeneratorCuratedDestinations(cylSpec, origin, () => 20);
      expect(curated).toHaveLength(3);
      for (const dest of curated) {
        expect(isWindowStripAt(cylSpec, absS(dest.pos))).toBe(false);
        expect(dest.pos.h).toBeLessThanOrEqual(cylSpec.radiusM * 0.85);
      }
    }
  });

  it('parses pasted ?s=&u=&alt= URLs, s=..., u=... coords, and /r/ share links with Option B guard & 0.85 R clamp', async () => {
    const openSpec = makeSpec({ generator: 'salt-flats-v1' });
    const oneillOdd = makeSpec({
      name: 'island-three-banded',
      ends: 'caps',
      bands: 3,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    });

    // 1. Query URL (?s=12000&u=-450&alt=320)
    const q = parseFastTravelImport(
      'https://arcward.app/?s=12000&u=-450&alt=320',
      openSpec,
      () => 20,
    );
    expect(q.ok).toBe(true);
    if (q.ok) {
      expect(q.result.source).toBe('query');
      expect(absS(q.result.pose.pos)).toBeCloseTo(12_000, 1);
      expect(q.result.pose.pos.u).toBe(-450);
      expect(q.result.pose.pos.h).toBe(320);
      expect(q.result.pose.mode).toBe('fly');
    }

    // 2. Named coordinates with km/m units (`s=12.5km, u=600m, alt=250m`)
    const named = parseFastTravelImport('s=12.5km, u=600m, alt=250m', openSpec, () => 15);
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(named.result.source).toBe('coords');
      expect(absS(named.result.pose.pos)).toBeCloseTo(12_500, 1);
      expect(named.result.pose.pos.u).toBe(600);
      expect(named.result.pose.pos.h).toBe(250);
    }

    // 3. Positional coordinates (`4800, -300`)
    const posOnly = parseFastTravelImport('4800, -300', openSpec, () => 22);
    expect(posOnly.ok).toBe(true);
    if (posOnly.ok) {
      expect(absS(posOnly.result.pose.pos)).toBeCloseTo(4_800, 1);
      expect(posOnly.result.pose.pos.u).toBe(-300);
      expect(posOnly.result.pose.mode).toBe('walk');
    }

    // 4. Canonical `/r/...` share link round-trip from buildBookmarkShareUrl
    const shareUrl = buildBookmarkShareUrl(
      '/r/amber-hollow',
      openSpec.name,
      { pos: { ts0: 100, s: 16, u: 500, h: 420 }, mode: 'fly', look: [0.5, -0.1] },
      openSpec,
    );
    const addrParsed = parseFastTravelImport(shareUrl, openSpec, () => 18);
    expect(addrParsed.ok).toBe(true);
    if (addrParsed.ok) {
      expect(addrParsed.result.source).toBe('address');
      expect(addrParsed.result.pose.mode).toBe('fly');
    }

    // 5. Option B glass window-strip nudge + 0.85 * R cylinder ceiling clamp on odd bands=3
    const windowS = Math.round(oneillOdd.circumferenceM * (0.75 / 3));
    const cylImport = parseFastTravelImport(`?s=${windowS}&u=200&alt=5000`, oneillOdd, () => 15);
    expect(cylImport.ok).toBe(true);
    if (cylImport.ok) {
      expect(cylImport.result.nudgedFromWindow).toBe(true);
      expect(cylImport.result.totalLandStrips).toBe(3);
      expect(cylImport.result.clampedCeiling).toBe(true);
      expect(isWindowStripAt(oneillOdd, absS(cylImport.result.pose.pos))).toBe(false);
      expect(cylImport.result.pose.pos.h).toBeLessThanOrEqual(oneillOdd.radiusM * 0.85);
    }

    // 6. Invalid input returns clear error
    expect(parseFastTravelImport('', openSpec, () => 10).ok).toBe(false);
    expect(parseFastTravelImport('hello world', openSpec, () => 10).ok).toBe(false);

    // 7. Controller importAndWarp integration preserves imported altitude even if arrivalProfile is set
    const simSent: Array<Record<string, unknown>> = [];
    const app = {
      spec: oneillOdd,
      address: { ring: oneillOdd.name, overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: (msg: Record<string, unknown>) => simSent.push(msg),
        on: () => () => {},
      },
      readCurrentView: () => ({
        pos: { ts0: 26, s: 44, u: 0, h: 32 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachFastTravel(app, {
      doc: undefined,
      win: undefined,
      storage: makeMemoryStorage(),
      reducedMotion: true,
      sampleHeightM: () => 20,
    });
    await ctrl.refreshDestinations();
    expect(ctrl.curatedDestinations).toHaveLength(3);

    ctrl.setArrivalProfile('high-soar');
    const imported = ctrl.importAndWarp(`?s=${windowS}&u=150&alt=5000`);
    expect(imported).not.toBeNull();
    expect(imported?.nudgedFromWindow).toBe(true);
    expect(imported?.clampedCeiling).toBe(true);
    const lastTeleport = [...simSent].reverse().find((m) => m.type === 'teleport');
    const landedPos = lastTeleport?.pos as { ts0: number; s: number; u: number; h: number };
    expect(landedPos.h).toBe(Math.floor(oneillOdd.radiusM * 0.85));
    expect(isWindowStripAt(oneillOdd, absS(landedPos))).toBe(false);
    expect(ctrl.importAndWarp('not-valid')).toBeNull();
    ctrl.stop();
  });

  it('supports Fast Travel v4: future-proof 20+ generator destinations, 6 category chips, searchbox, Axis Vista (0.85 R), 5-jump breadcrumb & #3053/#3088 CSS (#331, #2219)', async () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    const curatedIds = Object.keys(GENERATOR_CURATED_SPOTS);
    expect(curatedIds.length).toBeGreaterThanOrEqual(20);
    expect(FAST_TRAVEL_GENERATOR_CATALOG.length).toBeGreaterThanOrEqual(20);
    expect(curatedIds).toContain('badlands-hoodoos-v1');
    expect(curatedIds).toContain('glacial-lagoons-v1');

    // Every curated ID must exist in live @arcward/worldgen, AND every live generator (including future 22+)
    // must resolve cleanly without throwing (never exact-Set equality so 22+ generators never break main).
    for (const id of curatedIds) {
      expect(liveIds).toContain(id);
      expect(GENERATOR_CURATED_SPOTS[id]).toHaveLength(3);
    }
    const origin = { ts0: 2, s: 10, u: 0, h: 40 };
    for (const id of liveIds) {
      const spec = makeSpec({ generator: id });
      const curated = buildGeneratorCuratedDestinations(spec, origin, () => 25);
      expect(curated).toHaveLength(3);
      expect(getFastTravelGeneratorMeta(id).name.length).toBeGreaterThan(2);
    }
    expect(getFastTravelGeneratorMeta('sea-stacks-v1').name).toBe('Sea Stacks');

    // 6 Category Filter Chips + Searchbox composition
    expect(FAST_TRAVEL_CATEGORIES.map((c) => c.id)).toEqual([
      'all',
      'habitats',
      'oceans-ice',
      'peaks-canyons',
      'arid-volcanic',
      'lush-wetlands',
    ]);
    const openSpec = makeSpec({ generator: 'badlands-hoodoos-v1' });
    const aridList = filterCuratedCatalogDestinations(
      openSpec,
      origin,
      () => 25,
      'arid-volcanic',
      '',
    );
    expect(aridList.some((d) => d.label === 'Painted Hoodoo Amphitheater')).toBe(true);
    expect(aridList.some((d) => d.label === 'Jökulsárlón Iceberg Bay')).toBe(false);

    const glacialQuery = filterCuratedCatalogDestinations(
      openSpec,
      origin,
      () => 25,
      'oceans-ice',
      'iceberg',
    );
    expect(glacialQuery.length).toBeGreaterThanOrEqual(1);
    expect(
      glacialQuery.every((d) => `${d.label} ${d.subtitle}`.toLowerCase().includes('iceberg')),
    ).toBe(true);

    const nearby = scanScenicDestinations(openSpec, origin, () => 25);
    expect(filterFastTravelDestinations(nearby, '').length).toBe(nearby.length);
    expect(filterFastTravelDestinations(nearby, 'zz-no-match-zz')).toHaveLength(0);

    // O'Neill Option B Axis Vista (<= 0.85 * R) on even bands=6 & odd bands=3 (null on open rings)
    expect(buildOneillAxisVistaShortcut(openSpec, origin, () => 25)).toBeNull();
    const oneillOdd = makeSpec({
      name: 'island-three-banded',
      ends: 'caps',
      bands: 3,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    });
    const oneillEven = makeSpec({ ...oneillOdd, bands: 6 });
    for (const cyl of [oneillEven, oneillOdd]) {
      const axisVista = buildOneillAxisVistaShortcut(cyl, origin, () => 25);
      expect(axisVista).not.toBeNull();
      if (axisVista) {
        expect(axisVista.pos.h).toBe(Math.floor(cyl.radiusM * 0.85));
        expect(isWindowStripAt(cyl, absS(axisVista.pos))).toBe(false);
      }
    }

    // Controller category/search, 5-jump breadcrumb & jumpBackTo(id)
    expect(FAST_TRAVEL_MAX_BREADCRUMB).toBe(5);
    let viewPose = {
      pos: { ts0: 26, s: 44, u: 0, h: 32 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as 'walk' | 'fly',
    };
    const app = {
      spec: oneillOdd,
      address: { ring: oneillOdd.name, overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: (msg: Record<string, unknown>) => {
          if (msg.type === 'teleport' && msg.pos) {
            viewPose = { ...viewPose, pos: msg.pos as typeof viewPose.pos };
          }
          if (msg.type === 'setMode' && (msg.mode === 'fly' || msg.mode === 'walk')) {
            viewPose = { ...viewPose, mode: msg.mode };
          }
        },
        on: () => () => {},
      },
      readCurrentView: () => viewPose,
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachFastTravel(app, {
      doc: undefined,
      win: undefined,
      storage: makeMemoryStorage(),
      reducedMotion: true,
      sampleHeightM: () => 20,
    });
    await ctrl.refreshDestinations();
    expect(ctrl.axisVistaShortcut?.pos.h).toBe(Math.floor(oneillOdd.radiusM * 0.85));

    ctrl.setCategory('arid-volcanic');
    expect(ctrl.category).toBe('arid-volcanic');
    expect(ctrl.curatedDestinations.some((d) => d.label === 'Painted Hoodoo Amphitheater')).toBe(
      true,
    );
    ctrl.setSearchQuery('hoodoo');
    expect(ctrl.searchQuery).toBe('hoodoo');
    expect(ctrl.curatedDestinations.length).toBeGreaterThanOrEqual(1);
    ctrl.setCategory('all');
    ctrl.setSearchQuery('');
    expect(ctrl.curatedDestinations).toHaveLength(3);

    ctrl.warpTo({ pos: { ts0: 40, s: 0, u: 0, h: 120 }, look: [0, 0], mode: 'fly' }, 'Jump A');
    ctrl.warpTo({ pos: { ts0: 80, s: 0, u: 0, h: 240 }, look: [0, 0], mode: 'fly' }, 'Jump B');
    expect(ctrl.history.length).toBe(2);
    const oldestId = ctrl.history[1]?.id ?? '';
    expect(ctrl.jumpBackTo(oldestId)).toBe(true);
    expect(ctrl.jumpBackTo('missing-id')).toBe(false);
    ctrl.stop();

    // #5106-clean CSS: zero !important, zero nested :has(), :where(body:has(...)) + :not(:empty)
    expect(FAST_TRAVEL_CSS).not.toContain('!important');
    expect(FAST_TRAVEL_CSS).not.toMatch(/:has\([^)]*:has\(/);
    expect(FAST_TRAVEL_CSS).toContain(':where(body:has(.aw-oneill-pill:not([hidden])))');
    expect(FAST_TRAVEL_CSS).toContain(':where(body:has(.aw-first-light:not([hidden])))');
    expect(FAST_TRAVEL_CSS).toContain(
      ':where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty)))',
    );
    expect(FAST_TRAVEL_CSS).toContain('ButtonFace');
  });

  it('supports Fast Travel v5: all 24 curated generators, passive Shelter Beacon & Online Relay destinations with Option B + <= 0.85 R safety, body.aw-clean & forced-colors disabled parity', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(24);
    expect(FAST_TRAVEL_GENERATOR_CATALOG.length).toBeGreaterThanOrEqual(24);
    const curatedIds = Object.keys(GENERATOR_CURATED_SPOTS);
    expect(curatedIds.length).toBeGreaterThanOrEqual(24);
    for (const newest of [
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
    ]) {
      expect(curatedIds).toContain(newest);
      expect(GENERATOR_CURATED_SPOTS[newest]).toHaveLength(3);
    }
    expect(getFastTravelGeneratorMeta('future-biome-v9').name).toBe('Future Biome');

    // Option B even 6 & odd 3 Land-Strip snapping + <= 0.85 * R clamping for Shelter Beacon & Online Relay
    const oneillEven = makeSpec({
      name: 'island-three-banded',
      ends: 'caps',
      bands: 6,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    });
    const oneillOdd = makeSpec({ ...oneillEven, bands: 3 });
    const origin = { ts0: 26, s: 0, u: 0, h: 40 };
    const capM = Math.floor(oneillEven.radiusM * 0.85);
    const windowS = oneillEven.circumferenceM * (0.72 / 3);
    const windowPos = { ts0: Math.floor(windowS / 64), s: windowS % 64, u: 0, h: 1_800 };

    expect(buildShelterBeaconDestination(null, oneillEven, origin, () => 25)).toBeNull();
    expect(
      buildOnlineRelayDestination(
        { stage: 'damaged', worldPos: windowPos },
        oneillEven,
        origin,
        () => 25,
      ),
    ).toBeNull();

    for (const cyl of [oneillEven, oneillOdd]) {
      const beacon = buildShelterBeaconDestination(
        { pos: windowPos, label: 'Camp Hearth' },
        cyl,
        origin,
        () => 25,
      );
      expect(beacon).not.toBeNull();
      if (beacon) {
        expect(beacon.kind).toBe('shelter-beacon');
        expect(beacon.label).toBe('Jump to Camp Hearth');
        expect(isWindowStripAt(cyl, absS(beacon.pos))).toBe(false);
        expect(beacon.pos.h).toBeLessThanOrEqual(capM);
      }

      const relay = buildOnlineRelayDestination(
        { stationId: 'hub-north', stage: 'online', worldPos: windowPos },
        cyl,
        origin,
        () => 25,
      );
      expect(relay).not.toBeNull();
      if (relay) {
        expect(relay.kind).toBe('transit-relay');
        expect(relay.label).toBe('Jump to Online Relay · hub-north');
        expect(isWindowStripAt(cyl, absS(relay.pos))).toBe(false);
        expect(relay.pos.h).toBeLessThanOrEqual(capM);
      }
    }

    // Passive WeakSet doc->win deduplication, ring-change reset & clean listener detach in stop()
    const docListeners = new Map<string, Set<(ev: unknown) => void>>();
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const ringListeners = new Set<() => void>();
    const fakeDoc = {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        docListeners.get(type)?.delete(fn);
      },
    } as unknown as Document;
    const fakeWin = {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const app = {
      spec: oneillEven,
      address: { ring: oneillEven.name, overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: { send: () => {}, on: () => () => {} },
      readCurrentView: () => ({
        pos: origin,
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: (fn: () => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachFastTravel(app, {
      doc: fakeDoc,
      win: fakeWin,
      storage: makeMemoryStorage(),
      reducedMotion: true,
      sampleHeightM: () => 20,
    });

    const beaconEv = { detail: { pos: windowPos, label: 'Shelter Beacon' } };
    for (const fn of [...(docListeners.get(FAST_TRAVEL_BEACON_EVENT) ?? [])]) fn(beaconEv);
    for (const fn of [...(winListeners.get(FAST_TRAVEL_BEACON_EVENT) ?? [])]) fn(beaconEv);

    const relayEv = { detail: { stationId: 'rim-east', stage: 'online', worldPos: windowPos } };
    for (const fn of [...(docListeners.get(FAST_TRAVEL_RELAY_EVENT) ?? [])]) fn(relayEv);
    for (const fn of [...(winListeners.get(FAST_TRAVEL_RELAY_EVENT) ?? [])]) fn(relayEv);

    expect(ctrl.liveDestinations).toHaveLength(2);
    expect(ctrl.liveDestinations[0]?.label).toBe('Jump to Shelter Beacon');
    expect(ctrl.liveDestinations[1]?.label).toBe('Jump to Online Relay · rim-east');

    for (const fn of ringListeners) fn();
    expect(ctrl.liveDestinations).toHaveLength(0);

    ctrl.stop();
    expect(docListeners.get(FAST_TRAVEL_BEACON_EVENT)?.size ?? 0).toBe(0);
    expect(winListeners.get(FAST_TRAVEL_BEACON_EVENT)?.size ?? 0).toBe(0);
    expect(docListeners.get(FAST_TRAVEL_RELAY_EVENT)?.size ?? 0).toBe(0);
    expect(winListeners.get(FAST_TRAVEL_RELAY_EVENT)?.size ?? 0).toBe(0);

    // Clean View body.aw-clean & forced-colors disabled GrayText parity
    expect(FAST_TRAVEL_CSS).toContain('body.aw-clean .aw-ft-host');
    expect(FAST_TRAVEL_CSS).toContain('color: GrayText;');
  });

  it('supports Fast Travel v6: 26/26 live worldgen catalog & curated spots with Object.hasOwn safety, defaulted Option B 3L+3W warp guard, Live-Presence yields & mobile clamp CSS', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(26);
    for (const g of live) {
      expect(hasCuratedFastTravelGenerator(g.id)).toBe(true);
      expect(Object.hasOwn(GENERATOR_CURATED_SPOTS, g.id)).toBe(true);
      expect(GENERATOR_CURATED_SPOTS[g.id]).toHaveLength(3);
      expect(getFastTravelGeneratorMeta(g.id.toUpperCase()).id).toBe(g.id);
    }

    // Prototype keys never crash buildGeneratorCuratedDestinations or leak Object.prototype methods.
    const origin = { ts0: 26, s: 0, u: 0, h: 40 };
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedFastTravelGenerator(protoKey)).toBe(false);
      const fallbackSpots = buildGeneratorCuratedDestinations(
        makeSpec({ generator: protoKey }),
        origin,
        () => 25,
      );
      expect(fallbackSpots).toHaveLength(3);
    }

    // Defaulted Option B: omitted or NaN bands on ends === 'caps' + oneill-banded-v1 -> 3L+3W (6 strips).
    const defaultedOptionB = makeSpec({
      name: 'island-three-default',
      ends: 'caps',
      bands: undefined,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    });
    const nanOptionB = makeSpec({
      ...defaultedOptionB,
      bands: Number.NaN,
      generator: 'ONEILL-BANDED-V1',
    });
    const explicitOptionA = makeSpec({
      ...defaultedOptionB,
      bands: 1,
    });
    const openBanded = makeSpec({
      ends: 'rim',
      bands: undefined,
      generator: 'oneill-banded-v1',
    });

    expect(resolveOneillBandPairs(defaultedOptionB)).toBe(3);
    expect(resolveOptionBStripCount(defaultedOptionB)).toBe(6);
    expect(resolveOneillBandPairs(nanOptionB)).toBe(3);
    expect(resolveOneillBandPairs(explicitOptionA)).toBe(0);
    expect(resolveOneillBandPairs(openBanded)).toBe(0);

    const windowS = defaultedOptionB.circumferenceM * (0.72 / 3);
    const windowPos = { ts0: Math.floor(windowS / 64), s: windowS % 64, u: 0, h: 25 };
    const guarded = guardOneillWarpTarget(
      { pos: windowPos, look: [0, 0], mode: 'walk' },
      defaultedOptionB,
      () => 22,
    );
    expect(guarded.nudgedFromWindow).toBe(true);
    expect(guarded.totalLandStrips).toBe(3);
    expect(isWindowStripAt(defaultedOptionB, absS(guarded.pose.pos))).toBe(false);

    expect(buildOneillLandStripShortcuts(defaultedOptionB, origin, () => 22)).toHaveLength(3);
    expect(buildOneillLandStripShortcuts(explicitOptionA, origin, () => 22)).toHaveLength(0);

    // CSS contracts: Clean View on dialog.aw-ft-dialog, Live-Presence/MCPC dialog yields, mobile clamp, zero !important.
    expect(FAST_TRAVEL_CSS).not.toContain('!important');
    expect(FAST_TRAVEL_CSS).toContain('body.aw-clean dialog.aw-ft-dialog');
    expect(FAST_TRAVEL_CSS).toContain('.aw-live-presence:not([hidden])');
    expect(FAST_TRAVEL_CSS).toContain('.aw-mcpc-trigger:not([hidden])');
    expect(FAST_TRAVEL_CSS).toContain('@media (max-width: 600px)');
  });

  it('bounds bookmark storage bytes before JSON.parse, rejects prototype keys, wraps extreme ts0, isolates throwing samplers & sanitizes live events (v7)', () => {
    expect(MAX_FAST_TRAVEL_STORAGE_BYTES).toBe(131_072);
    expect(MAX_FAST_TRAVEL_STORED_RINGS).toBe(64);

    // 1. Oversized bookmark storage payload rejects BEFORE JSON.parse.
    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      const huge = `{"amber-hollow":"${'a'.repeat(MAX_FAST_TRAVEL_STORAGE_BYTES)}"}`;
      expect(loadFastTravelBookmarks({ getItem: () => huge }, 'amber-hollow')).toEqual([]);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }

    // 2. Prototype ring keys ('__proto__', 'constructor', 'prototype') are rejected on load/save,
    // and prototype-inherited keys on parsed JSON never leak.
    const mem = makeMemoryStorage();
    expect(saveFastTravelBookmarks(mem, '__proto__', [])).toBe(false);
    expect(saveFastTravelBookmarks(mem, 'constructor', [])).toBe(false);
    expect(loadFastTravelBookmarks(mem, '__proto__')).toEqual([]);
    expect(loadFastTravelBookmarks({ getItem: () => '{}' }, 'toString')).toEqual([]);

    // 3. Overflow-safe wrapFastTravelAbsS + extreme ts0 query import + non-finite margin/sAbsM guards.
    const openSpec = makeSpec();
    const wrapped = wrapFastTravelAbsS({ ts0: 1e305, s: 12 }, openSpec.circumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(openSpec.circumferenceM);

    const cylSpec = makeSpec({
      ends: 'caps',
      bands: 6,
      radiusM: 1_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      generator: 'oneill-banded-v1',
    });
    expect(isWindowStripAt(cylSpec, Number.NaN)).toBe(false);
    // NaN margin falls back to conservative 0.04 seam margin: s=100 (phase 0.015) is seam-true, s=1700 (phase 0.25) is land-false.
    expect(isWindowStripAt(cylSpec, 100, Number.NaN)).toBe(true);
    expect(isWindowStripAt(cylSpec, 1_700, Number.NaN)).toBe(false);
    expect(Number.isFinite(snapToSafeLandStripS(cylSpec, Number.NaN))).toBe(true);

    const extremeImport = parseFastTravelImport('?ts0=1e305&s=12&u=100&alt=40', openSpec, () => 15);
    expect(extremeImport.ok).toBe(true);
    if (extremeImport.ok) {
      expect(Number.isFinite(extremeImport.result.pose.pos.s)).toBe(true);
    }

    // 4. Throwing height sampler never crashes scanScenicDestinations.
    const scanned = scanScenicDestinations(openSpec, { ts0: 0, s: 10, u: 0, h: 20 }, () => {
      throw new Error('height sampler boom');
    });
    expect(scanned.length).toBeGreaterThanOrEqual(1);

    // 5. Prototype-inherited live event payloads are rejected, and control chars are stripped.
    const origin = { ts0: 0, s: 10, u: 0, h: 20 };
    const inheritedBeacon = Object.create({
      pos: { ts0: 1, s: 2, u: 3, h: 4 },
      label: 'Spoofed',
    });
    expect(buildShelterBeaconDestination(inheritedBeacon, openSpec, origin, () => 15)).toBeNull();
    expect(
      buildOnlineRelayDestination(
        Object.create({ stage: 'online', worldPos: { ts0: 1, s: 2, u: 3, h: 4 } }),
        openSpec,
        origin,
        () => 15,
      ),
    ).toBeNull();

    const dirtyBeacon = buildShelterBeaconDestination(
      { pos: { ts0: 2, s: 0, u: 0, h: 20 }, label: 'Camp\t\n\u0007Ridge' },
      openSpec,
      origin,
      () => 15,
    );
    expect(dirtyBeacon?.label).toBe('Jump to Camp Ridge');

    const dirtyRelay = buildOnlineRelayDestination(
      { stage: 'online', stationId: 'hub\u0000\n01', worldPos: { ts0: 2, s: 0, u: 0, h: 20 } },
      openSpec,
      origin,
      () => 15,
    );
    expect(dirtyRelay?.label).toBe('Jump to Online Relay · hub 01');

    // 6. CSS hardening: 100dvh, overscroll-behavior: contain, overflow-wrap: anywhere, Field/FieldText input forced-colors, 36px mobile tap targets.
    expect(FAST_TRAVEL_CSS).toContain('overscroll-behavior: contain;');
    expect(FAST_TRAVEL_CSS).toContain('100dvh');
    expect(FAST_TRAVEL_CSS).toContain('overflow-wrap: anywhere;');
    expect(FAST_TRAVEL_CSS).toContain('background: Field;');
    expect(FAST_TRAVEL_CSS).toContain('color: FieldText;');
    expect(FAST_TRAVEL_CSS).toContain('min-height: 36px;');
  });

  it('resets open state, aria-expanded, focus, and listeners cleanly across boot -> stop -> boot -> stop cycles (#10443)', () => {
    const spec = makeSpec({ ends: 'caps', bands: 6 });
    const docCounts = new Map<string, number>();
    const winCounts = new Map<string, number>();
    let blurCalls = 0;
    const bump = (m: Map<string, number>, k: string, d: number) =>
      m.set(k, Math.max(0, (m.get(k) ?? 0) + d));

    const makeEl = (tag: string) => {
      const attrs = new Map<string, string>();
      const node = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        className: '',
        textContent: '',
        value: '',
        hidden: false,
        disabled: false,
        open: false,
        placeholder: '',
        htmlFor: '',
        dataset: {} as Record<string, string>,
        children: [] as unknown[],
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        hasAttribute: (k: string) => attrs.has(k),
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        addEventListener() {},
        removeEventListener() {},
        appendChild(c: unknown) {
          node.children.push(c);
          return c;
        },
        append(...c: unknown[]) {
          node.children.push(...c);
        },
        replaceChildren(...c: unknown[]) {
          node.children = c;
        },
        remove() {},
        showModal() {
          node.open = true;
        },
        close() {
          node.open = false;
        },
        focus() {},
        blur() {
          blurCalls += 1;
        },
        contains(other: unknown): boolean {
          return (
            other === node ||
            node.children.some((c) =>
              (c as { contains?: (x: unknown) => boolean }).contains?.(other),
            )
          );
        },
        classList: { contains: () => false },
      };
      return node;
    };

    const createdNodes: Array<ReturnType<typeof makeEl>> = [];
    let activeEl: unknown = null;
    const doc = {
      head: makeEl('head'),
      body: makeEl('body'),
      documentElement: { classList: { contains: () => false } },
      get activeElement() {
        return activeEl;
      },
      createElement(t: string) {
        const el = makeEl(t);
        createdNodes.push(el);
        return el;
      },
      getElementById: () => null,
      addEventListener: (t: string) => bump(docCounts, t, 1),
      removeEventListener: (t: string) => bump(docCounts, t, -1),
      dispatchEvent: () => true,
    } as unknown as Document;
    const win = {
      location: { origin: 'https://arcward.app', pathname: '/r/amber-hollow', search: '' },
      addEventListener: (t: string) => bump(winCounts, t, 1),
      removeEventListener: (t: string) => bump(winCounts, t, -1),
    } as unknown as Window;

    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: { send: () => {}, on: () => () => {} },
      readCurrentView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 10 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    for (let cycle = 0; cycle < 2; cycle++) {
      createdNodes.length = 0;
      const ctrl = attachFastTravel(app, {
        doc,
        win,
        storage: makeMemoryStorage(),
        reducedMotion: true,
        sampleHeightM: () => 20,
      });
      ctrl.setOpen(true);
      expect(ctrl.open).toBe(true);
      const pill = createdNodes.find((n) => n.className === 'aw-ft-pill');
      expect(pill?.getAttribute('aria-expanded')).toBe('true');
      activeEl = pill ?? null;

      ctrl.stop();
      ctrl.stop();
      ctrl.setOpen(true);
      expect(ctrl.open).toBe(false);
      expect(pill?.getAttribute('aria-expanded')).toBe('false');
      expect(blurCalls).toBe(cycle + 1);
      for (const c of winCounts.values()) expect(c).toBe(0);
      for (const c of docCounts.values()) expect(c).toBe(0);
    }
  });
});
