import type { RingKey } from '@arcward/core';
import { FieldJournalLog } from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserBuildingStore } from '../building/store.ts';
import { createDiggingStore, type DigOpfsDirectoryHandleLike } from '../digging/store.ts';
import { createFieldJournalStore } from '../journal/store.ts';
import {
  createStoragePersistenceController,
  resetStoragePersistenceForTests,
  STORAGE_PERSISTENCE_CHANGE_EVENT,
  type StorageLikeNavigator,
  type StoragePersistenceSnapshot,
} from './persistence.ts';
import {
  attachStoragePersistenceOptions,
  formatStoragePersistenceView,
  mountStoragePersistenceSection,
  STORAGE_PERSISTENCE_CSS,
  STORAGE_PERSISTENCE_STYLE_ID,
} from './persistence-ui.ts';

function makeStubDoc() {
  const listeners = new Map<string, Set<(ev: Event) => void>>();
  const makeEl = (tag: string): Record<string, unknown> => {
    const attrs = new Map<string, string>();
    const elListeners = new Map<string, Set<(ev: Event) => void>>();
    const children: Record<string, unknown>[] = [];
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      type: '',
      hidden: false,
      disabled: false,
      open: false,
      dataset: {} as Record<string, string>,
      parentNode: null as Record<string, unknown> | null,
      children,
      append(...nodes: Record<string, unknown>[]) {
        for (const n of nodes) {
          n.parentNode = el;
          children.push(n);
        }
      },
      appendChild(n: Record<string, unknown>) {
        n.parentNode = el;
        children.push(n);
        return n;
      },
      insertBefore(n: Record<string, unknown>, ref: Record<string, unknown> | null) {
        n.parentNode = el;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, n);
        else children.push(n);
        return n;
      },
      remove() {
        const p = el.parentNode as { children?: Record<string, unknown>[] } | null;
        if (p?.children) {
          const i = p.children.indexOf(el);
          if (i >= 0) p.children.splice(i, 1);
        }
        el.parentNode = null;
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = elListeners.get(type);
        if (!set) {
          set = new Set();
          elListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        elListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        for (const fn of [...(elListeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
      click() {
        (el.dispatchEvent as (ev: Event) => boolean)(new Event('click'));
      },
      querySelector(sel: string) {
        return (el.querySelectorAll as (s: string) => Record<string, unknown>[])(sel)[0] ?? null;
      },
      querySelectorAll(sel: string) {
        const out: Record<string, unknown>[] = [];
        const match = (node: Record<string, unknown>): boolean => {
          const cls = String(node.className ?? '')
            .split(/\s+/)
            .filter(Boolean);
          if (sel === 'dialog.aw-opt-dialog') {
            return node.tagName === 'DIALOG' && cls.includes('aw-opt-dialog');
          }
          if (sel === '.aw-opt-grid') return cls.includes('aw-opt-grid');
          if (sel === ':scope > .aw-opt-status') {
            return node.parentNode === el && cls.includes('aw-opt-status');
          }
          if (sel === '[data-opt-section="storage-persistence"]') {
            return (
              (node.getAttribute as (k: string) => string | null)('data-opt-section') ===
              'storage-persistence'
            );
          }
          if (sel === '[data-storage-persistence-ask]') {
            return (
              (node.getAttribute as (k: string) => string | null)(
                'data-storage-persistence-ask',
              ) !== null
            );
          }
          if (sel === '[data-storage-persistence-status]') {
            return (
              (node.getAttribute as (k: string) => string | null)(
                'data-storage-persistence-status',
              ) !== null
            );
          }
          return false;
        };
        const walk = (node: Record<string, unknown>) => {
          for (const c of (node.children as Record<string, unknown>[]) ?? []) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  };

  const head = makeEl('head');
  const body = makeEl('body');
  const doc = {
    head,
    body,
    createElement: (tag: string) => makeEl(tag),
    getElementById(id: string) {
      for (const container of [head, body]) {
        for (const c of container.children as Record<string, unknown>[]) {
          if (c.id === id) return c;
        }
      }
      return null;
    },
    querySelectorAll: (sel: string) =>
      (body.querySelectorAll as (s: string) => Record<string, unknown>[])(sel),
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };
  return doc as unknown as Document & {
    head: { children: Record<string, unknown>[] };
    body: { children: Record<string, unknown>[]; appendChild: (n: unknown) => unknown };
  };
}

describe('save-registry storage persistence (#4858)', () => {
  afterEach(() => {
    resetStoragePersistenceForTests();
    vi.unstubAllGlobals();
  });

  it('checks persisted state safely and distinguishes unsupported, not-persisted, granted, and denied', async () => {
    const unsupported = createStoragePersistenceController({ nav: {} });
    expect(await unsupported.check()).toEqual({
      status: 'unsupported',
      supported: false,
      persisted: null,
      requested: false,
      lastReason: null,
      lastTrigger: null,
    });

    const throwingNav: StorageLikeNavigator = {
      get storage() {
        throw new Error('blocked by privacy mode');
      },
    } as unknown as StorageLikeNavigator;
    const blocked = createStoragePersistenceController({ nav: throwingNav });
    expect((await blocked.check()).status).toBe('unsupported');
    expect((await blocked.requestOnce('digging')).status).toBe('unsupported');

    let isPersisted = false;
    const persist = vi.fn(async () => false);
    const ctrl = createStoragePersistenceController({
      nav: {
        storage: {
          persisted: async () => isPersisted,
          persist,
        },
      },
    });
    expect((await ctrl.check()).status).toBe('not-persisted');
    expect((await ctrl.requestOnce('digging')).status).toBe('denied');
    // check() preserves denied status until browser persistence flips true.
    expect((await ctrl.check()).status).toBe('denied');
    isPersisted = true;
    expect((await ctrl.check()).status).toBe('granted');
  });

  it('requests persistence once after first meaningful save, emits grant-rate telemetry, and allows manual retry', async () => {
    const events: Array<{ name: string; attrs?: Record<string, string | number | boolean> }> = [];
    const counts: string[] = [];
    let allowGrant = false;
    const persist = vi.fn(async () => allowGrant);
    const persisted = vi.fn(async () => false);
    const target = new EventTarget();
    const seenEvents: StoragePersistenceSnapshot[] = [];
    target.addEventListener(STORAGE_PERSISTENCE_CHANGE_EVENT, (ev) => {
      seenEvents.push((ev as CustomEvent<StoragePersistenceSnapshot>).detail);
    });

    const ctrl = createStoragePersistenceController({
      nav: { storage: { persisted, persist } },
      eventTarget: target,
      reportEvent: (name, attrs) => events.push({ name, attrs }),
      reportCount: (name) => counts.push(name),
    });

    // Concurrent + sequential auto calls only trigger navigator.storage.persist() once.
    const [r1, r2] = await Promise.all([ctrl.requestOnce('digging'), ctrl.requestOnce('building')]);
    const r3 = await ctrl.requestOnce('journal');
    expect(persist).toHaveBeenCalledTimes(1);
    expect(r1.status).toBe('denied');
    expect(r2.status).toBe('denied');
    expect(r3.status).toBe('denied');
    expect(counts).toEqual(['storage.persist.attempt', 'storage.persist.denied']);
    expect(events[0]).toEqual({
      name: 'storage.persist',
      attrs: { outcome: 'denied', granted: false, trigger: 'auto', reason: 'digging' },
    });

    // Manual button click in Options retries persist() cleanly.
    allowGrant = true;
    const manual = await ctrl.request('options', 'manual');
    expect(persist).toHaveBeenCalledTimes(2);
    expect(manual.status).toBe('granted');
    expect(manual.persisted).toBe(true);
    expect(counts).toEqual([
      'storage.persist.attempt',
      'storage.persist.denied',
      'storage.persist.attempt',
      'storage.persist.granted',
    ]);
    expect(events.at(-1)).toEqual({
      name: 'storage.persist',
      attrs: { outcome: 'granted', granted: true, trigger: 'manual', reason: 'options' },
    });
    expect(seenEvents.map((s) => s.status)).toEqual(['denied', 'granted']);
  });

  it('skips persist() and records already-granted when browser already persisted storage', async () => {
    const events: Array<{ name: string; attrs?: Record<string, string | number | boolean> }> = [];
    const counts: string[] = [];
    const persist = vi.fn(async () => true);
    const ctrl = createStoragePersistenceController({
      nav: { storage: { persisted: async () => true, persist } },
      reportEvent: (name, attrs) => events.push({ name, attrs }),
      reportCount: (name) => counts.push(name),
    });

    const snap = await ctrl.requestOnce('journal');
    expect(persist).not.toHaveBeenCalled();
    expect(snap.status).toBe('granted');
    expect(counts).toEqual(['storage.persist.already_granted']);
    expect(events[0]).toEqual({
      name: 'storage.persist',
      attrs: { outcome: 'already-granted', granted: true, trigger: 'auto', reason: 'journal' },
    });
  });

  it('triggers persistence only on meaningful real-storage writes from digging, building, and journal stores', async () => {
    const persist = vi.fn(async () => true);
    vi.stubGlobal('navigator', { storage: { persisted: async () => false, persist } });

    // 1. Digging empty flush does not request; non-empty OPFS dig flush triggers once.
    const files = new Map<string, string>();
    const fakeDir: DigOpfsDirectoryHandleLike = {
      async getDirectoryHandle() {
        return fakeDir;
      },
      async getFileHandle(name) {
        return {
          async getFile() {
            return {
              async text() {
                return files.get(name) ?? '';
              },
            };
          },
          async createWritable() {
            let buf = '';
            return {
              async write(data: string) {
                buf = data;
              },
              async close() {
                files.set(name, buf);
              },
            };
          },
        };
      },
    };
    const fakeOpfsRoot = async () => fakeDir;
    const rk = 'ring-test-persist-01' as RingKey;
    const digStore = createDiggingStore({
      debounceMs: 5,
      getOpfsRoot: fakeOpfsRoot,
      indexedDB: null,
    });
    digStore.save({ version: 1, ringKey: rk, updatedAtMs: 1, entries: [] });
    await digStore.flush();
    expect(persist).not.toHaveBeenCalled();

    digStore.save({
      version: 1,
      ringKey: rk,
      updatedAtMs: 2,
      entries: [
        {
          seq: 1,
          tick: 1,
          op: {
            kind: 'dig',
            centre: { ts0: 0, s: 10, u: 0, h: 0 },
            radiusM: 2,
            strength: 1,
          },
        },
      ],
    });
    await digStore.flush();
    digStore.dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect(persist).toHaveBeenCalledTimes(1);

    // 2. Building empty vs non-empty localStorage save.
    resetStoragePersistenceForTests();
    persist.mockClear();
    const kv = new Map<string, string>();
    const fakeStorage = {
      length: 0,
      clear: () => kv.clear(),
      key: () => null,
      getItem: (k: string) => kv.get(k) ?? null,
      removeItem: (k: string) => kv.delete(k),
      setItem: (k: string, v: string) => {
        kv.set(k, v);
      },
    } as Storage;
    const buildStore = createBrowserBuildingStore(fakeStorage);
    buildStore.save({ version: 1, ringKey: rk, parts: [] });
    expect(persist).not.toHaveBeenCalled();
    buildStore.save({
      version: 1,
      ringKey: rk,
      parts: [
        {
          id: 1,
          kind: 'alloy-strut',
          kindId: 0,
          pos: { ts0: 0, s: 4, u: 0, h: 0 },
          yawRad: 0,
          scaleX: 1,
          scaleY: 1,
          scaleZ: 1,
          enclosed: false,
          patina: 0,
          seed: 1,
          createdTick: 1,
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(persist).toHaveBeenCalledTimes(1);

    // 3. Journal province-only snapshot skips persist(); real survey/lap snapshot requests once.
    resetStoragePersistenceForTests();
    persist.mockClear();
    const journalOpfsRoot = {
      async getDirectoryHandle() {
        return fakeDir;
      },
    } as unknown as FileSystemDirectoryHandle;
    const jStore = await createFieldJournalStore({
      debounceMs: 5,
      forceBackend: 'opfs',
      opfsRoot: journalOpfsRoot,
    });
    const jLog = new FieldJournalLog(rk, 262_144);
    jLog.recordProvinceVisit(1, { ts0: 0, s: 0, u: 0, h: 10 }, 5);
    await jStore.save(rk, jLog.exportSnapshot());
    expect(persist).not.toHaveBeenCalled();

    jLog.recordEntry({ kind: 'survey', pos: { ts0: 0, s: 12, u: 0, h: 10 }, simTimeS: 10 });
    await jStore.save(rk, jLog.exportSnapshot());
    jStore.dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('mounts Options UI in both .aw-opt-grid and options-drawer dialogs, handles button ask & postcard event, and cleans up cleanly', async () => {
    expect(STORAGE_PERSISTENCE_CSS).not.toContain('!important');
    expect(STORAGE_PERSISTENCE_CSS).toContain('@media (forced-colors: active)');

    let grantedNow = false;
    const ctrl = createStoragePersistenceController({
      nav: {
        storage: {
          persisted: async () => grantedNow,
          persist: async () => {
            grantedNow = true;
            return true;
          },
        },
      },
    });

    const doc = makeStubDoc();
    const winTarget = new EventTarget();

    // Dialog 1: packages/ui Options (.aw-opt-grid)
    const gridDialog = doc.createElement('dialog') as unknown as Record<string, unknown> & {
      className: string;
      appendChild: (n: unknown) => unknown;
    };
    gridDialog.className = 'aw-opt-dialog';
    const grid = doc.createElement('div') as unknown as Record<string, unknown> & {
      className: string;
    };
    grid.className = 'aw-opt-grid';
    gridDialog.appendChild(grid);
    doc.body.appendChild(gridDialog);

    // Dialog 2: options-drawer (#aw-options-drawer-dialog with .aw-opt-status footer)
    const drawerDialog = doc.createElement('dialog') as unknown as Record<string, unknown> & {
      id: string;
      className: string;
      appendChild: (n: unknown) => unknown;
      children: Record<string, unknown>[];
    };
    drawerDialog.id = 'aw-options-drawer-dialog';
    drawerDialog.className = 'aw-opt-dialog';
    const drawerStatus = doc.createElement('div') as unknown as Record<string, unknown> & {
      className: string;
    };
    drawerStatus.className = 'aw-opt-status';
    drawerDialog.appendChild(drawerStatus);
    doc.body.appendChild(drawerDialog);

    const stop = attachStoragePersistenceOptions({ doc, win: winTarget, controller: ctrl });
    await new Promise((r) => setTimeout(r, 0));

    expect(doc.getElementById(STORAGE_PERSISTENCE_STYLE_ID)).not.toBeNull();
    const gridSections = (grid.querySelectorAll as (s: string) => unknown[])(
      '[data-opt-section="storage-persistence"]',
    );
    expect(gridSections).toHaveLength(1);
    const drawerSections = (drawerDialog.querySelectorAll as (s: string) => unknown[])(
      '[data-opt-section="storage-persistence"]',
    );
    expect(drawerSections).toHaveLength(1);
    // Placed right before .aw-opt-status inside options-drawer.
    expect(drawerDialog.children.at(-1)).toBe(drawerStatus);

    const askBtn = (
      drawerDialog.querySelector as (s: string) => {
        hidden: boolean;
        click: () => void;
      }
    )('[data-storage-persistence-ask]');
    expect(askBtn.hidden).toBe(false);
    askBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(askBtn.hidden).toBe(true);
    const statusEl = (
      grid.querySelector as (s: string) => { textContent: string; dataset: { tone?: string } }
    )('[data-storage-persistence-status]');
    expect(statusEl.dataset.tone).toBe('good');
    expect(statusEl.textContent).toBe(formatStoragePersistenceView(ctrl.getSnapshot()).statusText);

    // Postcard event fires auto persistence cleanly when not yet requested.
    const postcardPersist = vi.fn(async () => true);
    const postcardCtrl = createStoragePersistenceController({
      nav: { storage: { persisted: async () => false, persist: postcardPersist } },
    });
    const host2 = doc.createElement('div');
    const sec = mountStoragePersistenceSection({ doc, host: host2, controller: ctrl });
    stop();
    // Style stays mounted via refcount while sec is active, then cleans up on sec.stop().
    expect(doc.getElementById(STORAGE_PERSISTENCE_STYLE_ID)).not.toBeNull();
    sec.stop();
    expect(doc.getElementById(STORAGE_PERSISTENCE_STYLE_ID)).toBeNull();

    const stopPostcard = attachStoragePersistenceOptions({
      doc,
      win: winTarget,
      controller: postcardCtrl,
    });
    winTarget.dispatchEvent(new Event('arcward:postcard'));
    await new Promise((r) => setTimeout(r, 0));
    expect(postcardPersist).toHaveBeenCalledTimes(1);
    stopPostcard();
  });
});
