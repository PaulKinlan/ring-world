import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  attachOfflineCache,
  OFFLINE_CACHE_CSS,
  OFFLINE_CACHE_GLOBAL_KEY,
  shouldIgnoreOfflineCacheHotkey,
} from './boot.ts';
import {
  createOfflineCacheManager,
  discoverPrewarmUrls,
  isCacheableAssetUrl,
  MAX_OFFLINE_CACHE_META_BYTES,
  MAX_PREWARM_BATCH,
  OFFLINE_CACHE_BUDGET_BYTES,
  OFFLINE_CACHE_META_KEY,
  OFFLINE_CACHE_NAME,
  resolveCacheableAssetUrl,
} from './cache.ts';
import {
  clearResumeSpot,
  createResumeSessionTracker,
  extractPresetFromLocation,
  formatResumeAge,
  isMeaningfullyDifferentSpot,
  parseResumeSpot,
  RESUME_DEBOUNCE_MS,
  RESUME_STORAGE_KEY,
  type ResumeSpotSnapshot,
  readResumeSpot,
  type StorageLike,
  sanitizeResumePath,
  serializeResumeSpot,
  writeResumeSpot,
} from './session.ts';

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? (map.get(k) ?? null) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function createFakeCacheStorage(opts: { throwQuotaOnce?: boolean; throwOpen?: boolean } = {}) {
  const buckets = new Map<string, Map<string, Response>>();
  let quotaThrown = false;

  const makeCache = (store: Map<string, Response>): Cache =>
    ({
      async match(req: RequestInfo | URL) {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        const found = store.get(key);
        return found ? found.clone() : undefined;
      },
      async put(req: RequestInfo | URL, res: Response) {
        if (opts.throwQuotaOnce && !quotaThrown) {
          quotaThrown = true;
          const err = new Error('Storage quota exceeded');
          err.name = 'QuotaExceededError';
          throw err;
        }
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        store.set(key, res.clone());
      },
      async delete(req: RequestInfo | URL) {
        const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        return store.delete(key);
      },
      async keys() {
        return Array.from(store.keys()).map((url) => new Request(url));
      },
    }) as unknown as Cache;

  const api = {
    async open(name: string) {
      if (opts.throwOpen) throw new Error('SecurityError: CacheStorage disabled');
      let store = buckets.get(name);
      if (!store) {
        store = new Map<string, Response>();
        buckets.set(name, store);
      }
      return makeCache(store);
    },
    async delete(name: string) {
      return buckets.delete(name);
    },
    async has(name: string) {
      return buckets.has(name);
    },
    async keys() {
      return Array.from(buckets.keys());
    },
    async match() {
      return undefined;
    },
  } as unknown as CacheStorage;

  return { api, buckets };
}

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type: string;
  style: Record<string, string>;
  attrs: Map<string, string>;
  children: FakeEl[];
  parent: FakeEl | null;
  listeners: Map<string, Set<(ev: unknown) => void>>;
  focused: boolean;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  appendChild(child: FakeEl): FakeEl;
  remove(): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatch(type: string, ev?: Record<string, unknown>): void;
  focus(): void;
}

