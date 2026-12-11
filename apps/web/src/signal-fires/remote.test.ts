// Unit + multi-client integration tests for shared signal fires (`apps/web/src/signal-fires/`,
// task #4927, design 52). Covers strict `/w/` detection, zero network activity outside shared
// worlds, model merge/dedup without polluting localStorage, strict `{ pos }` wire format, and
// two-browser synchronization.
import type { RingPos } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { ringSpecFromName } from '../world.ts';
import { attachSignalFires } from './boot.ts';
import { type FireStorage, type RenderFire, SignalFiresModel } from './model.ts';
import {
  createSharedSignalFiresClient,
  detectSharedSignalFiresWorld,
  type FetchLike,
} from './remote.ts';

const T0 = 1_797_000_000;

function memoryStorage(): FireStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeFakeDoc(store: Map<string, unknown> = new Map()) {
  const elements: unknown[] = [];
  const createEl = (tag: string): Record<string, unknown> => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<() => void>>();
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      open: false,
      disabled: false,
      hidden: false,
      dataset: {} as Record<string, string>,
      children: [] as unknown[],
      classList: {
        add() {},
        remove() {},
        contains: () => false,
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener: (ev: string, fn: () => void) => {
        const list = listeners.get(ev) ?? [];
        list.push(fn);
        listeners.set(ev, list);
      },
      click: () => {
        for (const fn of listeners.get('click') ?? []) fn();
      },
      append: (...nodes: unknown[]) => {
        (el.children as unknown[]).push(...nodes);
      },
      appendChild: (node: unknown) => {
        (el.children as unknown[]).push(node);
        return node;
      },
      replaceChildren: (...nodes: unknown[]) => {
        el.children = [...nodes];
      },
      remove: () => {},
      querySelector: (sel: string): unknown => findInTree(el, sel),
      querySelectorAll: (sel: string): unknown[] => findAllInTree(el, sel),
    };
    elements.push(el);
    return el;
  };
  const findAllInTree = (root: Record<string, unknown>, sel: string): unknown[] => {
    const matches: unknown[] = [];
    const visit = (node: Record<string, unknown>) => {
      const ds = (node.dataset ?? {}) as Record<string, string>;
      if (
        (sel.startsWith('[data-action="') && `[data-action="${ds.action ?? ''}"]` === sel) ||
        (sel === '[role="status"]' &&
          typeof node.getAttribute === 'function' &&
          (node.getAttribute as (k: string) => string | null)('role') === 'status') ||
        (sel === 'li' && node.tagName === 'LI') ||
        (sel === `.${String(node.className ?? '').split(' ')[0]}` && node.className)
      ) {
        matches.push(node);
      }
      for (const child of (node.children as Record<string, unknown>[]) ?? []) {
        if (child && typeof child === 'object') visit(child);
      }
    };
    visit(root);
    return matches;
  };
  const findInTree = (root: Record<string, unknown>, sel: string): unknown =>
    findAllInTree(root, sel)[0] ?? null;

  const head = createEl('head');
  const body = createEl('body');
  return {
    defaultView: {
      location: { pathname: '/w/amber-hollow' },
      matchMedia: () => ({ matches: false }),
    },
    head,
    body,
    createElement: createEl,
    getElementById: (id: string) => {
      if (store.has(id)) return store.get(id);
      return null;
    },
    querySelector: (sel: string) => findInTree(body, sel),
    querySelectorAll: (sel: string) => findAllInTree(body, sel),
  } as unknown as Document;
}

