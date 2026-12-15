import type { ObsRecord } from '@arcward/core';
import { flushAll, initObs, type Sink, startHub, stopObs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppRingUpdate } from '../app.ts';
import { addressPath } from '../base-path.ts';
import { buildRing, CLASS_ATMOSPHERE_FLAG } from '../world.ts';
import {
  canSpaNavigateRing,
  installSpaPopstateSync,
  type NavigateRingOptions,
  navigateRingUrl,
  type SpaLocationLike,
  type SpaNavAppLike,
  type SpaNavOutcome,
  type SpaWindowLike,
} from './spa-ring-nav.ts';

function createMockHistory(initialUrl: string) {
  const entries: string[] = [initialUrl];
  let idx = 0;
  let stateValue: unknown = null;
  const calls: Array<{ op: 'push' | 'replace'; url: string }> = [];
  return {
    entries,
    calls,
    get index() {
      return idx;
    },
    get currentUrl() {
      return entries[idx] ?? initialUrl;
    },
    history: {
      get state() {
        return stateValue;
      },
      pushState(data: unknown, _unused: string, url?: string | URL | null) {
        stateValue = data;
        const next = String(url ?? '/');
        entries.splice(idx + 1, entries.length - idx - 1, next);
        idx = entries.length - 1;
        calls.push({ op: 'push', url: next });
      },
      replaceState(data: unknown, _unused: string, url?: string | URL | null) {
        stateValue = data;
        const next = String(url ?? '/');
        entries[idx] = next;
        calls.push({ op: 'replace', url: next });
      },
    },
    back(): string {
      if (idx > 0) idx -= 1;
      return entries[idx] ?? initialUrl;
    },
  };
}

function createHarness(initialPath = '/r/amber-hollow?t=0.42') {
  const origin = 'https://arcward.app';
  const hist = createMockHistory(initialPath);
  let href = `${origin}${initialPath}`;
  const assign = vi.fn((url: string | URL) => {
    href = new URL(String(url), origin).href;
  });
  const reload = vi.fn();
  const listeners = new Map<string, Set<() => void>>();

  const location: SpaLocationLike = {
    get href() {
      return href;
    },
    origin,
    get pathname() {
      return new URL(href).pathname;
    },
    get search() {
      return new URL(href).search;
    },
    get hash() {
      return new URL(href).hash;
    },
    assign,
    reload,
  };

  const win: SpaWindowLike & { dispatchPopstate(nextPath: string): void } = {
    location,
    history: hist.history,
    addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      if (typeof fn !== 'function') return;
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn as () => void);
    },
    removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      if (typeof fn !== 'function') return;
      listeners.get(type)?.delete(fn as () => void);
    },
    dispatchPopstate(nextPath: string) {
      href = new URL(nextPath, origin).href;
      for (const fn of [...(listeners.get('popstate') ?? [])]) fn();
    },
  };

  const initialSpec = buildRing('amber-hollow', {}).spec;
  const updates: AppRingUpdate[] = [];
  const app: SpaNavAppLike = {
    address: { ring: 'amber-hollow', overrides: {}, flags: [] },
    flags: [],
    spec: initialSpec,
    hub: {
      telemetry: false,
      ctx: {
        build: 'test',
        gen: initialSpec.gen,
        address: 'amber-hollow',
        quality: 'high',
        gpu: 'test',
        session: 'spa-test',
      },
      setContext: vi.fn(),
      addSink: vi.fn(),
      removeSink: vi.fn(),
      addPort: vi.fn(),
      setCrashReplayProvider: vi.fn(),
      flush: vi.fn(),
      stop: vi.fn(),
    },
    updateRing(next: AppRingUpdate) {
      updates.push(next);
      (app as { spec: typeof next.spec }).spec = next.spec;
      (app as { address: typeof next.address }).address = next.address;
      // Mirror app.ts:708 `safeReplaceState(hist, link(next.address))` cleanly!
      hist.history.replaceState(hist.history.state, '', addressPath(next.address));
    },
    readCurrentView: () => ({
      pos: { ts0: 0, s: 1200, u: 150, h: 120 },
      look: [0.4, -0.1],
      timeS: 4200,
      mode: 'fly',
    }),
  };

  return { app, win, hist, assign, reload, updates, listeners, setHref: (v: string) => (href = v) };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  stopObs();
});