function createFakeDom(opts: { clean?: boolean; modalOpen?: boolean; links?: string[] } = {}) {
  const winListeners = new Map<string, Set<{ fn: (ev: unknown) => void; capture: boolean }>>();
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  let clean = Boolean(opts.clean);
  let modalOpen = Boolean(opts.modalOpen);
  const byId = new Map<string, FakeEl>();

  const makeEl = (tag: string): FakeEl => {
    const el: FakeEl = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      hidden: false,
      type: '',
      style: {},
      attrs: new Map(),
      children: [],
      parent: null,
      listeners: new Map(),
      focused: false,
      setAttribute(k, v) {
        this.attrs.set(k, v);
        if (k === 'id') {
          this.id = v;
          byId.set(v, this);
        }
      },
      getAttribute(k) {
        return this.attrs.get(k) ?? null;
      },
      appendChild(child) {
        child.parent = this;
        this.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      remove() {
        if (this.id) byId.delete(this.id);
        if (this.parent) {
          const idx = this.parent.children.indexOf(this);
          if (idx >= 0) this.parent.children.splice(idx, 1);
          this.parent = null;
        }
      },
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
        for (const fn of Array.from(this.listeners.get(type) ?? [])) fn(ev);
      },
      focus() {
        this.focused = true;
      },
    };
    return el;
  };

  const head = makeEl('head');
  const body = makeEl('body');

  const doc = {
    head,
    body,
    visibilityState: 'visible' as DocumentVisibilityState,
    documentElement: {
      classList: {
        contains: (cls: string) => cls === 'aw-clean' && clean,
      },
    },
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string) => {
      if (sel.includes('aw-clean')) return clean ? ({} as Element) : null;
      if (sel.includes('dialog')) return modalOpen ? ({} as Element) : null;
      return null;
    },
    querySelectorAll: (sel: string) => {
      if (sel.includes('link[')) {
        return (opts.links ?? []).map((href) => ({ getAttribute: () => href }));
      }
      return [];
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const win: Record<string, unknown> & {
    location: {
      origin: string;
      pathname: string;
      search: string;
      assign: ReturnType<typeof vi.fn>;
    };
    addEventListener: (type: string, fn: (ev: unknown) => void, capture?: boolean) => void;
    removeEventListener: (type: string, fn: (ev: unknown) => void, capture?: boolean) => void;
    dispatchKey: (ev: Partial<KeyboardEvent>) => { defaultPrevented: boolean; stopped: boolean };
    dispatchEvent: (type: string) => void;
  } = {
    location: {
      origin: 'https://arcward.app',
      pathname: '/r/dawn-arc',
      search: '?flags=offline-cache',
      assign: vi.fn(),
    },
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add({ fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      const set = winListeners.get(type);
      if (!set) return;
      for (const entry of Array.from(set)) {
        if (entry.fn === fn && entry.capture === Boolean(capture)) set.delete(entry);
      }
    },
    dispatchKey(partial: Partial<KeyboardEvent>) {
      let defaultPrevented = Boolean(partial.defaultPrevented);
      let stopped = false;
      const ev = {
        code: '',
        repeat: false,
        isComposing: false,
        keyCode: 0,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        target: null,
        composedPath: () => [],
        ...partial,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      };
      const all = Array.from(winListeners.get('keydown') ?? []);
      for (const l of all.filter((x) => x.capture)) {
        l.fn(ev);
        if (stopped) return { defaultPrevented, stopped };
      }
      for (const l of all.filter((x) => !x.capture)) {
        l.fn(ev);
        if (stopped) return { defaultPrevented, stopped };
      }
      return { defaultPrevented, stopped };
    },
    dispatchEvent(type: string) {
      for (const l of Array.from(winListeners.get(type) ?? [])) l.fn({ type });
    },
  };

  const findButtons = (root: FakeEl): FakeEl[] => {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (n.tagName === 'BUTTON') out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(root);
    return out;
  };

  return {
    win,
    doc,
    head,
    body,
    byId,
    setClean: (v: boolean) => {
      clean = v;
    },
    setModalOpen: (v: boolean) => {
      modalOpen = v;
    },
    setVisibility: (state: DocumentVisibilityState) => {
      doc.visibilityState = state;
      for (const fn of Array.from(docListeners.get('visibilitychange') ?? [])) fn({});
    },
    findButtons: () => findButtons(body),
    winListenerCount: (type: string) => winListeners.get(type)?.size ?? 0,
    docListenerCount: (type: string) => docListeners.get(type)?.size ?? 0,
  };
}

function createFakeApp(opts: { ringName?: string; s?: number; u?: number; h?: number } = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const viewHandlers = new Set<(m: Record<string, unknown>) => void>();
  const ringHandlers = new Set<(next: Record<string, unknown>) => void>();
  let livePos = { ts0: 0, s: opts.s ?? 0, u: opts.u ?? 0, h: opts.h ?? 10 };
  let liveLook: readonly [number, number] = [0.25, -0.1];
  let mode: 'walk' | 'fly' = 'walk';

  const app = {
    address: { ring: opts.ringName ?? 'dawn-arc' },
    spec: {
      name: opts.ringName ?? 'dawn-arc',
      ringClass: 'great',
      ends: 'rim',
      generator: 'ring-v1',
    },
    sim: {
      send(msg: Record<string, unknown>) {
        sent.push(msg);
      },
      on(type: string, fn: (m: Record<string, unknown>) => void) {
        if (type === 'view') {
          viewHandlers.add(fn);
          return () => viewHandlers.delete(fn);
        }
        return () => {};
      },
    },
    readLiveView: () => ({ tick: 1, pos: livePos, look: liveLook }),
    readCurrentView: () => ({ pos: livePos, look: liveLook, timeS: 100, mode }),
    onRingChange: (fn: (next: Record<string, unknown>) => void) => {
      ringHandlers.add(fn);
      return () => ringHandlers.delete(fn);
    },
  } as unknown as App;

  return {
    app,
    sent,
    emitView(
      pos: { ts0: number; s: number; u: number; h: number },
      look: [number, number],
      m: 'walk' | 'fly' = 'walk',
    ) {
      livePos = pos;
      liveLook = look;
      mode = m;
      for (const fn of Array.from(viewHandlers))
        fn({ type: 'view', pos, look, mode: m, timeS: 101 });
    },
    emitRing(ringName: string, ends: 'rim' | 'caps' = 'rim', generator = 'ring-v1') {
      for (const fn of Array.from(ringHandlers)) {
        fn({
          address: { ring: ringName },
          spec: { name: ringName, ringClass: 'great', ends, generator },
          spawn: { ts0: 0, s: 12, u: 4, h: 2 },
          look: [0, 0],
          mode: 'walk',
        });
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('offline-cache — allowlist, 32 MiB LRU eviction, quota fallback & telemetry', () => {
  it('enforces strict same-origin static-asset allowlist and rejects admin/api/shared-world/cross-origin URLs', () => {
    const origin = 'https://arcward.app';
    expect(OFFLINE_CACHE_NAME).toBe('arcward-immutable-v1');
    expect(OFFLINE_CACHE_BUDGET_BYTES).toBe(32 * 1024 * 1024);

    // Allowed static assets (including .ktx2 terrain surface textures shared with SW)
    expect(resolveCacheableAssetUrl('/assets/wire-Ab12Cd.js', origin)).toBe(
      'https://arcward.app/assets/wire-Ab12Cd.js',
    );
    expect(resolveCacheableAssetUrl('/models/flycycle.glb', origin)).toBe(
      'https://arcward.app/models/flycycle.glb',
    );
    expect(resolveCacheableAssetUrl('/assets/surfaces/1k/basalt-albedo.ktx2', origin)).toBe(
      'https://arcward.app/assets/surfaces/1k/basalt-albedo.ktx2',
    );
    expect(resolveCacheableAssetUrl('/surfaces/manifest.json', origin)).toBe(
      'https://arcward.app/surfaces/manifest.json',
    );
    expect(isCacheableAssetUrl('https://arcward.app/assets/style-9f8e.css', origin)).toBe(true);

    // Strictly blocked dynamic/sensitive/cross-origin routes
    expect(isCacheableAssetUrl('/admin', origin)).toBe(false);
    expect(isCacheableAssetUrl('/admin/api/errors.json', origin)).toBe(false);
    expect(isCacheableAssetUrl('/_/w/dawn-arc/edits', origin)).toBe(false);
    expect(isCacheableAssetUrl('/_/w/dawn-arc/presence', origin)).toBe(false);
    expect(isCacheableAssetUrl('/api/world.json', origin)).toBe(false);
    expect(isCacheableAssetUrl('/mcp', origin)).toBe(false);
    expect(isCacheableAssetUrl('/obs/ingest.json', origin)).toBe(false);
    expect(isCacheableAssetUrl('https://evil.example/assets/app.js', origin)).toBe(false);
    expect(isCacheableAssetUrl('javascript:alert(1)', origin)).toBe(false);
    expect(isCacheableAssetUrl('/assets/app.js?token=secret', origin)).toBe(false);
    expect(isCacheableAssetUrl('/r/dawn-arc', origin)).toBe(false);
  });

  it('enforces LRU byte-budget eviction, hit/miss/evict obs telemetry, oversize guard, and clear()', async () => {
    const countSpy = vi.spyOn(obs, 'count');
    const eventSpy = vi.spyOn(obs, 'event');
    const { api } = createFakeCacheStorage();
    const storage = createMemoryStorage();
    let clock = 1_000;

    const payloads: Record<string, ArrayBuffer> = {
      'https://arcward.app/models/a.glb': new ArrayBuffer(400),
      'https://arcward.app/models/b.glb': new ArrayBuffer(400),
      'https://arcward.app/models/c.glb': new ArrayBuffer(400),
      'https://arcward.app/models/huge.glb': new ArrayBuffer(2048),
    };
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = payloads[url];
      if (!body) return new Response('missing', { status: 404 });
      return new Response(body, {
        status: 200,
        headers: { 'content-length': String(body.byteLength) },
      });
    }) as unknown as typeof fetch;

    const mgr = createOfflineCacheManager({
      origin: 'https://arcward.app',
      budgetBytes: 1000,
      caches: api,
      fetchFn,
      storage,
      nowMs: () => (clock += 10),
    });

    // Miss -> cache a & b (800 B <= 1000 B).
    expect((await mgr.getOrFetch('/models/a.glb')).status).toBe('miss');
    expect((await mgr.getOrFetch('/models/b.glb')).status).toBe('miss');
    // Touch a so b becomes least-recently-used.
    expect((await mgr.getOrFetch('/models/a.glb')).status).toBe('hit');
    // Fetch c (400 B): projected 1200 B > 1000 B -> evicts b (LRU), keeps a + c (800 B).
    expect((await mgr.getOrFetch('/models/c.glb')).status).toBe('miss');
    expect(mgr.getStats().evictions).toBe(1);
    expect(mgr.getStats().totalBytes).toBe(800);
    expect(mgr.getStats().entryCount).toBe(2);

    // Oversize asset (> budgetBytes) bypasses cache without evicting existing entries.
    const huge = await mgr.getOrFetch('/models/huge.glb');
    expect(huge.status).toBe('bypass');
    expect(mgr.getStats().entryCount).toBe(2);

    // Disallowed route never touches network or cache.
    const disallowed = await mgr.getOrFetch('/_/w/dawn-arc/edits');
    expect(disallowed.status).toBe('disallowed');

    // Telemetry counts emitted.
    expect(countSpy).toHaveBeenCalledWith('offline_cache.hit', 1);
    expect(countSpy).toHaveBeenCalledWith('offline_cache.miss', 1);
    expect(countSpy).toHaveBeenCalledWith('offline_cache.evict', 1);
    expect(countSpy).toHaveBeenCalledWith('offline_cache.disallowed', 1);

    const cleared = await mgr.clear();
    expect(cleared).toEqual({ clearedEntries: 2, clearedBytes: 800 });
    expect(mgr.getStats().entryCount).toBe(0);
    expect(eventSpy).toHaveBeenCalledWith('offline_cache.cleared', {
      clearedEntries: 2,
      clearedBytes: 800,
    });
  });

  it('recovers cleanly from QuotaExceededError and unavailable CacheStorage (incognito/sandbox)', async () => {
    const fetchFn = vi.fn(
      async () => new Response(new Uint8Array(128), { status: 200 }),
    ) as unknown as typeof fetch;

    // 1. QuotaExceededError on put sheds cache and retries cleanly.
    const quotaStore = createFakeCacheStorage({ throwQuotaOnce: true });
    const quotaMgr = createOfflineCacheManager({
      origin: 'https://arcward.app',
      caches: quotaStore.api,
      fetchFn,
      storage: null,
    });
    const res = await quotaMgr.getOrFetch('/assets/app-123.js');
    expect(res.status).toBe('miss');
    expect(quotaMgr.getStats().quotaErrors).toBe(1);
    expect(quotaMgr.getStats().entryCount).toBe(1);

    // 2. Disabled / throwing CacheStorage degrades gracefully to bypass without throwing.
    const blockedStore = createFakeCacheStorage({ throwOpen: true });
    const blockedMgr = createOfflineCacheManager({
      origin: 'https://arcward.app',
      caches: blockedStore.api,
      fetchFn,
      storage: null,
    });
    const bypass = await blockedMgr.getOrFetch('/assets/app-123.js');
    expect(bypass.status).toBe('bypass');
    expect(bypass.response?.status).toBe(200);
    expect(blockedMgr.getStats().available).toBe(false);

    // 3. discoverPrewarmUrls deduplicates & filters DOM preload/script references cleanly.
    const dom = createFakeDom({
      links: ['/assets/a.js', '/assets/a.js', '/admin/secret.js', 'https://other.site/assets/b.js'],
    });
    const discovered = discoverPrewarmUrls(dom.doc as unknown as Document, 'https://arcward.app', [
      '/models/flycycle.glb',
    ]);
    expect(discovered).toEqual([
      'https://arcward.app/models/flycycle.glb',
      'https://arcward.app/assets/a.js',
    ]);

    // 4. Rejects SPA text/html fallback responses and clears SW manifests + legacy buckets on clear().
    const htmlStore = createFakeCacheStorage();
    await htmlStore.api.open('arcward-manifests-v1');
    await htmlStore.api.open('arcward-assets-v1');
    const htmlFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('.ktx2')) {
        return new Response(new Uint8Array(64), {
          status: 200,
          headers: { 'content-type': 'image/ktx2', 'content-length': '64' },
        });
      }
      return new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }) as unknown as typeof fetch;
    const swWiredMgr = createOfflineCacheManager({
      origin: 'https://arcward.app',
      caches: htmlStore.api,
      fetchFn: htmlFetch,
      storage: null,
    });
    const htmlRes = await swWiredMgr.getOrFetch('/assets/missing-chunk.js');
    expect(htmlRes.status).toBe('bypass');
    expect(swWiredMgr.getStats().entryCount).toBe(0);

    const ktxRes = await swWiredMgr.getOrFetch('/assets/surfaces/1k/basalt-albedo.ktx2');
    expect(ktxRes.status).toBe('miss');
    expect(swWiredMgr.getStats().entryCount).toBe(1);
    expect(htmlStore.buckets.has('arcward-immutable-v1')).toBe(true);

    await swWiredMgr.clear();
    expect(htmlStore.buckets.has('arcward-immutable-v1')).toBe(false);
    expect(htmlStore.buckets.has('arcward-manifests-v1')).toBe(false);
    expect(htmlStore.buckets.has('arcward-assets-v1')).toBe(false);
  });
});