function createSharedMockCollector(nowRef: { now: number }) {
  const firesByRing = new Map<
    string,
    Array<{
      id: string;
      pos: RingPos;
      author: string;
      litAtS: number;
      burnsOutAtS: number;
    }>
  >();
  let seq = 0;

  const fetchImpl: FetchLike = async (input, init) => {
    const url = new URL(input, 'https://arcward.test');
    const matchFeed = /^\/r\/([^/]+)\/fires\/([^/]+)\/feed$/.exec(url.pathname);
    if (matchFeed && init?.method === 'POST') {
      const key = decodeURIComponent(matchFeed[1] ?? '');
      const fireId = decodeURIComponent(matchFeed[2] ?? '');
      const raw = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      if (Object.keys(raw).length > 0) {
        return new Response(JSON.stringify({ ok: false, code: 'invalid_input' }), { status: 400 });
      }
      const list = firesByRing.get(key) ?? [];
      const found = list.find((f) => f.id === fireId);
      if (!found || found.burnsOutAtS <= nowRef.now) {
        return new Response(JSON.stringify({ ok: false, code: 'unknown-fire', error: 'missing' }), {
          status: 404,
        });
      }
      found.burnsOutAtS = Math.min(nowRef.now + 24 * 3600, found.burnsOutAtS + 12 * 3600);
      return new Response(
        JSON.stringify({
          ok: true,
          fire: {
            id: found.id,
            pos: found.pos,
            litAtS: found.litAtS,
            burnsOutAtS: found.burnsOutAtS,
          },
        }),
        { status: 200 },
      );
    }

    const matchCollection = /^\/r\/([^/]+)\/fires$/.exec(url.pathname);
    if (matchCollection) {
      const key = decodeURIComponent(matchCollection[1] ?? '');
      if (!init?.method || init.method === 'GET') {
        const list = (firesByRing.get(key) ?? [])
          .filter((f) => f.burnsOutAtS > nowRef.now)
          .map((f) => ({
            id: f.id,
            pos: f.pos,
            litAtS: f.litAtS,
            burnsOutAtS: f.burnsOutAtS,
          }));
        return new Response(
          JSON.stringify({ ok: true, ringKey: key, serverTimeS: nowRef.now, fires: list }),
          { status: 200 },
        );
      }
      if (init.method === 'POST') {
        const raw = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        if (
          Object.keys(raw).length !== 1 ||
          !Object.hasOwn(raw, 'pos') ||
          typeof raw.pos !== 'object' ||
          raw.pos === null
        ) {
          return new Response(JSON.stringify({ ok: false, code: 'invalid_input' }), {
            status: 400,
          });
        }
        const author = 'cookie-player';
        const pos = raw.pos as RingPos;
        const list = (firesByRing.get(key) ?? []).filter((f) => f.burnsOutAtS > nowRef.now);
        const activeByAuthor = list.filter((f) => f.author === author).length;
        if (activeByAuthor >= 3) {
          return new Response(
            JSON.stringify({ ok: false, code: 'limit', error: 'three fires already burning' }),
            { status: 409 },
          );
        }
        seq += 1;
        const created = {
          id: `srv-${seq}`,
          pos,
          author,
          litAtS: nowRef.now,
          burnsOutAtS: nowRef.now + 12 * 3600,
        };
        list.push(created);
        firesByRing.set(key, list);
        return new Response(
          JSON.stringify({
            ok: true,
            fire: {
              id: created.id,
              pos: created.pos,
              litAtS: created.litAtS,
              burnsOutAtS: created.burnsOutAtS,
            },
          }),
          { status: 201 },
        );
      }
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  };

  return { fetchImpl, firesByRing };
}

describe('shared signal fires client & model merge (#4927)', () => {
  it('enforces strict /w/ vs /r/ detection and performs zero network fetches outside shared mode', async () => {
    expect(detectSharedSignalFiresWorld(undefined, '/')).toBe(false);
    expect(detectSharedSignalFiresWorld(undefined, '/r/amber-hollow')).toBe(false);
    expect(detectSharedSignalFiresWorld(undefined, '/w/amber-hollow')).toBe(true);
    expect(detectSharedSignalFiresWorld({ route: { kind: 'shared' } }, '/r/amber-hollow')).toBe(
      true,
    );
    expect(detectSharedSignalFiresWorld({ route: { kind: 'untouched' } }, '/w/amber-hollow')).toBe(
      false,
    );

    const fetchSpy = vi.fn<FetchLike>();
    const client = createSharedSignalFiresClient({ isShared: false, fetchImpl: fetchSpy });
    client.setRing('amber-hollow');
    expect(await client.pollNow()).toBe(false);
    expect((await client.light('amber-hollow', { ts0: 0, s: 0, u: 0, h: 100 })).ok).toBe(false);
    expect((await client.feed('amber-hollow', 'f1')).ok).toBe(false);
    client.stop();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('merges local and shared fires into rows & renderLists, deduplicates nearby, and never pollutes localStorage', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const key = ringKey(spec);
    const storage = memoryStorage();
    const model = new SignalFiresModel(key, spec, storage);
    const here: RingPos = { ts0: 10, s: 5, u: 0, h: 100 };

    const local = model.light(here, T0);
    expect(local.ok).toBe(true);
    expect(model.version).toBe(1);

    // Same shared snapshot twice: bumps version once, leaves localStorage containing local fire only.
    const remoteNear: RingPos = { ts0: 15, s: 5, u: 0, h: 100 };
    const remoteFar: RingPos = { ts0: 120, s: 5, u: 0, h: 100 };
    const shared = [
      { id: 'srv-a', pos: remoteNear, litAtS: T0 - 60, burnsOutAtS: T0 + 3000 },
      { id: 'srv-b', pos: remoteFar, litAtS: T0 - 120, burnsOutAtS: T0 + 8000 },
      { id: 'srv-expired', pos: remoteFar, litAtS: T0 - 500, burnsOutAtS: T0 - 1 },
    ];
    expect(model.setSharedFires(shared, T0)).toBe(true);
    expect(model.setSharedFires(shared, T0)).toBe(false);
    expect(model.version).toBe(2);
    expect(model.sharedCount).toBe(2);

    const rows = model.rows(here, T0);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.id)).toContain('srv-a');
    expect(rows.map((r) => r.id)).toContain('srv-b');

    const { near, far } = model.renderLists(here, T0);
    expect(near).toHaveLength(2);
    expect(far).toHaveLength(1);

    // Local storage snapshot still contains only the 1 local fire.
    const saved = JSON.parse(storage.map.get(`arcward.signal-fires.v1:${key}`) ?? '{}') as {
      fires?: unknown[];
    };
    expect(saved.fires).toHaveLength(1);

    // A shared fire within 1 m of a local fire takes precedence so feeding targets the server id.
    expect(
      model.setSharedFires(
        [
          {
            id: 'srv-overlap',
            pos: { ...here, s: here.s + 0.2 },
            litAtS: T0,
            burnsOutAtS: T0 + 1000,
          },
        ],
        T0,
      ),
    ).toBe(true);
    expect(model.rows(here, T0)).toHaveLength(1);
    expect(model.fireInReach(here, T0)?.id).toBe('srv-overlap');
    expect(model.isSharedFire('srv-overlap')).toBe(true);
  });

  it('sends strictly { pos } on light and syncs beacons across two shared-world controllers', async () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const clock = { now: T0 };
    const collector = createSharedMockCollector(clock);
    const seenBodies: unknown[] = [];
    const seenCredentials: Array<RequestCredentials | undefined> = [];
    const spyingFetch: FetchLike = async (url, init) => {
      seenCredentials.push(init?.credentials);
      if (init?.method === 'POST' && url.endsWith('/fires')) {
        seenBodies.push(JSON.parse(String(init.body ?? '{}')));
      }
      return collector.fetchImpl(url, init);
    };

    const drawnA: { near: readonly RenderFire[]; far: readonly RenderFire[] }[] = [];
    const drawnB: { near: readonly RenderFire[]; far: readonly RenderFire[] }[] = [];
    const posA: RingPos = { ts0: 10, s: 5, u: 0, h: 101.65 };
    const posB: RingPos = { ts0: 110, s: 5, u: 0, h: 101.65 };

    const docA = makeFakeDoc();
    const docB = makeFakeDoc();

    const appA = {
      spec,
      route: { kind: 'shared' },
      sim: { send() {} },
      readLiveView: () => ({ tick: 1, pos: posA, look: [0, 0] as const }),
      exitPointerLock() {},
    } as unknown as App;
    const appB = {
      spec,
      route: { kind: 'shared' },
      sim: { send() {} },
      readLiveView: () => ({ tick: 1, pos: posB, look: [0, 0] as const }),
      exitPointerLock() {},
    } as unknown as App;

    const ctrlA = attachSignalFires(appA, {
      doc: docA,
      storage: memoryStorage(),
      now: () => clock.now,
      getGroundHeightM: () => 100,
      fetchImpl: spyingFetch,
      pollIntervalMs: 0,
      renderSender: {
        send: (_k, near, far) => void drawnA.push({ near, far }),
        clear() {},
        close() {},
      },
    });

    // Trigger Player A lighting a fire via the mounted button.
    const lightBtnA = docA.querySelector('[data-action="light"]') as unknown as {
      click(): void;
    };
    lightBtnA.click();
    await new Promise((r) => setTimeout(r, 10));

    // Request payload must contain strictly `{ pos }` only, and fetches pass `same-origin` credentials.
    expect(seenBodies).toEqual([{ pos: { ts0: 10, s: 5, u: 0, h: 100 } }]);
    expect(seenCredentials.length).toBeGreaterThanOrEqual(2);
    expect(seenCredentials.every((c) => c === 'same-origin')).toBe(true);

    // Now Browser B mounts fresh on the same shared ring (~6.4 km down the arch).
    const ctrlB = attachSignalFires(appB, {
      doc: docB,
      storage: memoryStorage(),
      now: () => clock.now,
      getGroundHeightM: () => 100,
      fetchImpl: spyingFetch,
      pollIntervalMs: 0,
      renderSender: {
        send: (_k, near, far) => void drawnB.push({ near, far }),
        clear() {},
        close() {},
      },
    });
    await ctrlB.pollShared();
    await new Promise((r) => setTimeout(r, 10));

    // Browser B sees Player A's distant beacon across the horizon in renderSender & panel rows.
    const latestB = drawnB.at(-1);
    expect(latestB?.far).toHaveLength(1);
    expect(latestB?.far[0]?.pos).toMatchObject({ ts0: 10, s: 5, u: 0 });
    expect(docB.querySelectorAll('li')).toHaveLength(1);

    ctrlA.stop();
    ctrlB.stop();
  });
});
