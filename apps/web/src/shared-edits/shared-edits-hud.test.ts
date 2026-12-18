// Regression tests for `#5106` / `#6208` / `#2654` hotkey, Escape, ARIA modal, IME, and Clean View
// hygiene in `apps/web/src/shared-edits/{boot.ts,types.ts}`.
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { regionRefresh } from '../shared-world/region-refresh.ts';
import { attachSharedEdits, SHARED_EDITS_HUD_CSS } from './boot.ts';
import { createSharedEditsClient } from './client.ts';
import { createLocalHistoryHider, resolveDrawerHistoryUiState } from './drawer-history.ts';
import {
  buildSharedEditsSummaryText,
  classifySharedEditAuthor,
  classifySharedEditCategory,
  filterSharedEditEntries,
  formatSharedWorldSyncLine,
  isPosOnOneillWindowStrip,
  isSharedEditsCleanViewActive,
  parseSharedWorldSyncFeedback,
  resolveOptionBStripCount,
  SHARED_WORLD_SYNC_EVENT_NAME,
  type SharedEditOverlayEntry,
  shouldHandleSharedEditsEscape,
  shouldToggleSharedEditsHud,
} from './types.ts';

function makeStubApp(): App {
  return {
    spec: { name: 'amber-hollow', circumferenceM: 262_144 },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
    }),
  } as unknown as App;
}

function makeStubDom() {
  const winListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  let pillFocused = false;
  let htmlClean = false;
  let uiClean = false;
  let dialogOpen = false;
  let ariaModalOpen = false;
  let activeElement: unknown = null;

  const makeEl = (tag: string) => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      attrs: new Map<string, string>(),
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v);
      },
      removeAttribute(k: string) {
        this.attrs.delete(k);
      },
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      },
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type: string, ev: Record<string, unknown>) {
        for (const fn of listeners.get(type) ?? []) fn(ev);
      },
      focus() {
        if (this.className === 'aw-se-pill') pillFocused = true;
      },
      remove() {},
    };
    return node;
  };

  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: {
      classList: {
        contains: (cls: string) => cls === 'aw-clean' && htmlClean,
      },
    },
    get activeElement() {
      return activeElement;
    },
    createElement: (tag: string) => makeEl(tag),
    querySelector: (sel: string) => {
      if (uiClean && sel.includes('.aw-ui.aw-clean')) return { tagName: 'DIV' };
      if (dialogOpen && sel.includes('dialog[open]')) return { tagName: 'DIALOG' };
      if (ariaModalOpen && sel.includes('[aria-modal="true"]:not([hidden])')) {
        return { tagName: 'DIV' };
      }
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  };

  const win = {
    location: { pathname: '/r/amber-hollow' },
    addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      let map = winListeners.get(type);
      if (!map) {
        map = new Map();
        winListeners.set(type, map);
      }
      map.set(fn, Boolean(capture));
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      const map = winListeners.get(type);
      if (map && map.get(fn) === Boolean(capture)) map.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        ...over,
      };
      for (const fn of winListeners.get('keydown')?.keys() ?? []) fn(ev);
      return ev;
    },
  };

  return {
    doc,
    win,
    setHtmlClean: (v: boolean) => {
      htmlClean = v;
    },
    setUiClean: (v: boolean) => {
      uiClean = v;
    },
    setDialogOpen: (v: boolean) => {
      dialogOpen = v;
    },
    setAriaModalOpen: (v: boolean) => {
      ariaModalOpen = v;
    },
    setActiveElement: (v: unknown) => {
      activeElement = v;
    },
    get pillFocused() {
      return pillFocused;
    },
    resetPillFocus: () => {
      pillFocused = false;
    },
  };
}