describe('offline-cache — tab-discard & crash session saver (arcward.resume.v1)', () => {
  it('validates, sanitizes, and reads freshest snapshot across sessionStorage + localStorage', () => {
    expect(sanitizeResumePath('/r/dawn-arc?flags=offline-cache')).toBe(
      '/r/dawn-arc?flags=offline-cache',
    );
    expect(sanitizeResumePath('//evil.example/steal')).toBe('/');
    expect(sanitizeResumePath('javascript:alert(1)')).toBe('/');
    expect(sanitizeResumePath('/admin/api')).toBe('/');
    expect(
      extractPresetFromLocation('?preset=island-three-banded', 'oneill-banded-v1', 'caps'),
    ).toBe('island-three-banded');
    expect(formatResumeAge(100_000, 100_000 + 180_000)).toBe('3m ago');

    const older: ResumeSpotSnapshot = {
      v: 1,
      savedAtMs: 1_000,
      ringName: 'dawn-arc',
      ringClass: 'great',
      preset: null,
      ends: 'rim',
      path: '/r/dawn-arc',
      pos: { ts0: 2, s: 120.5, u: -40.25, h: 15 },
      look: [0.5, -0.1],
      mode: 'walk',
    };
    const newer: ResumeSpotSnapshot = {
      ...older,
      savedAtMs: 5_000,
      preset: 'rama',
      ends: 'caps',
      mode: 'fly',
    };

    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    sessionStore.setItem(RESUME_STORAGE_KEY, serializeResumeSpot(older));
    localStore.setItem(RESUME_STORAGE_KEY, serializeResumeSpot(newer));

    const picked = readResumeSpot(sessionStore, localStore);
    expect(picked?.savedAtMs).toBe(5_000);
    expect(picked?.preset).toBe('rama');
    expect(picked?.mode).toBe('fly');

    // Corrupt / NaN / wrong-version payloads safely parse to null.
    expect(parseResumeSpot('{bad json')).toBeNull();
    expect(parseResumeSpot(JSON.stringify({ ...older, v: 2 }))).toBeNull();
    expect(
      parseResumeSpot(JSON.stringify({ ...older, pos: { ts0: 0, s: 'NaN', u: 0, h: 0 } })),
    ).toBeNull();

    // Meaningful displacement check
    expect(
      isMeaningfullyDifferentSpot(older, {
        ringName: 'dawn-arc',
        preset: null,
        pos: { ts0: 2, s: 121, u: -40, h: 15 },
      }),
    ).toBe(false);
    expect(
      isMeaningfullyDifferentSpot(older, {
        ringName: 'dawn-arc',
        preset: null,
        pos: { ts0: 2, s: 150, u: -40, h: 15 },
      }),
    ).toBe(true);

    clearResumeSpot(sessionStore, localStore);
    expect(readResumeSpot(sessionStore, localStore)).toBeNull();
  });

  it('debounces saves at 1.5 s and flushes immediately on visibilitychange hidden & pagehide', () => {
    vi.useFakeTimers();
    const dom = createFakeDom();
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    let sCoord = 100;

    const tracker = createResumeSessionTracker({
      readSnapshot: () => ({
        v: 1,
        savedAtMs: Date.now(),
        ringName: 'dawn-arc',
        ringClass: 'great',
        preset: null,
        ends: 'rim',
        path: '/r/dawn-arc',
        pos: { ts0: 0, s: sCoord, u: 0, h: 12 },
        look: [0.1, 0],
        mode: 'walk',
      }),
      sessionStorage: sessionStore,
      localStorage: localStore,
      win: dom.win as unknown as Window,
      doc: dom.doc as unknown as Document,
    });

    tracker.scheduleSave();
    sCoord = 250;
    tracker.scheduleSave();
    expect(readResumeSpot(sessionStore, localStore)).toBeNull();

    vi.advanceTimersByTime(RESUME_DEBOUNCE_MS);
    expect(readResumeSpot(sessionStore, localStore)?.pos.s).toBe(250);

    // Immediate flush on visibilitychange -> hidden
    sCoord = 600;
    dom.setVisibility('hidden');
    expect(readResumeSpot(sessionStore, localStore)?.pos.s).toBe(600);

    // Immediate flush on pagehide
    sCoord = 900;
    dom.win.dispatchEvent('pagehide');
    expect(readResumeSpot(sessionStore, localStore)?.pos.s).toBe(900);

    tracker.stop();
    expect(dom.docListenerCount('visibilitychange')).toBe(0);
    expect(dom.winListenerCount('pagehide')).toBe(0);
  });
});

