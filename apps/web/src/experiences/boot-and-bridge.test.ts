import { MessageChannel } from 'node:worker_threads';
import { absS, parseFlags, type RenderPass, type RingPos, type WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { generateWorldExperienceDeck, ringContext } from '@arcward/worldgen';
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
import { WORLD_EXPERIENCE_EVENT, type WorldExperienceDiscoveryDetail } from './types.ts';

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

    hooks.onRing?.(ringA, ctxA as never);
    hooks.onPasses?.([pass]);

    const ch = new MessageChannel();
    const sender = createHorizonCuesSender(ch.port1 as unknown as MessagePort, rkA);
    for (const fn of scopeListeners) {
      fn({ data: { [HORIZON_CUES_PORT_FLAG]: true, port: ch.port2 } } as MessageEvent);
    }

    sender.setReducedMotion(true);
    sender.setSerenityGain(1, 0.75);
    sender.setSites(deckA.sites);
    await flushMicrotasks();

    expect(pass.latestSites.length).toBe(deckA.sites.length);
    expect(pass.calls.reduced.at(-1)).toBe(true);
    expect(pass.calls.serenity.at(-1)).toEqual([1, 0.75]);

    // Ring change to ringB isolates ringA's stale batch; switching back to ringA replays it.
    hooks.onRing?.(ringB, ringContext(ringB) as never);
    expect(pass.latestSites.length).toBe(0);
    hooks.onRing?.(ringA, ctxA as never);
    expect(pass.latestSites.length).toBe(deckA.sites.length);

    // WebGPU pass rebuild replays latest state automatically.
    const passRebuilt = makePassTaker();
    hooks.onPasses?.([passRebuilt]);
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
    const target = {
      dispatchEvent(ev: Event) {
        if (ev.type === WORLD_EXPERIENCE_EVENT) {
          events.push((ev as CustomEvent<WorldExperienceDiscoveryDetail>).detail);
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

    // Clean stop clears sink sites and detaches sim/ring listeners.
    ctrl.stop();
    expect(sink.sites).toEqual([]);
    expect(viewListeners.size).toBe(0);
    expect(ringListeners.size).toBe(0);
  });
});