it('targets peer notices at the spawn snapshot before the first live tick (#7110)', () => {
  const dom = makeStubDom();
  const urls: string[] = [];
  const app: App = {
    ...makeStubApp(),
    spec: ringSpecFromName('amber-hollow').spec,
    readLiveView: () => null,
    readCurrentView: () => ({
      pos: { ts0: 0, s: 3072, u: 1024, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    }),
  };
  const ctrl = attachSharedEdits(app, {
    doc: dom.doc as unknown as Document,
    win: dom.win as unknown as Window,
    pathname: '/w/amber-hollow',
    origin: 'https://arcward.app',
    fetchFn: async (url) => {
      urls.push(new URL(String(url)).pathname);
      return Response.json({ ops: [], nextSeq: 0 });
    },
  });
  try {
    regionRefresh.receive({
      type: 'region_changed',
      ringKey: ctrl.client.status().ringKey,
      rs: 1,
      ru: 0,
      stores: ['edits'],
      seq: 1,
    });
    expect(urls.some((url) => url.endsWith('/edits/region/1/0'))).toBe(true);
  } finally {
    ctrl.stop();
  }
});

describe('shared-edits HUD hotkey, Escape, ARIA modal & Clean View guards (#2654)', () => {
  it('enforces html.aw-clean, .aw-ui.aw-clean, doc.activeElement, and [aria-modal] in shouldToggleSharedEditsHud', () => {
    const dom = makeStubDom();
    const toggleKey = {
      code: 'KeyX',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 88,
      defaultPrevented: false,
    };

    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(true);

    dom.setHtmlClean(true);
    expect(isSharedEditsCleanViewActive(dom.doc)).toBe(true);
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setHtmlClean(false);

    dom.setUiClean(true);
    expect(isSharedEditsCleanViewActive(dom.doc)).toBe(true);
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setUiClean(false);

    dom.setActiveElement({ tagName: 'INPUT' });
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setActiveElement({
      tagName: 'DIV',
      getAttribute: (k: string) => (k === 'role' ? 'textbox' : null),
    });
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setActiveElement(null);

    dom.setAriaModalOpen(true);
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setAriaModalOpen(false);

    dom.setDialogOpen(true);
    expect(shouldToggleSharedEditsHud(toggleKey, dom.doc)).toBe(false);
    dom.setDialogOpen(false);

    // Throwing DOM stubs fail safely without throwing.
    const throwingDoc = {
      get activeElement() {
        throw new Error('blocked');
      },
      documentElement: {
        classList: {
          contains() {
            throw new Error('blocked');
          },
        },
      },
      querySelector() {
        throw new Error('blocked');
      },
    };
    expect(() => shouldToggleSharedEditsHud(toggleKey, throwingDoc)).not.toThrow();
    expect(() => shouldHandleSharedEditsEscape({ code: 'Escape' }, throwingDoc)).not.toThrow();
  });

  it('hardens capture-phase Escape on attachSharedEdits and never focuses hidden pillBtn in Clean View', () => {
    const dom = makeStubDom();
    const ctrl = attachSharedEdits(makeStubApp(), {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      pathname: '/r/amber-hollow',
    });

    // Escape is ignored while closed.
    const closedEsc = dom.win.dispatchKey({ code: 'Escape' });
    expect(closedEsc.defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(false);

    // Open drawer via Alt+Shift+X.
    const opened = dom.win.dispatchKey({ code: 'KeyX', altKey: true, shiftKey: true });
    expect(opened.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(true);

    // Escape blocked by native dialog, ARIA modal, IME, repeat, modifiers, editable target/activeElement, Clean View.
    dom.setDialogOpen(true);
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    dom.setDialogOpen(false);

    dom.setAriaModalOpen(true);
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    dom.setAriaModalOpen(false);

    for (const blocked of [
      { code: 'Escape', isComposing: true },
      { code: 'Escape', keyCode: 229 },
      { code: 'Escape', repeat: true },
      { code: 'Escape', ctrlKey: true },
      { code: 'Escape', altKey: true },
      { code: 'Escape', shiftKey: true },
      { code: 'Escape', metaKey: true },
      { code: 'Escape', defaultPrevented: true },
      { code: 'Escape', target: { tagName: 'SELECT' } as unknown as EventTarget },
      {
        code: 'Escape',
        composedPath: () => [{ tagName: 'TEXTAREA' } as unknown as EventTarget],
      },
    ]) {
      dom.win.dispatchKey(blocked);
      expect(ctrl.open).toBe(true);
    }

    dom.setActiveElement({ tagName: 'INPUT' });
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    dom.setActiveElement(null);

    dom.setHtmlClean(true);
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    expect(dom.pillFocused).toBe(false);
    dom.setHtmlClean(false);

    dom.setUiClean(true);
    expect(dom.win.dispatchKey({ code: 'Escape' }).defaultPrevented).toBe(false);
    expect(ctrl.open).toBe(true);
    expect(dom.pillFocused).toBe(false);
    dom.setUiClean(false);

    // Unblocked Escape closes drawer cleanly and focuses pillBtn.
    const closeEsc = dom.win.dispatchKey({ code: 'Escape' });
    expect(closeEsc.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);
    expect(dom.pillFocused).toBe(true);

    ctrl.stop();
  });

  it('classifies AI Agent vs Explorer attribution, filters newest-first, enforces Option B even/odd window-strip placement guard, and preserves #2605 CSS', () => {
    // Author classification
    expect(classifySharedEditAuthor('agent:claude:scout', 'agent')).toEqual({
      kind: 'agent',
      badgeLabel: 'AI Agent',
      displayAuthor: 'claude/scout',
    });
    expect(classifySharedEditAuthor('agent:codex:builder')).toEqual({
      kind: 'agent',
      badgeLabel: 'AI Agent',
      displayAuthor: 'codex/builder',
    });
    expect(classifySharedEditAuthor('explorer-local', 'human')).toEqual({
      kind: 'human',
      badgeLabel: 'Explorer',
      displayAuthor: 'explorer-local',
    });

    // Filter + newest-first ordering
    const sampleOps: SharedEditOverlayEntry[] = [
      {
        chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
        rs: 0,
        ru: 0,
        kind: 'build',
        action: 'place',
        entityId: 'human-1',
        clientOpId: 'op-1',
        authorId: 'explorer-local',
        authorKind: 'human',
        simTimeS: 1,
        payload: {},
        state: 'confirmed',
        seq: 1,
        createdAt: 100,
      },
      {
        chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
        rs: 0,
        ru: 0,
        kind: 'build',
        action: 'place',
        entityId: 'beacon-1',
        clientOpId: 'op-2',
        authorId: 'agent:claude:scout',
        authorKind: 'agent',
        simTimeS: 2,
        payload: {},
        state: 'confirmed',
        seq: 2,
        createdAt: 200,
      },
    ];
    expect(filterSharedEditEntries(sampleOps, 'all').map((e) => e.entityId)).toEqual([
      'beacon-1',
      'human-1',
    ]);
    expect(filterSharedEditEntries(sampleOps, 'agent').map((e) => e.entityId)).toEqual([
      'beacon-1',
    ]);
    expect(filterSharedEditEntries(sampleOps, 'human').map((e) => e.entityId)).toEqual(['human-1']);

    // Option B strip count & wrap-safe window-strip math (even bands=6 AND odd bands=3)
    expect(resolveOptionBStripCount({ ends: 'rim', bands: 6 })).toBe(0);
    expect(resolveOptionBStripCount({ ends: 'caps', bands: 1 })).toBe(0);
    expect(resolveOptionBStripCount({ ends: 'caps', bands: 6 })).toBe(6);
    expect(resolveOptionBStripCount({ ends: 'caps', bands: 3 })).toBe(6);

    const specEven = { ends: 'caps' as const, bands: 6, circumferenceM: 20_480 };
    const specOdd = { ends: 'caps' as const, bands: 3, circumferenceM: 20_480 };
    expect(isPosOnOneillWindowStrip({ ts0: 0, s: 1_000, u: 0, h: 5 }, specEven)).toEqual({
      onWindow: false,
      stripIndex: 1,
      pairCount: 3,
    });
    expect(isPosOnOneillWindowStrip({ ts0: 0, s: 4_500, u: 0, h: 5 }, specEven)).toEqual({
      onWindow: true,
      stripIndex: 1,
      pairCount: 3,
    });
    expect(isPosOnOneillWindowStrip({ ts0: 0, s: 4_500, u: 0, h: 5 }, specOdd)).toEqual({
      onWindow: true,
      stripIndex: 1,
      pairCount: 3,
    });
    expect(isPosOnOneillWindowStrip({ ts0: 0, s: -1_000, u: 0, h: 5 }, specEven)).toEqual({
      onWindow: true,
      stripIndex: 3,
      pairCount: 3,
    });

    // SharedEditsClient blocks dig/place on Option B glass window strip & permits solid land strip
    const client = createSharedEditsClient({
      ringKey: 'island-three',
      circumferenceM: 20_480,
      ends: 'caps',
      bands: 6,
      sharedMode: false,
      doc: null,
      win: null,
    });
    const blocked = client.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'glass-beacon',
      payload: {
        pos: { ts0: 0, s: 4_500, u: 0, h: 5 },
        partKind: 'beacon-mount',
        material: 'alloy',
        yawDeg: 0,
      },
    });
    expect(blocked.ok).toBe(false);
    expect(client.status().lastNotice).toContain('Window Strip 1/3');
    expect(client.activeOps()).toHaveLength(0);

    const allowed = client.submitEdit({
      kind: 'build',
      action: 'place',
      entityId: 'land-beacon',
      payload: {
        pos: { ts0: 0, s: 1_000, u: 0, h: 5 },
        partKind: 'beacon-mount',
        material: 'alloy',
        yawDeg: 0,
      },
    });
    expect(allowed.ok).toBe(true);
    expect(client.activeOps()).toHaveLength(1);
    client.stop();

    // Preserves #2605 exact trigger placement, double top-center yield (#3088), & #5106 CSS compliance
    expect(SHARED_EDITS_HUD_CSS).toContain('top: 60px;');
    expect(SHARED_EDITS_HUD_CSS).toContain('left: 50%;');
    expect(SHARED_EDITS_HUD_CSS).toContain('transform: translateX(-50%);');
    expect(SHARED_EDITS_HUD_CSS).toContain('top: 108px;');
    expect(SHARED_EDITS_HUD_CSS).toContain('top: 152px;');
    expect(SHARED_EDITS_HUD_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    expect(SHARED_EDITS_HUD_CSS).toContain('body:has(.aw-ui.aw-clean)');
    expect(SHARED_EDITS_HUD_CSS).toContain('forced-colors: active');
  });

  it('classifies Pins/Notes/Routes categories, composes search + filters, and builds/copies Shared Edits Summary (v3)', async () => {
    const entries: SharedEditOverlayEntry[] = [
      {
        chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
        rs: 0,
        ru: 0,
        kind: 'build',
        action: 'place',
        entityId: 'cairn-north-1',
        clientOpId: 'op-pin',
        authorId: 'agent:claude:scout',
        authorKind: 'agent',
        simTimeS: 1,
        payload: {
          pos: { ts0: 0, s: 10, u: 0, h: 4 },
          partKind: 'beacon-mount',
          material: 'stone',
          yawDeg: 0,
        },
        state: 'confirmed',
        seq: 1,
        createdAt: 100,
      },
      {
        chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
        rs: 0,
        ru: 0,
        kind: 'build',
        action: 'place',
        entityId: 'note-overlook-2',
        clientOpId: 'op-note',
        authorId: 'explorer-paul',
        authorKind: 'human',
        simTimeS: 2,
        payload: {
          pos: { ts0: 0, s: 20, u: 0, h: 4 },
          partKind: 'wall',
          material: 'timber',
          yawDeg: 0,
        },
        state: 'confirmed',
        seq: 2,
        createdAt: 200,
      },
      {
        chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
        rs: 0,
        ru: 0,
        kind: 'dig',
        action: 'carve',
        entityId: 'trail-ridge-3',
        clientOpId: 'op-route',
        authorId: 'explorer-paul',
        authorKind: 'human',
        simTimeS: 3,
        payload: { pos: { ts0: 0, s: 30, u: 0, h: 4 }, radiusM: 1.5, strength: 1 },
        state: 'pending',
        seq: null,
        createdAt: 300,
      },
    ];

    expect(classifySharedEditCategory(entries[0] as SharedEditOverlayEntry)).toBe('pins');
    expect(classifySharedEditCategory(entries[1] as SharedEditOverlayEntry)).toBe('notes');
    expect(classifySharedEditCategory(entries[2] as SharedEditOverlayEntry)).toBe('routes');

    expect(filterSharedEditEntries(entries, 'all', 'pins').map((e) => e.entityId)).toEqual([
      'cairn-north-1',
    ]);
    expect(filterSharedEditEntries(entries, 'all', 'notes').map((e) => e.entityId)).toEqual([
      'note-overlook-2',
    ]);
    expect(filterSharedEditEntries(entries, 'all', 'routes').map((e) => e.entityId)).toEqual([
      'trail-ridge-3',
    ]);
    expect(
      filterSharedEditEntries(entries, 'human', 'all', 'OVERLOOK').map((e) => e.entityId),
    ).toEqual(['note-overlook-2']);
    expect(filterSharedEditEntries(entries, 'all', 'all', 'zzz-none')).toHaveLength(0);

    const dom = makeStubDom();
    let copied = '';
    const ctrl = attachSharedEdits(makeStubApp(), {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      pathname: '/r/amber-hollow',
      copyText: async (text: string) => {
        copied = text;
      },
    });
    try {
      ctrl.submitEdit({
        kind: 'build',
        action: 'place',
        entityId: 'pin-summit-1',
        authorId: 'explorer-paul',
        authorKind: 'human',
        payload: {
          pos: { ts0: 0, s: 100, u: 0, h: 8 },
          partKind: 'beacon-mount',
          material: 'stone',
          yawDeg: 0,
        },
      });
      ctrl.setCategoryFilter('pins');
      ctrl.setSearchQuery('summit');
      expect(ctrl.getCategoryFilter()).toBe('pins');
      expect(ctrl.getSearchQuery()).toBe('summit');
      expect(await ctrl.copySummary()).toBe(true);
      expect(copied).toContain('# Arcward Shared Edits Summary — amber-hollow');
      expect(copied).toContain('1 Pins · 0 Notes · 0 Routes');
      expect(copied).toContain('pin-summit-1');
      expect(ctrl.getSummaryText()).toBe(copied);

      const summaryDirect = buildSharedEditsSummaryText(ctrl.status(), entries, {
        authorFilter: 'all',
        categoryFilter: 'routes',
      });
      expect(summaryDirect).toContain('1 Pins · 1 Notes · 1 Routes');
      expect(summaryDirect).toContain('trail-ridge-3');
    } finally {
      ctrl.stop();
    }
  });

  it('parses & formats passive arcward:shared-world-sync feedback, dedups doc->win, resets on ring change, and detaches on stop()', () => {
    expect(parseSharedWorldSyncFeedback(null)).toBeNull();
    expect(parseSharedWorldSyncFeedback({ unrelated: true })).toBeNull();

    const parsed = parseSharedWorldSyncFeedback({
      active: true,
      sharedMode: true,
      ringKey: 'Island-Three',
      region: { rs: 4, ru: -1 },
      activeRegions: [
        { rs: 3, ru: -1 },
        { rs: 4, ru: -1 },
        { rs: 5, ru: -1 },
      ],
      handoffCount: 2,
      retryCount: 1,
      rejectedCount: 1,
      evictedCount: 1,
      online: true,
      lastError: null,
    });
    expect(parsed).toEqual({
      active: true,
      sharedMode: true,
      ringKey: 'island-three',
      region: { rs: 4, ru: -1 },
      activeRegions: 3,
      handoffCount: 2,
      retryCount: 1,
      rejectedCount: 1,
      evictedCount: 1,
      online: true,
      lastError: null,
    });
    if (!parsed) throw new Error('expected parsed sync feedback');
    const line = formatSharedWorldSyncLine(parsed);
    expect(line).toContain('Region (4, -1)');
    expect(line).toContain('3 active');
    expect(line).toContain('2 handoffs');
    expect(line).toContain('1 retry');
    expect(line).toContain('1 rollback');
    expect(line).not.toContain('2 rollbacks');

    const docSyncListeners = new Map<(ev: unknown) => void, unknown>();
    const winSyncListeners = new Map<(ev: unknown) => void, unknown>();
    const ringChangeCbs: ((next: {
      spec: {
        name: string;
        circumferenceM: number;
        ends?: 'rim' | 'caps';
        bands?: number;
        generator?: string;
      };
    }) => void)[] = [];
    const dom = makeStubDom();
    const docWithSync = {
      ...dom.doc,
      addEventListener(type: string, fn: (ev: unknown) => void, opts?: unknown) {
        if (type === SHARED_WORLD_SYNC_EVENT_NAME) docSyncListeners.set(fn, opts);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        if (type === SHARED_WORLD_SYNC_EVENT_NAME) docSyncListeners.delete(fn);
      },
    };
    const origWinAdd = dom.win.addEventListener.bind(dom.win);
    const origWinRemove = dom.win.removeEventListener.bind(dom.win);
    const winWithSync = {
      ...dom.win,
      location: { pathname: '/w/island-three' },
      addEventListener(type: string, fn: (ev: unknown) => void, opts?: unknown) {
        if (type === SHARED_WORLD_SYNC_EVENT_NAME) {
          winSyncListeners.set(fn, opts);
          return;
        }
        origWinAdd(type, fn, Boolean(opts));
      },
      removeEventListener(type: string, fn: (ev: unknown) => void, opts?: unknown) {
        if (type === SHARED_WORLD_SYNC_EVENT_NAME) {
          winSyncListeners.delete(fn);
          return;
        }
        origWinRemove(type, fn, Boolean(opts));
      },
    };

    const app = {
      spec: { name: 'island-three', circumferenceM: 20_480, ends: 'caps' as const, bands: 6 },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 10, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
      onRingChange: (cb: (next: unknown) => void) => {
        ringChangeCbs.push(cb as (typeof ringChangeCbs)[number]);
        return () => {};
      },
    } as unknown as App;

    const ctrl = attachSharedEdits(app, {
      doc: docWithSync as unknown as Document,
      win: winWithSync as unknown as Window,
      pathname: '/w/island-three',
      pollIntervalMs: 0,
      fetchFn: (async () => new Response('{}', { status: 200 })) as typeof fetch,
    });

    try {
      expect(docSyncListeners.size).toBe(1);
      expect(winSyncListeners.size).toBe(1);
      for (const opts of docSyncListeners.values()) {
        expect(opts).toEqual({ passive: true });
      }
      for (const opts of winSyncListeners.values()) {
        expect(opts).toEqual({ passive: true });
      }

      // Same event object bubbling from doc -> win is deduplicated via WeakSet<Event>.
      const handoffEv = {
        type: SHARED_WORLD_SYNC_EVENT_NAME,
        detail: {
          active: true,
          sharedMode: true,
          ringKey: 'island-three',
          region: { rs: 2, ru: 0 },
          activeRegions: [
            { rs: 1, ru: 0 },
            { rs: 2, ru: 0 },
          ],
          handoffCount: 1,
          retryCount: 0,
          rejectedCount: 0,
          evictedCount: 0,
          online: true,
          lastError: null,
        },
      };
      for (const fn of docSyncListeners.keys()) fn(handoffEv);
      for (const fn of winSyncListeners.keys()) fn(handoffEv);
      expect(ctrl.getSyncFeedback()?.handoffCount).toBe(1);
      expect(ctrl.getSyncFeedback()?.region).toEqual({ rs: 2, ru: 0 });

      const root = dom.doc.body.children[0] as {
        children: {
          children: {
            className: string;
            textContent: string;
            hidden: boolean;
            getAttribute: (k: string) => string | null;
          }[];
        }[];
      };
      const drawerChildren = root.children[0]?.children ?? [];
      const syncEl = drawerChildren.find((c) => c.className === 'aw-se-sync-status');
      const noticeEl = drawerChildren.find((c) => c.className === 'aw-se-notice');
      expect(syncEl?.hidden).toBe(false);
      expect(syncEl?.textContent).toContain('Region (2, 0)');
      expect(syncEl?.textContent).toContain('1 handoff');
      expect(noticeEl?.textContent).toContain('Region handoff #1 -> region (2, 0)');

      // Eviction increments both rejectedCount and evictedCount on shared-world client -> single rollback.
      const rollbackEv = {
        type: SHARED_WORLD_SYNC_EVENT_NAME,
        detail: {
          active: true,
          sharedMode: true,
          ringKey: 'island-three',
          region: { rs: 2, ru: 0 },
          activeRegions: [
            { rs: 1, ru: 0 },
            { rs: 2, ru: 0 },
          ],
          handoffCount: 1,
          retryCount: 0,
          rejectedCount: 1,
          evictedCount: 1,
          online: true,
          lastError: null,
        },
      };
      for (const fn of docSyncListeners.keys()) fn(rollbackEv);
      expect(syncEl?.getAttribute('data-sync-alert')).toBe('1');
      expect(syncEl?.textContent).toContain('1 rollback');
      expect(syncEl?.textContent).not.toContain('2 rollbacks');
      expect(noticeEl?.textContent).toContain('Sync rolled back 1 optimistic edit');

      // Ring change cleanly resets sync feedback & propagates generator to Option B guard.
      for (const cb of ringChangeCbs) {
        cb({
          spec: {
            name: 'island-four',
            circumferenceM: 20_480,
            ends: 'caps',
            generator: 'oneill-banded-v1',
          },
        });
      }
      expect(ctrl.getSyncFeedback()).toBeNull();
      expect(syncEl?.hidden).toBe(true);
      const defaultedBlocked = ctrl.submitEdit({
        kind: 'build',
        action: 'place',
        entityId: 'glass-defaulted-oneill',
        payload: {
          pos: { ts0: 0, s: 4_500, u: 0, h: 6 },
          partKind: 'beacon-mount',
          material: 'stone',
          yawDeg: 0,
        },
      });
      expect(defaultedBlocked.ok).toBe(false);
      if (!defaultedBlocked.ok) {
        expect(defaultedBlocked.error).toContain('Window Strip 1/3');
      }
    } finally {
      ctrl.stop();
    }
    expect(docSyncListeners.size).toBe(0);
    expect(winSyncListeners.size).toBe(0);
  });

  it('hardens Option B defaulted oneill-banded-v1, body.aw-clean guard, and forced-colors :disabled without !important', () => {
    expect(resolveOptionBStripCount({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(6);
    expect(
      resolveOptionBStripCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(resolveOptionBStripCount({ ends: 'rim', generator: 'oneill-banded-v1' })).toBe(0);
    expect(resolveOptionBStripCount({ ends: 'caps', bands: 3 })).toBe(6);

    const bodyCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (cls: string) => cls === 'aw-clean' } },
      querySelector: () => null,
    };
    expect(isSharedEditsCleanViewActive(bodyCleanDoc)).toBe(true);
    expect(
      shouldToggleSharedEditsHud({ code: 'KeyX', altKey: true, shiftKey: true }, bodyCleanDoc),
    ).toBe(false);
    expect(shouldHandleSharedEditsEscape({ code: 'Escape' }, bodyCleanDoc)).toBe(false);

    expect(SHARED_EDITS_HUD_CSS).not.toContain('!important');
    expect(SHARED_EDITS_HUD_CSS).toContain('body.aw-clean .aw-se-root');
    expect(SHARED_EDITS_HUD_CSS).toContain('.aw-se-btn:hover:not(:disabled)');
    expect(SHARED_EDITS_HUD_CSS).toContain('.aw-se-btn:disabled');
    expect(SHARED_EDITS_HUD_CSS).toContain('color: GrayText;');
    expect(SHARED_EDITS_HUD_CSS).toContain('.aw-se-sync-status');
  });

  it('distinguishes /w/ pre-sync Cancel Pending and local Hide History from server state without calling /edits/rollback (#6205)', async () => {
    const hider = createLocalHistoryHider();
    const syncedOp: SharedEditOverlayEntry = {
      chunk: { chunkX: 0, chunkY: 0, chunkZ: 0 },
      rs: 0,
      ru: 0,
      kind: 'build',
      action: 'place',
      entityId: 'cairn-1',
      clientOpId: 'op-1',
      authorId: 'p_0011',
      authorKind: 'human',
      simTimeS: 10,
      payload: {
        pos: { ts0: 0, s: 10, u: 0, h: 12 },
        partKind: 'beacon-mount',
        material: 'stone',
        yawDeg: 0,
      },
      state: 'confirmed',
      seq: 1,
      createdAt: 100,
    };
    const pendingOp: SharedEditOverlayEntry = {
      ...syncedOp,
      entityId: 'pending-2',
      clientOpId: 'op-2',
      state: 'pending',
      seq: null,
    };
    expect(hider.hideEntries([syncedOp, pendingOp])).toBe(1);
    expect(hider.hiddenActiveCount([syncedOp, pendingOp])).toBe(1);
    expect(hider.filterFeed([syncedOp, pendingOp]).map((o) => o.clientOpId)).toEqual(['op-2']);
    expect(hider.unhideAll()).toBe(1);
    expect(hider.filterFeed([syncedOp, pendingOp])).toHaveLength(2);

    expect(
      resolveDrawerHistoryUiState({
        sharedMode: true,
        ownPendingCount: 0,
        ownConfirmedCount: 1,
        visibleConfirmedCount: 1,
        hiddenCount: 0,
      }),
    ).toMatchObject({
      undoLabel: 'Cancel Pending',
      undoDisabled: true,
      secondaryLabel: 'Hide History (1)',
      secondaryDisabled: false,
    });

    const dom = makeStubDom();
    let seq = 0;
    const requestedUrls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(`${init?.method ?? 'GET'} ${url}`);
      if (init?.method === 'POST' && url.endsWith('/edits')) {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        seq += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            seq,
            op: {
              seq,
              kind: body.kind,
              action: body.action,
              entityId: body.entityId,
              clientOpId: body.clientOpId,
              authorId: 'p_aabbccdd',
              authorKind: 'human',
              simTimeS: 5,
              rs: 0,
              ru: 0,
              chunkX: body.chunkX,
              chunkY: body.chunkY,
              chunkZ: body.chunkZ,
              payload: body.payload,
            },
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({ snapshot: null, ops: [], nextSeq: seq }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const wApp = {
      spec: ringSpecFromName('amber-hollow').spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 10, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const ctrl = attachSharedEdits(wApp, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      pathname: '/w/amber-hollow',
      origin: 'https://arcward.app',
      pollIntervalMs: 0,
      fetchFn,
    });

    try {
      const root = dom.doc.body.children[0] as {
        children: {
          children: {
            className: string;
            textContent: string;
            disabled?: boolean;
            getAttribute: (k: string) => string | null;
            children?: {
              textContent: string;
              disabled?: boolean;
              getAttribute: (k: string) => string | null;
              dispatch: (type: string, ev: Record<string, unknown>) => void;
            }[];
          }[];
        }[];
      };
      const drawerChildren = root.children[0]?.children ?? [];
      const actions = drawerChildren.find((c) => c.className === 'aw-se-actions')?.children ?? [];
      const undoBtn = actions.find((b) => b.getAttribute('data-action') === 'undo-edit');
      const historyBtn = actions.find((b) => b.getAttribute('data-action') === 'local-history');
      const feedEl = drawerChildren.find((c) => c.className === 'aw-se-feed');
      const noticeEl = drawerChildren.find((c) => c.className === 'aw-se-notice');

      // Initially nothing pending or synced -> both disabled.
      expect(undoBtn?.textContent).toBe('Cancel Pending');
      expect(undoBtn?.disabled).toBe(true);
      expect(historyBtn?.textContent).toBe('Hide History');
      expect(historyBtn?.disabled).toBe(true);

      // Submit edit -> pending enables Cancel Pending (1). Clicking it cancels before sync.
      ctrl.submitEdit({
        kind: 'dig',
        action: 'carve',
        entityId: 'pending-only',
        payload: { pos: { ts0: 0, s: 100, u: 0, h: 12 }, radiusM: 1.5 },
      });
      expect(undoBtn?.textContent).toBe('Cancel Pending (1)');
      expect(undoBtn?.disabled).toBe(false);
      undoBtn?.dispatch('click', {});
      expect(ctrl.client.activeOps()).toHaveLength(0);
      expect(undoBtn?.disabled).toBe(true);

      // Sync an edit to the server -> Undo stays disabled (cannot delete server history),
      // Hide History hides drawer list ONLY without touching activeOps or calling /edits/rollback.
      ctrl.submitEdit({
        kind: 'build',
        action: 'place',
        entityId: 'synced-tower',
        payload: {
          pos: { ts0: 0, s: 120, u: 0, h: 12 },
          partKind: 'beacon-mount',
          material: 'stone',
          yawDeg: 0,
        },
      });
      await ctrl.client.flushQueue();
      expect(ctrl.client.status().syncedCount).toBe(1);
      expect(undoBtn?.disabled).toBe(true);
      expect(historyBtn?.textContent).toBe('Hide History (1)');
      expect(historyBtn?.disabled).toBe(false);
      expect((feedEl?.children ?? []).length).toBe(1);

      historyBtn?.dispatch('click', {});
      expect(requestedUrls.some((u) => u.includes('/edits/rollback'))).toBe(false);
      expect(ctrl.client.activeOps().map((o) => o.entityId)).toEqual(['synced-tower']);
      expect((feedEl?.children ?? []).length).toBe(0);
      expect(historyBtn?.textContent).toBe('Show Hidden (1)');
      expect(noticeEl?.textContent).toContain('world overlay & server edits stay active');
      expect(noticeEl?.textContent).toContain('admin-only');

      historyBtn?.dispatch('click', {});
      expect((feedEl?.children ?? []).length).toBe(1);
      expect(historyBtn?.textContent).toBe('Hide History (1)');
    } finally {
      ctrl.stop();
    }

    // Solo /r/ mode retains offline Undo Last + Clear Local Edits with zero network.
    const soloDom = makeStubDom();
    const soloCtrl = attachSharedEdits(makeStubApp(), {
      doc: soloDom.doc as unknown as Document,
      win: soloDom.win as unknown as Window,
      pathname: '/r/amber-hollow',
      pollIntervalMs: 0,
    });
    try {
      const soloActions =
        (
          soloDom.doc.body.children[0] as {
            children: {
              children: {
                className: string;
                children?: {
                  textContent: string;
                  disabled?: boolean;
                  getAttribute: (k: string) => string | null;
                  dispatch: (type: string, ev: Record<string, unknown>) => void;
                }[];
              }[];
            }[];
          }
        ).children[0]?.children.find((c) => c.className === 'aw-se-actions')?.children ?? [];
      const soloUndo = soloActions.find((b) => b.getAttribute('data-action') === 'undo-edit');
      const soloClear = soloActions.find((b) => b.getAttribute('data-action') === 'local-history');
      expect(soloUndo?.textContent).toBe('Undo Last');
      expect(soloClear?.textContent).toBe('Clear Local Edits');
      soloCtrl.submitEdit({
        kind: 'dig',
        action: 'carve',
        entityId: 'solo-dig',
        payload: { pos: { ts0: 0, s: 10, u: 0, h: 12 }, radiusM: 1.5 },
      });
      expect(soloUndo?.disabled).toBe(false);
      expect(soloClear?.disabled).toBe(false);
      soloClear?.dispatch('click', {});
      expect(soloCtrl.client.activeOps()).toHaveLength(0);
    } finally {
      soloCtrl.stop();
    }
  });
});