describe('offline-cache — boot HUD, Alt+Shift+Q guards, Escape close & Resume Last Spot', () => {
  it('enforces #5106 Alt+Shift+Q guards, resumes via sim teleport or safe navigate, and tears down cleanly on stop()', async () => {
    const dom = createFakeDom();
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    const { api } = createFakeCacheStorage();
    const fetchFn = vi.fn(
      async () => new Response(new Uint8Array(64), { status: 200 }),
    ) as unknown as typeof fetch;

    // Seed a saved spot from a prior discarded tab on the same ring (> 5 m away).
    writeResumeSpot(
      {
        v: 1,
        savedAtMs: 1_000,
        ringName: 'dawn-arc',
        ringClass: 'great',
        preset: null,
        ends: 'rim',
        path: '/r/dawn-arc?flags=offline-cache',
        pos: { ts0: 0, s: 420, u: -18, h: 35 },
        look: [1.1, -0.2],
        mode: 'fly',
      },
      sessionStore,
      localStore,
    );

    const harness = createFakeApp({ ringName: 'dawn-arc', s: 0, u: 0, h: 10 });
    const ctrl = attachOfflineCache(harness.app, {
      win: dom.win as unknown as Window & Record<string, unknown>,
      doc: dom.doc as unknown as Document,
      caches: api,
      fetchFn,
      sessionStorage: sessionStore,
      localStorage: localStore,
      autoPrewarm: false,
      extraPrewarmUrls: ['/models/flycycle.glb'],
      nowMs: () => 61_000,
    });

    expect(dom.win[OFFLINE_CACHE_GLOBAL_KEY]).toBe(ctrl);
    expect(dom.byId.has('aw-offline-cache-style')).toBe(true);
    expect(ctrl.open).toBe(false);

    // Hotkey guard matrix
    const baseKey = {
      code: 'KeyQ',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 81,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      target: null,
      composedPath: () => [],
    };
    expect(shouldIgnoreOfflineCacheHotkey(baseKey, dom.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreOfflineCacheHotkey({ ...baseKey, altKey: false }, dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreOfflineCacheHotkey({ ...baseKey, ctrlKey: true }, dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreOfflineCacheHotkey({ ...baseKey, repeat: true }, dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreOfflineCacheHotkey(
        { ...baseKey, isComposing: true },
        dom.doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreOfflineCacheHotkey(
        { ...baseKey, composedPath: () => [{ tagName: 'INPUT' } as unknown as EventTarget] },
        dom.doc as unknown as Document,
      ),
    ).toBe(true);

    dom.setClean(true);
    expect(shouldIgnoreOfflineCacheHotkey(baseKey, dom.doc as unknown as Document)).toBe(true);
    dom.setClean(false);

    dom.setModalOpen(true);
    expect(shouldIgnoreOfflineCacheHotkey(baseKey, dom.doc as unknown as Document)).toBe(true);
    dom.setModalOpen(false);

    // Alt+Shift+Q opens drawer; capture-phase Escape closes it cleanly.
    const openRes = dom.win.dispatchKey({ code: 'KeyQ', altKey: true, shiftKey: true });
    expect(openRes.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(true);

    const escRes = dom.win.dispatchKey({ code: 'Escape' });
    expect(escRes.defaultPrevented).toBe(true);
    expect(escRes.stopped).toBe(true);
    expect(ctrl.open).toBe(false);

    // Pre-warm & Clear Cache via controller work cleanly.
    const warm = await ctrl.prewarmNow();
    expect(warm.cached).toBe(1);
    expect(ctrl.getStats().entryCount).toBe(1);
    await ctrl.clearCache();
    expect(ctrl.getStats().entryCount).toBe(0);

    // Resume Last Spot on same ring sends setMode('fly') + teleport without reload!
    expect(ctrl.resumeLastSpot()).toBe(true);
    expect(harness.sent).toEqual([
      { v: 1, type: 'setMode', mode: 'fly' },
      { v: 1, type: 'teleport', pos: { ts0: 0, s: 420, u: -18, h: 35 }, look: [1.1, -0.2] },
    ]);

    // Stop tears down DOM, <style>, listeners, and window handle idempotently.
    ctrl.stop();
    ctrl.stop();
    expect(dom.body.children).toHaveLength(0);
    expect(dom.byId.has('aw-offline-cache-style')).toBe(false);
    expect(dom.win[OFFLINE_CACHE_GLOBAL_KEY]).toBeUndefined();
    expect(dom.winListenerCount('keydown')).toBe(0);
  });

  it('navigates cleanly via safe same-origin path when resuming a spot from a different ring/preset', () => {
    const dom = createFakeDom();
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();
    const onNavigate = vi.fn();

    writeResumeSpot(
      {
        v: 1,
        savedAtMs: 2_000,
        ringName: 'island-three-habitat',
        ringClass: 'orbital',
        preset: 'island-three-banded',
        ends: 'caps',
        path: '/r/island-three-habitat?flags=oneill-cylinder&preset=island-three-banded',
        pos: { ts0: 0, s: 88, u: 12, h: 5 },
        look: [0, 0],
        mode: 'walk',
      },
      sessionStore,
      localStore,
    );

    const harness = createFakeApp({ ringName: 'dawn-arc' });
    const ctrl = attachOfflineCache(harness.app, {
      win: dom.win as unknown as Window & Record<string, unknown>,
      doc: dom.doc as unknown as Document,
      caches: null,
      fetchFn: null,
      sessionStorage: sessionStore,
      localStorage: localStore,
      autoPrewarm: false,
      onNavigate,
    });

    expect(ctrl.resumeLastSpot()).toBe(true);
    expect(onNavigate).toHaveBeenCalledWith(
      '/r/island-three-habitat?flags=oneill-cylinder&preset=island-three-banded',
    );
    expect(harness.sent).toHaveLength(0);
    ctrl.stop();
  });

  it('preserves un-resumed prior spot when readLiveView starts null and first idle spawn view tick arrives', () => {
    vi.useFakeTimers();
    const dom = createFakeDom();
    const sessionStore = createMemoryStorage();
    const localStore = createMemoryStorage();

    writeResumeSpot(
      {
        v: 1,
        savedAtMs: 5_000,
        ringName: 'dawn-arc',
        ringClass: 'great',
        preset: null,
        ends: 'rim',
        path: '/r/dawn-arc?flags=offline-cache',
        pos: { ts0: 0, s: 750, u: -40, h: 22 },
        look: [0.8, -0.1],
        mode: 'walk',
      },
      sessionStore,
      localStore,
    );

    const viewHandlers = new Set<(m: Record<string, unknown>) => void>();
    const coldApp = {
      address: { ring: 'dawn-arc' },
      spec: { name: 'dawn-arc', ringClass: 'great', ends: 'rim', generator: 'ring-v1' },
      sim: {
        send: vi.fn(),
        on(type: string, fn: (m: Record<string, unknown>) => void) {
          if (type === 'view') {
            viewHandlers.add(fn);
            return () => viewHandlers.delete(fn);
          }
          return () => {};
        },
      },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachOfflineCache(coldApp, {
      win: dom.win as unknown as Window & Record<string, unknown>,
      doc: dom.doc as unknown as Document,
      caches: null,
      fetchFn: null,
      sessionStorage: sessionStore,
      localStorage: localStore,
      autoPrewarm: false,
      nowMs: () => 10_000,
    });

    // First idle view tick arrives at spawn (0, 0, 10): must seed baseline without clobbering saved spot!
    for (const fn of viewHandlers) {
      fn({
        type: 'view',
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        mode: 'walk',
        timeS: 1,
      });
    }
    vi.advanceTimersByTime(RESUME_DEBOUNCE_MS + 500);
    expect(readResumeSpot(sessionStore, localStore)?.pos.s).toBe(750);
    expect(ctrl.getResumeSpot()?.pos.s).toBe(750);

    // Once the explorer actually moves >= 2 m from spawn, debounced persistence resumes normally.
    for (const fn of viewHandlers) {
      fn({
        type: 'view',
        pos: { ts0: 0, s: 12, u: 0, h: 10 },
        look: [0.2, 0],
        mode: 'walk',
        timeS: 2,
      });
    }
    vi.advanceTimersByTime(RESUME_DEBOUNCE_MS + 100);
    expect(readResumeSpot(sessionStore, localStore)?.pos.s).toBe(12);

    ctrl.stop();
  });
});

describe('offline-cache Escape and modal/IME/clean hygiene', () => {
  const openHotkey = {
    code: 'KeyQ',
    defaultPrevented: false,
    repeat: false,
    isComposing: false,
    keyCode: 81,
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    target: null,
    composedPath: () => [],
  };

  function setupAttached(opts: { clean?: boolean; modalOpen?: boolean } = {}) {
    const dom = createFakeDom(opts);
    const { api } = createFakeCacheStorage();
    const fetchFn = vi.fn(
      async () => new Response(new Uint8Array(32), { status: 200 }),
    ) as unknown as typeof fetch;
    const harness = createFakeApp({ ringName: 'dawn-arc', s: 10, u: 2, h: 15 });
    const ctrl = attachOfflineCache(harness.app, {
      win: dom.win as unknown as Window & Record<string, unknown>,
      doc: dom.doc as unknown as Document,
      caches: api,
      fetchFn,
      sessionStorage: createMemoryStorage(),
      localStorage: createMemoryStorage(),
      autoPrewarm: false,
      nowMs: () => 10_000,
    });
    return { dom, ctrl };
  }

  it('does not steal Escape when the drawer is closed, and closes cleanly when open without blockers', () => {
    const { dom, ctrl } = setupAttached();
    expect(ctrl.open).toBe(false);

    const closedEsc = dom.win.dispatchKey({ code: 'Escape', keyCode: 27 });
    expect(closedEsc).toEqual({ defaultPrevented: false, stopped: false });
    expect(ctrl.open).toBe(false);

    const opened = dom.win.dispatchKey(openHotkey);
    expect(opened.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(true);

    const openEsc = dom.win.dispatchKey({ code: 'Escape', keyCode: 27 });
    expect(openEsc).toEqual({ defaultPrevented: true, stopped: true });
    expect(ctrl.open).toBe(false);
    ctrl.stop();
  });

  it('never hijacks Escape from open modals ([aria-modal]), IME composition, auto-repeat, editable focus, or Clean View', () => {
    const { dom, ctrl } = setupAttached();
    dom.win.dispatchKey(openHotkey);
    expect(ctrl.open).toBe(true);

    // IME composition (isComposing and keyCode === 229) & key repeat
    expect(dom.win.dispatchKey({ code: 'Escape', isComposing: true })).toEqual({
      defaultPrevented: false,
      stopped: false,
    });
    expect(dom.win.dispatchKey({ code: 'Escape', keyCode: 229 })).toEqual({
      defaultPrevented: false,
      stopped: false,
    });
    expect(dom.win.dispatchKey({ code: 'Escape', repeat: true })).toEqual({
      defaultPrevented: false,
      stopped: false,
    });
    expect(ctrl.open).toBe(true);

    // Editable target & doc.activeElement (e.g. open <select> dropdown or <input>)
    expect(
      dom.win.dispatchKey({
        code: 'Escape',
        target: { tagName: 'SELECT' } as unknown as EventTarget,
      }),
    ).toEqual({ defaultPrevented: false, stopped: false });
    (dom.doc as unknown as { activeElement?: unknown }).activeElement = { tagName: 'INPUT' };
    expect(dom.win.dispatchKey({ code: 'Escape' })).toEqual({
      defaultPrevented: false,
      stopped: false,
    });
    expect(shouldIgnoreOfflineCacheHotkey(openHotkey, dom.doc as unknown as Document)).toBe(true);
    (dom.doc as unknown as { activeElement?: unknown }).activeElement = null;
    expect(ctrl.open).toBe(true);

    // Open modal dialog without role="dialog" (bare [aria-modal="true"]:not([hidden]))
    let modalVisible = true;
    const origQuerySelector = dom.doc.querySelector.bind(dom.doc);
    vi.spyOn(dom.doc, 'querySelector').mockImplementation((sel: string) => {
      if (modalVisible && sel.includes('[aria-modal="true"]:not([hidden])')) {
        return {} as Element;
      }
      return origQuerySelector(sel);
    });
    expect(dom.win.dispatchKey({ code: 'Escape' })).toEqual({
      defaultPrevented: false,
      stopped: false,
    });
    expect(ctrl.open).toBe(true);
    modalVisible = false;

    // Clean View active via .aw-ui.aw-clean selector
    let cleanOverlay = true;
    vi.spyOn(dom.doc, 'querySelector').mockImplementation((sel: string) => {
      if (cleanOverlay && sel.includes('aw-clean')) return {} as Element;
      return origQuerySelector(sel);
    });
    expect(dom.win.dispatchKey({ code: 'Escape' })).toEqual({
      defaultPrevented: false,
      stopped: false,
    });
    expect(ctrl.open).toBe(true);
    cleanOverlay = false;

    // Unblocked Escape closes cleanly
    expect(dom.win.dispatchKey({ code: 'Escape' })).toEqual({
      defaultPrevented: true,
      stopped: true,
    });
    expect(ctrl.open).toBe(false);
    ctrl.stop();
  });

  it('hardens cache origin/limit/meta-cap/no-store/clock and resume own-property/control-char/NaN/tracker safety', async () => {
    // 1. Non-http(s) origin option falls back safely to https://arcward.app instead of failing silently.
    const { api } = createFakeCacheStorage();
    const fetchFn = vi.fn(
      async () =>
        new Response(new Uint8Array(64), {
          status: 200,
          headers: { 'Content-Length': '64', 'Cache-Control': 'public, max-age=3600' },
        }),
    ) as unknown as typeof fetch;
    const storage = createMemoryStorage();
    // Oversized localStorage meta ledger (> MAX_OFFLINE_CACHE_META_BYTES) is skipped before JSON.parse.
    storage.setItem(OFFLINE_CACHE_META_KEY, 'x'.repeat(MAX_OFFLINE_CACHE_META_BYTES + 10));
    const mgr = createOfflineCacheManager({
      origin: 'javascript:alert(1)',
      cacheName: '   ',
      caches: api,
      fetchFn,
      storage,
      nowMs: () => {
        throw new Error('clock boom');
      },
    });
    expect(mgr.getStats().entryCount).toBe(0);
    expect(mgr.resolveAllowedUrl('/assets/main.js')).toBe('https://arcward.app/assets/main.js');
    const fetched = await mgr.getOrFetch('/assets/main.js');
    expect(fetched.status).toBe('miss');
    expect(fetched.bytes).toBe(64);

    // 2. Cache-Control: no-store responses bypass Cache Storage.
    const noStoreFetch = vi.fn(
      async () =>
        new Response(new Uint8Array(32), {
          status: 200,
          headers: { 'Cache-Control': 'private, no-store' },
        }),
    ) as unknown as typeof fetch;
    const mgrNoStore = createOfflineCacheManager({
      origin: 'https://arcward.app',
      caches: api,
      fetchFn: noStoreFetch,
      storage: createMemoryStorage(),
    });
    const noStoreRes = await mgrNoStore.getOrFetch('/assets/fresh.js');
    expect(noStoreRes.status).toBe('bypass');

    // 3. discoverPrewarmUrls guards NaN limit (defaults cleanly instead of unbounded) & prewarm caps batch.
    const manyUrls = Array.from({ length: 80 }, (_, i) => `/assets/chunk-${i}.js`);
    expect(discoverPrewarmUrls(null, 'https://arcward.app', manyUrls, Number.NaN)).toHaveLength(24);
    const prewarmRes = await mgrNoStore.prewarm(manyUrls);
    expect(prewarmRes.attempted).toBe(MAX_PREWARM_BATCH);
    expect(await mgrNoStore.prewarm(null as unknown as readonly string[])).toEqual({
      attempted: 0,
      cached: 0,
      hits: 0,
      skipped: 0,
    });

    // 4. Resume spot rejects control chars in ringName/ringClass and array pos; serializeResumeSpot guards NaN.
    expect(
      parseResumeSpot(
        JSON.stringify({
          v: 1,
          savedAtMs: 1_000,
          ringName: 'dawn\r\narc',
          ringClass: 'great',
          preset: null,
          ends: 'rim',
          path: '/r/dawn-arc',
          pos: { ts0: 0, s: 1, u: 2, h: 3 },
          look: [0, 0],
          mode: 'walk',
        }),
      ),
    ).toBeNull();
    expect(
      parseResumeSpot(
        JSON.stringify({
          v: 1,
          savedAtMs: 1_000,
          ringName: 'dawn-arc',
          ringClass: 'great',
          preset: null,
          ends: 'rim',
          path: '/r/dawn-arc',
          pos: [0, 1, 2, 3],
          look: [0, 0],
          mode: 'walk',
        }),
      ),
    ).toBeNull();

    const encodedNan = serializeResumeSpot({
      v: 1,
      savedAtMs: Number.NaN,
      ringName: 'dawn-arc',
      ringClass: 'great',
      preset: null,
      ends: 'rim',
      path: '/r/dawn-arc',
      pos: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: 0, h: Number.NaN },
      look: [Number.NaN, Number.NEGATIVE_INFINITY],
      mode: 'walk',
    });
    const reparsed = parseResumeSpot(encodedNan);
    expect(reparsed).not.toBeNull();
    expect(reparsed?.pos).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
    expect(reparsed?.look).toEqual([0, 0]);

    // 5. formatResumeAge guards NaN (never returns "NaNd ago") & isMeaningfullyDifferentSpot guards NaN minDisplacementM.
    expect(formatResumeAge(Number.NaN, 10_000)).toBe('just now');
    expect(formatResumeAge(1_000, Number.NaN)).toBe('just now');
    expect(
      isMeaningfullyDifferentSpot(
        reparsed as ResumeSpotSnapshot,
        { ringName: 'dawn-arc', preset: null, pos: { ts0: 0, s: 1, u: 0, h: 0 } },
        Number.NaN,
      ),
    ).toBe(false);

    // 6. createResumeSessionTracker isolates throwing readSnapshot, onSaved, and event listeners.
    const tracker = createResumeSessionTracker({
      readSnapshot: () => {
        throw new Error('read boom');
      },
      onSaved: () => {
        throw new Error('onSaved boom');
      },
      sessionStorage: createMemoryStorage(),
      localStorage: createMemoryStorage(),
      doc: {
        addEventListener() {
          throw new Error('doc add boom');
        },
        removeEventListener() {
          throw new Error('doc remove boom');
        },
      },
      win: {
        addEventListener() {
          throw new Error('win add boom');
        },
        removeEventListener() {
          throw new Error('win remove boom');
        },
      },
    });
    expect(tracker.flushNow()).toBeNull();
    expect(() => tracker.stop()).not.toThrow();
  });

  it('blocks percent-encoded traversal, redirects, stale post-clear writes, C1 controls, and multi-doc style leaks', async () => {
    // 1. Percent-encoded traversal, backslashes, null bytes, C0/C1 controls, and non-http origin rejected.
    expect(isCacheableAssetUrl('/assets/%2e%2e/admin/secret.json', 'https://arcward.app')).toBe(
      false,
    );
    expect(isCacheableAssetUrl('/assets/sub%2f..%2fapi.json', 'https://arcward.app')).toBe(false);
    expect(isCacheableAssetUrl('/assets/a%5cb.js', 'https://arcward.app')).toBe(false);
    expect(isCacheableAssetUrl('/assets/a%00.js', 'https://arcward.app')).toBe(false);
    expect(isCacheableAssetUrl('/assets/a\r\n.js', 'https://arcward.app')).toBe(false);
    expect(isCacheableAssetUrl('/assets/a\u0085.js', 'https://arcward.app')).toBe(false);
    expect(isCacheableAssetUrl('/assets/main.js', 'javascript:alert(1)')).toBe(false);
    expect(
      discoverPrewarmUrls(null, 'https://arcward.app', null as unknown as readonly string[]),
    ).toEqual([]);

    // 2. Redirect to cross-origin or disallowed path is never cached; clear() invalidates in-flight fetches; prewarm cancels unconsumed bodies.
    const { api } = createFakeCacheStorage();
    let resolveInFlight!: (res: Response) => void;
    const cancelSpy = vi.fn(async () => {});
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/assets/redirect.js')) {
        const res = new Response(new Uint8Array(16), { status: 200 });
        Object.defineProperty(res, 'url', { value: 'https://evil.example/assets/steal.js' });
        return res;
      }
      if (url.endsWith('/assets/slow.js')) {
        return new Promise<Response>((resolve) => {
          resolveInFlight = resolve;
        });
      }
      const res = new Response(new Uint8Array(16), {
        status: 200,
        headers: { 'content-length': '16' },
      });
      Object.defineProperty(res, 'body', { value: { cancel: cancelSpy } });
      return res;
    }) as unknown as typeof fetch;

    const mgr = createOfflineCacheManager({
      origin: 'https://arcward.app',
      caches: api,
      fetchFn,
      storage: null,
    });
    const redirected = await mgr.getOrFetch('/assets/redirect.js');
    expect(redirected.status).toBe('bypass');
    expect(mgr.getStats().entryCount).toBe(0);

    // Clear mid-fetch: slow response must not repopulate cleared cache.
    const slowPromise = mgr.getOrFetch('/assets/slow.js');
    await Promise.resolve();
    await Promise.resolve();
    await mgr.clear();
    resolveInFlight(new Response(new Uint8Array(32), { status: 200 }));
    const slowResult = await slowPromise;
    expect(slowResult.status).toBe('bypass');
    expect(mgr.getStats().entryCount).toBe(0);

    // Prewarm cancels unconsumed Response body stream.
    const prewarmRes = await mgr.prewarm(['/assets/stream.js']);
    expect(prewarmRes.cached).toBe(1);
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    // Null/array opts do not crash manager or tracker.
    expect(() =>
      createOfflineCacheManager(null as unknown as Parameters<typeof createOfflineCacheManager>[0]),
    ).not.toThrow();
    const badTimerTracker = createResumeSessionTracker({
      readSnapshot: () => null,
      debounceMs: 1e15,
      setTimeoutFn: () => 42 as unknown as ReturnType<typeof setTimeout>,
      clearTimeoutFn: () => {
        throw new Error('clearTimer boom');
      },
      sessionStorage: null,
      localStorage: null,
      win: null,
      doc: null,
    });
    badTimerTracker.scheduleSave();
    expect(() => badTimerTracker.stop()).not.toThrow();

    // 3. sanitizeResumePath rejects /admin?q=1, /r/../admin, /api/x, and C1 control chars.
    expect(sanitizeResumePath('/admin?tab=errors')).toBe('/');
    expect(sanitizeResumePath('/admin#top')).toBe('/');
    expect(sanitizeResumePath('/r/../admin/users')).toBe('/');
    expect(sanitizeResumePath('/api/secret')).toBe('/');
    expect(sanitizeResumePath('/r/dawn\u0085arc')).toBe('/');

    // Sparse look array rejected by parseResumeSpot; 1e307 overflow & nullish snapshot handled in serializeResumeSpot.
    const sparseLookRaw =
      '{"v":1,"savedAtMs":1000,"ringName":"dawn-arc","ringClass":"great","preset":null,"ends":"rim","path":"/r/dawn-arc","pos":{"ts0":0,"s":1,"u":2,"h":3},"look":[null,null],"mode":"walk"}';
    expect(parseResumeSpot(sparseLookRaw)).toBeNull();
    const bigSerialized = serializeResumeSpot({
      v: 1,
      savedAtMs: 2_000,
      ringName: 'dawn\u0085arc',
      ringClass: 'great',
      preset: null,
      ends: 'rim',
      path: '/r/dawn-arc',
      pos: { ts0: -0, s: 1e307, u: -0, h: 5 },
      look: [-0, 0],
      mode: 'walk',
    });
    const bigParsed = parseResumeSpot(bigSerialized);
    expect(bigParsed?.ringName).toBe('dawnarc');
    expect(bigParsed?.pos.s).toBe(1e307);
    expect(Object.is(bigParsed?.pos.ts0, 0)).toBe(true);
    expect(Object.is(bigParsed?.pos.u, 0)).toBe(true);
    expect(isMeaningfullyDifferentSpot(null as unknown as ResumeSpotSnapshot, null)).toBe(false);

    // 4. OFFLINE_CACHE_CSS includes all 5 Clean View selectors, 100dvw clamp, forced-colors, and zero !important.
    expect(OFFLINE_CACHE_CSS).toContain('html.aw-clean .aw-oc-host');
    expect(OFFLINE_CACHE_CSS).toContain('body.aw-clean .aw-oc-host');
    expect(OFFLINE_CACHE_CSS).toContain('.aw-ui.aw-clean .aw-oc-host');
    expect(OFFLINE_CACHE_CSS).toContain('.aw-clean .aw-oc-host');
    expect(OFFLINE_CACHE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-oc-host');
    expect(OFFLINE_CACHE_CSS).toContain('100dvw');
    expect(OFFLINE_CACHE_CSS).toContain('forced-color-adjust:auto');
    expect(OFFLINE_CACHE_CSS).not.toContain('!important');

    // 5. Per-document WeakMap style ref-counting isolates two independent documents cleanly.
    const domA = createFakeDom();
    const domB = createFakeDom();
    const appA = createFakeApp({ ringName: 'doc-a' });
    const appB = createFakeApp({ ringName: 'doc-b' });
    const ctrlA = attachOfflineCache(appA.app, {
      win: domA.win as unknown as Window & Record<string, unknown>,
      doc: domA.doc as unknown as Document,
      caches: null,
      fetchFn: null,
      sessionStorage: null,
      localStorage: null,
      autoPrewarm: false,
    });
    const ctrlB = attachOfflineCache(appB.app, {
      win: domB.win as unknown as Window & Record<string, unknown>,
      doc: domB.doc as unknown as Document,
      caches: null,
      fetchFn: null,
      sessionStorage: null,
      localStorage: null,
      autoPrewarm: false,
    });
    expect(domA.byId.has('aw-offline-cache-style')).toBe(true);
    expect(domB.byId.has('aw-offline-cache-style')).toBe(true);
    // Stopping ctrlA removes docA's style immediately without being held hostage by docB!
    ctrlA.stop();
    expect(domA.byId.has('aw-offline-cache-style')).toBe(false);
    expect(domB.byId.has('aw-offline-cache-style')).toBe(true);
    ctrlB.stop();
    expect(domB.byId.has('aw-offline-cache-style')).toBe(false);
  });

  it('isolates the 32 MiB prewarm slice inside arcward-immutable-v1 without evicting SW Tier-1 chunks (#5377 Phase A.2)', async () => {
    const { api, buckets } = createFakeCacheStorage();
    const bucket = await api.open('arcward-immutable-v1');
    // Seed SW Tier-1 chunks/models exceeding prewarm budgetBytes (1000 B here) directly into bucket.
    await bucket.put(
      'https://arcward.app/assets/sw-runtime-chunk-1.js',
      new Response(new Uint8Array(900), { status: 200, headers: { 'content-length': '900' } }),
    );
    await bucket.put(
      'https://arcward.app/assets/sw-runtime-chunk-2.wasm',
      new Response(new Uint8Array(900), { status: 200, headers: { 'content-length': '900' } }),
    );

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return new Response(new Uint8Array(400), {
        status: 200,
        headers: { 'content-length': '400', 'x-url': u },
      });
    }) as unknown as typeof fetch;

    const mgr = createOfflineCacheManager({
      origin: 'https://arcward.app',
      budgetBytes: 1000,
      caches: api,
      fetchFn,
      storage: null,
    });

    // sync() inspects SW Tier-1 chunks (entryCount = 2) without adopting them into the 32 MiB prewarm eviction ledger!
    const afterSync = await mgr.sync();
    expect(afterSync.entryCount).toBe(2);
    expect(afterSync.totalBytes).toBe(0);
    expect(afterSync.evictions).toBe(0);
    expect(
      buckets.get('arcward-immutable-v1')?.has('https://arcward.app/assets/sw-runtime-chunk-1.js'),
    ).toBe(true);
    expect(
      buckets
        .get('arcward-immutable-v1')
        ?.has('https://arcward.app/assets/sw-runtime-chunk-2.wasm'),
    ).toBe(true);

    // Fetching an SW-cached asset hits CacheStorage without invading the prewarm byte budget.
    const swHit = await mgr.getOrFetch('/assets/sw-runtime-chunk-1.js');
    expect(swHit.status).toBe('hit');
    expect(mgr.getStats().entryCount).toBe(2);
    expect(mgr.getStats().totalBytes).toBe(0);

    // Prewarming 3 x 400 B assets evicts only prewarm-managed /models/a.glb, never SW chunks!
    await mgr.prewarm(['/models/a.glb', '/models/b.glb', '/models/c.glb']);
    expect(mgr.getStats().evictions).toBe(1);
    expect(mgr.getStats().totalBytes).toBe(800);
    expect(mgr.getStats().entryCount).toBe(4);
    const liveKeys = buckets.get('arcward-immutable-v1');
    expect(liveKeys?.has('https://arcward.app/models/a.glb')).toBe(false);
    expect(liveKeys?.has('https://arcward.app/models/b.glb')).toBe(true);
    expect(liveKeys?.has('https://arcward.app/models/c.glb')).toBe(true);
    expect(liveKeys?.has('https://arcward.app/assets/sw-runtime-chunk-1.js')).toBe(true);
    expect(liveKeys?.has('https://arcward.app/assets/sw-runtime-chunk-2.wasm')).toBe(true);
  });
});
