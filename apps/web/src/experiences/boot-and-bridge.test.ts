import { absS, parseFlags, type RenderPass, type RingPos, type WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { generateFaunaCatalog, generateWorldExperienceDeck, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import horizonCuesFlag, { HORIZON_CUES_FLAG } from '../flags/horizon-cues.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { resolveBridgePathForPortMessage } from '../workers/render-bridges-lazy.ts';
import { attachExperiences } from './boot.ts';
import {
  attachHorizonCuesRenderBridge,
  createHorizonCuesSender,
  HORIZON_CUES_PORT_FLAG,
  type HorizonCuesPassTaker,
  sanitizeHorizonCueSites,
} from './render-bridge.ts';
import {
  RING_SPECIMEN_EVENT,
  type RingSpecimenDiscoveryDetail,
  SPECIMENS_STORAGE_KEY,
  WORLD_EXPERIENCE_EVENT,
  type WorldExperienceDiscoveryDetail,
} from './types.ts';
import { createExperienceWhisper, EXPERIENCE_WHISPER_HOST_CLASS } from './whisper.ts';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

function makePassTaker(): RenderPass &
  HorizonCuesPassTaker & {
    readonly calls: {
      sites: number;
      serenity: Array<[number, number | undefined]>;
      reduced: boolean[];
    };
    latestSites: readonly unknown[];
  } {
  const calls = {
    sites: 0,
    serenity: [] as Array<[number, number | undefined]>,
    reduced: [] as boolean[],
  };
  const pass = {
    name: 'horizon-cues',
    order: 393,
    encode: () => {},
    calls,
    latestSites: [] as readonly unknown[],
    setSites(sites: readonly unknown[]) {
      calls.sites++;
      pass.latestSites = sites;
    },
    setSerenityGain(gain: number, densityScale?: number) {
      calls.serenity.push([gain, densityScale]);
    },
    setReducedMotion(reduced: boolean) {
      calls.reduced.push(reduced);
    },
  };
  return pass as unknown as ReturnType<typeof makePassTaker>;
}

describe('experiences render bridge & lazy boot (#5375)', () => {
  it('registers horizon-cues under living-ring (lowStart drop) and O(1) lazy render bridge mapping', () => {
    expect(horizonCuesFlag.name).toBe(HORIZON_CUES_FLAG);
    expect(horizonCuesFlag.stage).toBe('core');
    expect(horizonCuesFlag.defaults).toEqual({ group: 'living-ring', order: 13 });
    expect(horizonCuesFlag.bootPorts).toEqual([
      { worker: 'render', token: HORIZON_CUES_PORT_FLAG },
    ]);
    expect(SKELETON_DEFAULT_FLAGS).toContain('horizon-cues');
    expect(resolveSkeletonDefaultFlags(new Set(), { lowStart: false })).toContain('horizon-cues');
    expect(resolveSkeletonDefaultFlags(new Set(), { lowStart: true })).not.toContain(
      'horizon-cues',
    );
    expect(resolveSkeletonDefaultFlags(parseFlags('?flags=no-living-ring'))).not.toContain(
      'horizon-cues',
    );
    expect(resolveSkeletonDefaultFlags(parseFlags('?flags=no-horizon-cues'))).not.toContain(
      'horizon-cues',
    );

    const ch = new MessageChannel();
    try {
      expect(
        resolveBridgePathForPortMessage({ [HORIZON_CUES_PORT_FLAG]: true, port: ch.port1 }),
      ).toBe('../experiences/render-bridge.ts');
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('sanitizes payloads and streams sites/serenity/reducedMotion over MessagePort with ring & rebuild replay', async () => {
    const scopeListeners: Array<(ev: MessageEvent) => void> = [];
    const scope: Pick<WorkerScope, 'addEventListener'> = {
      addEventListener: ((type: string, fn: (ev: MessageEvent) => void) => {
        if (type === 'message') scopeListeners.push(fn);
      }) as WorkerScope['addEventListener'],
    };

    const hooks = attachHorizonCuesRenderBridge(scope);
    const { spec: ringA } = ringSpecFromName('amber-hollow');
    const { spec: ringB } = ringSpecFromName('glass-veil');
    const rkA = ringKey(ringA);
    const ctxA = ringContext(ringA);
    const deckA = generateWorldExperienceDeck(ctxA);
    const pass = makePassTaker();

    hooks.onRing?.(ringA);
    hooks.onPasses?.([pass], ringA);

    const ch = new MessageChannel();
    const sender = createHorizonCuesSender(ch.port1 as unknown as MessagePort, rkA);
    for (const fn of scopeListeners) {
      fn({ data: { [HORIZON_CUES_PORT_FLAG]: true, port: ch.port2 } } as MessageEvent);
    }

    sender.setReducedMotion(true);
    sender.setSerenityGain?.(1, 0.75);
    sender.setSites(deckA.sites);
    await flushMicrotasks();

    expect(pass.latestSites.length).toBe(deckA.sites.length);
    expect(pass.calls.reduced.at(-1)).toBe(true);
    expect(pass.calls.serenity.at(-1)).toEqual([1, 0.75]);

    // Ring change to ringB isolates ringA's stale batch; switching back to ringA replays it.
    hooks.onRing?.(ringB);
    expect(pass.latestSites.length).toBe(0);
    hooks.onRing?.(ringA);
    expect(pass.latestSites.length).toBe(deckA.sites.length);

    // WebGPU pass rebuild replays latest state automatically.
    const passRebuilt = makePassTaker();
    hooks.onPasses?.([passRebuilt], ringA);
    expect(passRebuilt.latestSites.length).toBe(deckA.sites.length);
    expect(passRebuilt.calls.reduced.at(-1)).toBe(true);

    // Invalid site inputs are cleanly dropped.
    expect(sanitizeHorizonCueSites([null, { id: '', kind: 'unknown' }])).toEqual([]);

    sender.close();
    await flushMicrotasks();
    expect(passRebuilt.latestSites.length).toBe(0);
  });

  it('attachExperiences streams regional decks, gates LifeDensityMode, steps 2 Hz discoveries & cleans up on stop()', () => {
    const { spec } = ringSpecFromName('amber-hollow');
    const ctx = ringContext(spec);
    const deck = generateWorldExperienceDeck(ctx);
    const firstSite = deck.sites[0];
    expect(firstSite).toBeDefined();
    if (!firstSite) return;

    const viewListeners = new Set<(msg: { pos: RingPos }) => void>();
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const events: WorldExperienceDiscoveryDetail[] = [];
    const specimenEvents: RingSpecimenDiscoveryDetail[] = [];
    const target = {
      dispatchEvent(ev: Event) {
        if (ev.type === WORLD_EXPERIENCE_EVENT) {
          events.push((ev as CustomEvent<WorldExperienceDiscoveryDetail>).detail);
        } else if (ev.type === RING_SPECIMEN_EVENT) {
          specimenEvents.push((ev as CustomEvent<RingSpecimenDiscoveryDetail>).detail);
        }
        return true;
      },
    };
    const storeMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
    };
    const sink = {
      sites: [] as unknown[],
      serenity: [] as Array<[number, number | undefined]>,
      setSites: vi.fn((sites: readonly unknown[]) => {
        sink.sites = [...sites];
      }),
      setSerenityGain: vi.fn((gain: number, densityScale?: number) => {
        sink.serenity.push([gain, densityScale]);
      }),
    };

    const mockApp = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      spec,
      quality: 'high',
      sim: {
        on(event: string, fn: (msg: { pos: RingPos }) => void) {
          if (event === 'view') viewListeners.add(fn);
          return () => viewListeners.delete(fn);
        },
      },
      readLiveView: () => ({
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
      }),
      readCurrentView: () => undefined,
      onRingChange(fn: (next: AppRingUpdate) => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as Pick<
      App,
      'address' | 'spec' | 'sim' | 'quality' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    >;

    let now = 1_000;
    const ctrl = attachExperiences(mockApp, {
      sink,
      storage,
      target,
      lifeDensity: 'serene',
      nowMs: () => now,
      generateDeck: () => deck,
    });

    expect(ctrl.getActiveDeck()).toBe(deck);
    expect(sink.sites.length).toBe(deck.sites.length);
    expect(sink.serenity.at(-1)).toEqual([1, 0.75]);

    // Walking into the first site triggers a discovery event after 500 ms cadence.
    now = 1_600;
    const sitePos: RingPos = {
      ts0: firstSite.pos.ts0,
      s: firstSite.pos.s,
      u: firstSite.pos.u,
      h: firstSite.pos.h,
    };
    for (const fn of viewListeners) fn({ pos: sitePos });
    expect(events.length).toBe(1);
    expect(events[0]?.siteId).toBe(firstSite.id);
    expect(absS(sitePos)).toBeGreaterThanOrEqual(0);
    // Discovering an experience site also persists & emits a ring-unique specimen sighting.
    expect(specimenEvents.length).toBe(1);
    expect(storeMap.has(SPECIMENS_STORAGE_KEY)).toBe(true);

    // Clean stop clears sink sites and detaches sim/ring listeners.
    ctrl.stop();
    expect(sink.sites).toEqual([]);
    expect(viewListeners.size).toBe(0);
    expect(ringListeners.size).toBe(0);
  });

  it('renders Clean-View-safe discovery whisper and dispatches lazy Field Guide open event (#6475)', () => {
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const created: Array<{
      className: string;
      textContent: string;
      hidden: boolean;
      attrs: Record<string, string>;
      listeners: Record<string, Array<() => void>>;
      children: unknown[];
    }> = [];
    const makeEl = (tag: string) => {
      const node = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        hidden: false,
        type: '',
        attrs: {} as Record<string, string>,
        listeners: {} as Record<string, Array<() => void>>,
        children: [] as unknown[],
        setAttribute(k: string, v: string) {
          node.attrs[k] = v;
        },
        addEventListener(type: string, fn: () => void) {
          const list = node.listeners[type] ?? [];
          list.push(fn);
          node.listeners[type] = list;
        },
        append(...items: unknown[]) {
          node.children.push(...items);
        },
        appendChild(item: unknown) {
          node.children.push(item);
          return item;
        },
        remove() {
          node.hidden = true;
        },
      };
      created.push(node);
      return node;
    };
    const fakeDoc = {
      documentElement: { classList: { contains: () => false }, appendChild: () => {} },
      body: { classList: { contains: () => false }, appendChild: (x: unknown) => x },
      head: { appendChild: (x: unknown) => x },
      querySelector: () => null,
      createElement: (tag: string) => makeEl(tag),
      dispatchEvent(ev: CustomEvent<unknown>) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return ev.type !== 'arcward:open-tool';
      },
    } as unknown as Document;

    const whisper = createExperienceWhisper(fakeDoc, { fadeMs: 0 });
    whisper.show({ siteId: 'site-1', label: 'Resonant Monolith Sanctuary' });
    const aside = created.find((n) => n.className === EXPERIENCE_WHISPER_HOST_CLASS);
    const label = created.find((n) => n.className === `${EXPERIENCE_WHISPER_HOST_CLASS}-text`);
    const openBtn = created.find((n) => n.className === `${EXPERIENCE_WHISPER_HOST_CLASS}-btn`);
    expect(aside?.hidden).toBe(false);
    expect(aside?.attrs.role).toBe('status');
    expect(label?.textContent).toBe('Discovered Resonant Monolith Sanctuary');

    openBtn?.listeners.click?.[0]?.();
    expect(aside?.hidden).toBe(true);
    expect(dispatched).toEqual([
      { type: 'arcward:open-tool', detail: { id: 'field-guide', flag: 'field-guide' } },
    ]);

    // Stays hidden when Clean View (.aw-clean) is active.
    const cleanDoc = {
      ...fakeDoc,
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    const cleanWhisper = createExperienceWhisper(cleanDoc, { fadeMs: 0 });
    const beforeCount = created.length;
    cleanWhisper.show({ siteId: 'site-2', label: 'Hidden' });
    expect(created.length).toBe(beforeCount);

    whisper.remove();
    cleanWhisper.remove();
  });

  it('broadcasts experience targets, preserves active deck within 13.5 km, and emits Clean-View-safe specimen whisper on fauna sighting (#6607)', () => {
    const { spec } = ringSpecFromName('amber-hollow');
    const rk = ringKey(spec);
    const catalog = generateFaunaCatalog(spec);
    const firstSpecies = catalog.species[0];
    expect(firstSpecies).toBeDefined();
    if (!firstSpecies) throw new Error('expected fauna species');

    const ctx = ringContext(spec);
    const deck = generateWorldExperienceDeck(ctx, { ts0: 0, s: 100, u: 0, h: 10 });
    const buildDeckSpy = vi.fn(() => deck);
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const created: Array<{
      className: string;
      textContent: string;
      hidden: boolean;
      attrs: Record<string, string>;
    }> = [];
    const docListeners = new Map<string, Set<(ev: Event) => void>>();

    const makeEl = (tag: string) => {
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        hidden: false,
        type: '',
        attrs: {} as Record<string, string>,
        setAttribute(k: string, v: string) {
          el.attrs[k] = v;
        },
        addEventListener() {},
        append() {},
        appendChild: (c: unknown) => c,
        remove() {
          el.hidden = true;
        },
      };
      created.push(el);
      return el;
    };

    let cleanActive = false;
    const fakeDoc = {
      documentElement: { classList: { contains: (c: string) => cleanActive && c === 'aw-clean' } },
      body: { classList: { contains: () => false }, appendChild: (x: unknown) => x },
      head: { appendChild: (x: unknown) => x },
      querySelector: () => null,
      createElement: (tag: string) => makeEl(tag),
      addEventListener(type: string, fn: (ev: Event) => void) {
        const set = docListeners.get(type) ?? new Set();
        set.add(fn);
        docListeners.set(type, set);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        dispatched.push({ type: ev.type, detail: (ev as CustomEvent).detail });
        for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
    } as unknown as Document;

    const viewListeners = new Set<(msg: { pos: RingPos }) => void>();
    const storageMap = new Map<string, string>();
    const mockApp = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      spec,
      quality: 'high',
      sim: {
        on(ev: string, fn: (msg: { pos: RingPos }) => void) {
          if (ev === 'view') viewListeners.add(fn);
          return () => viewListeners.delete(fn);
        },
      },
      readLiveView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
      }),
      readCurrentView: () => undefined,
      onRingChange: () => () => {},
    } as unknown as Pick<
      App,
      'address' | 'spec' | 'sim' | 'quality' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    >;

    let nowMs = 5_000;
    const ctrl = attachExperiences(mockApp, {
      doc: fakeDoc,
      win: null,
      target: fakeDoc as unknown as { dispatchEvent(ev: Event): boolean },
      storage: {
        getItem: (k) => storageMap.get(k) ?? null,
        setItem: (k, v) => storageMap.set(k, v),
      },
      nowMs: () => nowMs,
      whisperFadeMs: 0,
      getRingContext: () => ctx,
      generateDeck: buildDeckSpy,
    });

    // Broadcasted initial experience targets and replays on arcward:experience-targets-ready.
    expect(dispatched.filter((d) => d.type === 'arcward:experience-targets')).toHaveLength(1);
    fakeDoc.dispatchEvent(new CustomEvent('arcward:experience-targets-ready'));
    const broadcasts = dispatched.filter((d) => d.type === 'arcward:experience-targets');
    expect(broadcasts).toHaveLength(2);
    const secondDetail = broadcasts[1]?.detail as { sites: unknown[] } | undefined;
    expect(secondDetail?.sites.length).toBe(deck.sites.length);

    // Moving 4 km does not needlessly re-roll the active deck under the player's feet.
    for (const fn of viewListeners) fn({ pos: { ts0: 4, s: 0, u: 0, h: 10 } });
    expect(buildDeckSpy).toHaveBeenCalledTimes(1);

    // First fauna sighting records into storage and shows 1-line .aw-exp-whisper.
    fakeDoc.dispatchEvent(
      new CustomEvent('arcward:fauna-guide', {
        detail: {
          active: true,
          species: [
            { id: firstSpecies.id, name: 'Dawn Strider', creatureCount: 3, discovered: true },
          ],
        },
      }),
    );
    const labelEl = created.find((el) => el.className === `${EXPERIENCE_WHISPER_HOST_CLASS}-text`);
    const hostEl = created.find((el) => el.className === EXPERIENCE_WHISPER_HOST_CLASS);
    expect(hostEl?.hidden).toBe(false);
    expect(labelEl?.textContent).toContain('Discovered Dawn Strider');
    expect(storageMap.get(SPECIMENS_STORAGE_KEY)).toContain(rk);

    // Clean View (.aw-clean) suppresses subsequent specimen whispers cleanly.
    const secondSpecies = catalog.species[1];
    if (secondSpecies) {
      nowMs = 20_000;
      cleanActive = true;
      if (hostEl) hostEl.hidden = true;
      fakeDoc.dispatchEvent(
        new CustomEvent('arcward:fauna-guide', {
          detail: {
            active: true,
            species: [
              { id: secondSpecies.id, name: 'Quiet Grazer', creatureCount: 2, discovered: true },
            ],
          },
        }),
      );
      expect(hostEl?.hidden).toBe(true);
    }

    ctrl.stop();
    const clearBroadcast = dispatched.filter((d) => d.type === 'arcward:experience-targets').pop();
    expect((clearBroadcast?.detail as { active?: boolean } | undefined)?.active).toBe(false);
  });
});