describe('spa-ring-nav (#5377 Phase A.3)', () => {
  it('allows same-origin solo ring hops while gating topology/flags/shared/admin/cross-origin and unsafe schemes', () => {
    const baseLoc: SpaLocationLike = {
      href: 'https://arcward.app/r/amber-hollow?flags=ring-atlas,offline-cache&q=low&t=0.4',
    };
    expect(canSpaNavigateRing('/r/dawn-arc?flags=offline-cache,ring-atlas&q=low', baseLoc)).toBe(
      true,
    );
    expect(
      canSpaNavigateRing(
        'https://arcward.app/r/velvet-ridge?flags=ring-atlas,offline-cache&q=low&gen=canyon-rift-v1',
        baseLoc,
      ),
    ).toBe(true);

    // Runtime topology changes fall back to full reload instead of SPA swap.
    expect(canSpaNavigateRing('/r/dawn-arc?flags=ring-atlas&q=low', baseLoc)).toBe(false);
    expect(canSpaNavigateRing('/r/dawn-arc?flags=ring-atlas,offline-cache&q=high', baseLoc)).toBe(
      false,
    );
    expect(
      canSpaNavigateRing('/r/dawn-arc?flags=ring-atlas,offline-cache&q=low&telemetry=off', baseLoc),
    ).toBe(false);
    expect(
      canSpaNavigateRing('/r/dawn-arc?flags=ring-atlas,offline-cache&q=low&dev=1', baseLoc),
    ).toBe(false);
    expect(
      canSpaNavigateRing('/r/dawn-arc?flags=ring-atlas,offline-cache&q=low&mode=bench', baseLoc),
    ).toBe(false);

    // Shared /w/, /admin, /bench/, /_/, cross-origin, and unsafe schemes are never SPA-navigated.
    expect(canSpaNavigateRing('/w/dawn-arc?flags=ring-atlas,offline-cache&q=low', baseLoc)).toBe(
      false,
    );
    expect(canSpaNavigateRing('/admin?flags=ring-atlas,offline-cache&q=low', baseLoc)).toBe(false);
    expect(canSpaNavigateRing('/bench/phone/?flags=ring-atlas,offline-cache&q=low', baseLoc)).toBe(
      false,
    );
    expect(canSpaNavigateRing('/_/health?flags=ring-atlas,offline-cache&q=low', baseLoc)).toBe(
      false,
    );
    for (const publicPath of [
      '/changelog',
      '/changelog/',
      '/changelog.xml',
      '/changelog.json',
      '/benchmarks',
      '/benchmarks/',
      '/benchmarks/data.json',
      '/_/benchmarks/summary',
    ]) {
      expect(
        canSpaNavigateRing(`${publicPath}?flags=ring-atlas,offline-cache&q=low`, baseLoc),
        publicPath,
      ).toBe(false);
    }
    expect(
      canSpaNavigateRing(
        'https://other.example/r/dawn-arc?flags=ring-atlas,offline-cache&q=low',
        baseLoc,
      ),
    ).toBe(false);
    expect(canSpaNavigateRing('javascript:alert(1)', baseLoc)).toBe(false);
    expect(canSpaNavigateRing('//evil.example/r/dawn-arc', baseLoc)).toBe(false);
    expect(canSpaNavigateRing('/r/dawn-arc', { href: 'https://arcward.app/w/shared-ring' })).toBe(
      false,
    );
  });

  it('performs offline-safe SPA ring hops via pushState before updateRing in < 50 ms and emits nav.spa_ring_hop_ms', async () => {
    const origNav = globalThis.navigator;
    vi.stubGlobal('navigator', { ...origNav, onLine: false });

    const records: ObsRecord[] = [];
    initObs({ thread: 'main', dev: false });
    const sink: Sink = {
      name: 'spa-test',
      write(batch) {
        for (const r of batch) records.push(r);
      },
    };
    const hub = startHub({
      endpoint: '/_/obs',
      ctx: {
        build: 'test',
        gen: '1',
        address: 'amber-hollow',
        quality: 'high',
        gpu: 'test',
        session: 'spa-test',
      },
      ports: [],
      flushMs: 10_000,
      telemetry: false,
      observePage: false,
    });
    hub.addSink(sink);

    const h = createHarness('/r/amber-hollow?t=0.42');
    (h.app as { hub: typeof hub }).hub = hub;

    const opts: NavigateRingOptions = { app: h.app, win: h.win };
    const outcome: SpaNavOutcome = navigateRingUrl('/r/dawn-arc?t=0.25&gen=canyon-rift-v1', opts);
    expect(outcome).toBe('spa');
    expect(h.assign).not.toHaveBeenCalled();
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]?.address.ring).toBe('dawn-arc');
    expect(h.updates[0]?.spec.generator).toBe('canyon-rift-v1');
    // pushState MUST precede updateRing's replaceState so entry #0 (/r/amber-hollow?t=0.42) survives Back!
    expect(h.hist.calls.map((c) => c.op)).toEqual(['push', 'replace']);
    expect(h.hist.entries[0]).toBe('/r/amber-hollow?t=0.42');
    expect(h.hist.entries[1]).toContain('/r/dawn-arc');

    flushAll();
    const hopHist = records.find((r) => r.k === 'hist' && r.n === 'nav.spa_ring_hop_ms');
    expect(hopHist).toBeDefined();
    if (hopHist?.k === 'hist') {
      expect(hopHist.count).toBe(1);
    }

    const budget = await measureBudget(
      () => navigateRingUrl('/r/dawn-arc?t=0.35', { app: h.app, win: h.win }),
      { rounds: 8, warmups: 2 },
    );
    expect(budget.ms).toBeLessThan(50);
    expect(budget.normalisedMs).toBeLessThan(50);

    hub.stop();
  });

  it('rejects javascript: URLs and falls back cleanly to location.assign when flags/shared/admin/cross-origin apply', () => {
    const h = createHarness('/r/amber-hollow?flags=ring-atlas');

    expect(navigateRingUrl('javascript:alert(1)', { app: h.app, win: h.win })).toBe('rejected');
    expect(navigateRingUrl('data:text/html,boom', { app: h.app, win: h.win })).toBe('rejected');
    expect(h.assign).not.toHaveBeenCalled();
    expect(h.updates).toHaveLength(0);

    expect(navigateRingUrl('/r/dawn-arc?flags=world-lab', { app: h.app, win: h.win })).toBe(
      'reload',
    );
    expect(h.assign).toHaveBeenLastCalledWith('/r/dawn-arc?flags=world-lab');

    expect(navigateRingUrl('/w/dawn-arc?flags=ring-atlas', { app: h.app, win: h.win })).toBe(
      'reload',
    );
    expect(h.assign).toHaveBeenLastCalledWith('/w/dawn-arc?flags=ring-atlas');

    expect(navigateRingUrl('/admin', { app: h.app, win: h.win })).toBe('reload');
    expect(h.assign).toHaveBeenLastCalledWith('/admin');

    for (const publicPath of [
      '/changelog',
      '/changelog/',
      '/changelog.xml',
      '/changelog.json',
      '/benchmarks',
      '/benchmarks/',
      '/benchmarks/data.json',
      '/_/benchmarks/summary',
    ]) {
      expect(navigateRingUrl(publicPath, { app: h.app, win: h.win }), publicPath).toBe('reload');
      expect(h.assign, publicPath).toHaveBeenLastCalledWith(publicPath);
    }

    expect(navigateRingUrl('https://other.example/r/dawn-arc', { app: h.app, win: h.win })).toBe(
      'reload',
    );
    expect(h.assign).toHaveBeenLastCalledWith('https://other.example/r/dawn-arc');
    expect(h.updates).toHaveLength(0);
  });

  it('installs WeakSet-guarded popstate sync restoring prior ring without duplicate pushState and reloads on topology change', () => {
    const h = createHarness('/r/amber-hollow?t=0.42');
    const addSpy = vi.spyOn(h.win, 'addEventListener');
    const detach1 = installSpaPopstateSync(h.app, h.win);
    const detach2 = installSpaPopstateSync(h.app, h.win);
    // WeakSet-guarded idempotency: repeated install attaches only one listener.
    expect(addSpy).toHaveBeenCalledTimes(1);

    expect(navigateRingUrl('/r/solace-crest?t=0.7', { app: h.app, win: h.win })).toBe('spa');
    expect(h.hist.calls.map((c) => c.op)).toEqual(['push', 'replace']);

    // Simulate browser Back button popping to `/r/amber-hollow?t=0.42`.
    const popped = h.hist.back();
    h.win.dispatchPopstate(popped);
    expect(h.updates).toHaveLength(2);
    expect(h.updates[1]?.address.ring).toBe('amber-hollow');
    // Popstate must NOT emit another pushState!
    expect(h.hist.calls.filter((c) => c.op === 'push')).toHaveLength(1);
    expect(h.reload).not.toHaveBeenCalled();

    // Popping into a history URL with changed `?flags=` reloads instead of hot-swapping.
    h.win.dispatchPopstate('/r/amber-hollow?flags=world-lab');
    expect(h.reload).toHaveBeenCalledTimes(1);

    detach1();
    expect(h.listeners.get('popstate')?.size ?? 0).toBe(1);
    detach2();
    expect(h.listeners.get('popstate')?.size ?? 0).toBe(0);
  });

  it('preserves projected position & mode when keepView: true', () => {
    const h = createHarness('/r/amber-hollow');
    const res = navigateRingUrl('/r/dawn-arc?class=great', {
      app: h.app,
      win: h.win,
      keepView: true,
    });
    expect(res).toBe('spa');
    expect(h.updates[0]?.keepView).toBe(true);
    expect(h.updates[0]?.toClass).toBe('great');
    expect(h.updates[0]?.mode).toBe('fly');
    expect(h.updates[0]?.altM).toBe(120);
    expect(h.updates[0]?.look).toEqual([0.4, -0.1]);
  });

  it('preserves Vite BASE_URL prefix for solo SPA hops and reloads cleanly for /ring-world/w/ (#6210)', () => {
    vi.stubEnv('BASE_URL', '/ring-world/');

    const h = createHarness('/ring-world/r/amber-hollow?t=0.42');
    expect(navigateRingUrl('/ring-world/r/dawn-arc?t=0.25', { app: h.app, win: h.win })).toBe(
      'spa',
    );
    expect(h.assign).not.toHaveBeenCalled();
    expect(h.hist.entries[1]).toBe('/ring-world/r/dawn-arc?t=0.25');

    expect(navigateRingUrl('/ring-world/', { app: h.app, win: h.win })).toBe('spa');
    expect(h.hist.entries[2]).toMatch(/^\/ring-world\/r\//);

    expect(navigateRingUrl('/ring-world/w/dawn-arc', { app: h.app, win: h.win })).toBe('reload');
    expect(h.assign).toHaveBeenLastCalledWith('/ring-world/w/dawn-arc');

    vi.unstubAllEnvs();
  });

  it('forwards terrainVersion=2 into buildRing on SPA New World hops and bare / matching cold load (#6612)', () => {
    const h = createHarness(`/r/amber-hollow?flags=${CLASS_ATMOSPHERE_FLAG}`);
    (h.app as { flags: readonly string[] }).flags = [CLASS_ATMOSPHERE_FLAG];

    // 1. Explicit `?terrainVersion=2` SPA hop (e.g. "New world" via spa.ts) builds v2 spec directly.
    expect(
      navigateRingUrl(`/r/velvet-ridge?flags=${CLASS_ATMOSPHERE_FLAG}&terrainVersion=2`, {
        app: h.app,
        win: h.win,
      }),
    ).toBe('spa');
    expect(h.updates[0]?.spec).toEqual(
      buildRing('velvet-ridge', {}, { classAtmosphere: true, terrainVersion: 2 }).spec,
    );
    expect(h.updates[0]?.spec.terrainVersion).toBe(2);

    // 2. Bare `/` SPA hop defaults to `terrainVersion: 2` (matching cold-load `/` in app.ts)
    // and preserves `?terrainVersion=2` plus any hash fragment in pushed canonicalUrl.
    const fixedRand = () => 0.1234;
    expect(
      navigateRingUrl(`/?flags=${CLASS_ATMOSPHERE_FLAG}#overlook`, {
        app: h.app,
        win: h.win,
        random: fixedRand,
      }),
    ).toBe('spa');
    const bareUpdate = h.updates[1];
    expect(bareUpdate?.spec.terrainVersion).toBe(2);
    expect(bareUpdate?.spec).toEqual(
      buildRing(
        bareUpdate?.address.ring ?? '',
        { ringClass: 'small' },
        { classAtmosphere: true, terrainVersion: 2 },
      ).spec,
    );
    const barePush = h.hist.calls.filter((c) => c.op === 'push').at(-1)?.url;
    expect(barePush).toContain('terrainVersion=2');
    expect(barePush).toMatch(/#overlook$/);

    // 3. Explicit `?terrainVersion=1` overrides both bare `/` and `/r/<ring>` back to bit-exact v1.
    expect(
      navigateRingUrl(`/?flags=${CLASS_ATMOSPHERE_FLAG}&terrainVersion=1`, {
        app: h.app,
        win: h.win,
        random: fixedRand,
      }),
    ).toBe('spa');
    const bareV1Update = h.updates[2];
    expect(bareV1Update?.spec.terrainVersion).toBeUndefined();
    expect(bareV1Update?.spec).toEqual(
      buildRing(bareV1Update?.address.ring ?? '', { ringClass: 'small' }, { classAtmosphere: true })
        .spec,
    );
    const bareV1Push = h.hist.calls.filter((c) => c.op === 'push').at(-1)?.url;
    expect(bareV1Push).toContain('terrainVersion=1');

    expect(
      navigateRingUrl(`/r/dawn-arc?flags=${CLASS_ATMOSPHERE_FLAG}&terrainVersion=1`, {
        app: h.app,
        win: h.win,
      }),
    ).toBe('spa');
    expect(h.updates[3]?.spec.terrainVersion).toBeUndefined();
    expect(h.updates[3]?.spec).toEqual(buildRing('dawn-arc', {}, { classAtmosphere: true }).spec);

    // 4. Direct `/r/<ring>` without `terrainVersion` or invalid `?terrainVersion=9` stays v1,
    // while `/?terrainVersion=9` falls back to bare `/` v2 default.
    expect(
      navigateRingUrl(`/r/dawn-arc?flags=${CLASS_ATMOSPHERE_FLAG}`, {
        app: h.app,
        win: h.win,
      }),
    ).toBe('spa');
    expect(h.updates[4]?.spec.terrainVersion).toBeUndefined();

    expect(
      navigateRingUrl(`/r/dawn-arc?flags=${CLASS_ATMOSPHERE_FLAG}&terrainVersion=9`, {
        app: h.app,
        win: h.win,
      }),
    ).toBe('spa');
    expect(h.updates[5]?.spec.terrainVersion).toBeUndefined();

    expect(
      navigateRingUrl(`/?flags=${CLASS_ATMOSPHERE_FLAG}&terrainVersion=9`, {
        app: h.app,
        win: h.win,
        random: fixedRand,
      }),
    ).toBe('spa');
    expect(h.updates[6]?.spec.terrainVersion).toBe(2);
  });

  it('restores terrainVersion accurately across Back/Forward popstate hops (#6612)', () => {
    const h = createHarness('/r/amber-hollow?t=0.42');
    const detach = installSpaPopstateSync(h.app, h.win);

    expect(navigateRingUrl('/r/velvet-ridge?terrainVersion=2', { app: h.app, win: h.win })).toBe(
      'spa',
    );
    expect(h.updates[0]?.spec).toEqual(buildRing('velvet-ridge', {}, { terrainVersion: 2 }).spec);
    expect(h.updates[0]?.spec.terrainVersion).toBe(2);

    // Browser Back to v1 `/r/amber-hollow?t=0.42`.
    h.win.dispatchPopstate('/r/amber-hollow?t=0.42');
    expect(h.updates[1]?.spec).toEqual(buildRing('amber-hollow', {}).spec);
    expect(h.updates[1]?.spec.terrainVersion).toBeUndefined();

    // Browser Forward back to v2 `/r/velvet-ridge?terrainVersion=2`.
    h.win.dispatchPopstate('/r/velvet-ridge?terrainVersion=2');
    expect(h.updates[2]?.spec).toEqual(buildRing('velvet-ridge', {}, { terrainVersion: 2 }).spec);
    expect(h.updates[2]?.spec.terrainVersion).toBe(2);

    detach();
  });
});
