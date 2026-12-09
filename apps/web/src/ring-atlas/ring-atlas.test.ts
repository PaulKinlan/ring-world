import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import flag, { RING_ATLAS_FLAG } from '../flags/ring-atlas.ts';
import { attachRingAtlas } from './boot.ts';
import {
  buildBookmarkShareUrl,
  buildFeaturedWorlds,
  detectAtlasPathKind,
  exportBookmarksJson,
  importBookmarksJson,
  isSafeRelativeAtlasUrl,
  RING_ATLAS_MAX_BOOKMARKS,
  RING_ATLAS_STORAGE_KEY,
  readStoredBookmarks,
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
});
