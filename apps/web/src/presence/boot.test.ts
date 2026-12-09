import type { MainToSim, RingPos, RingSpec, SimToMain, ViewState } from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import type { PresenceFeed, PresenceHeartbeat, PresenceVisibility } from '@arcward/sim';
import {
  SKY_ARCH_BEACONS_ACTION_EVENT,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsPanelDetail,
} from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import { attachSkyArchBeacons, shouldIgnorePresenceHotkey } from './boot.ts';
import { createPresencePrefStore } from './store.ts';

function makeMockEventTarget(): {
  target: EventTarget;
  addCount: () => number;
  removeCount: () => number;
  events: CustomEvent<SkyArchBeaconsPanelDetail>[];
} {
  const et = new EventTarget();
  let added = 0;
  let removed = 0;
  const events: CustomEvent<SkyArchBeaconsPanelDetail>[] = [];
  const origAdd = et.addEventListener.bind(et);
  const origRemove = et.removeEventListener.bind(et);
  const origDispatch = et.dispatchEvent.bind(et);
  et.addEventListener = (...args: Parameters<EventTarget['addEventListener']>) => {
    added++;
    return origAdd(...args);
  };
  et.removeEventListener = (...args: Parameters<EventTarget['removeEventListener']>) => {
    removed++;
    return origRemove(...args);
  };
  et.dispatchEvent = (evt: Event) => {
    if (evt.type === SKY_ARCH_BEACONS_EVENT) {
      events.push(evt as CustomEvent<SkyArchBeaconsPanelDetail>);
    }
    return origDispatch(evt);
  };
  return {
    target: et,
    addCount: () => added,
    removeCount: () => removed,
    events,
  };
}

interface FakeFeed extends PresenceFeed {
  readonly published: PresenceHeartbeat[];
  readonly visibilityChanges: PresenceVisibility[];
  emit(next: readonly PresenceHeartbeat[]): void;
  disposed: boolean;
}

function makeFakeFeed(
  initialVisibility: PresenceVisibility,
  opts: { throwOnDispose?: boolean; throwOnUnsub?: boolean; throwOnPublish?: boolean } = {},
): FakeFeed {
  const listeners = new Set<(next: readonly PresenceHeartbeat[]) => void>();
  const published: PresenceHeartbeat[] = [];
  const visibilityChanges: PresenceVisibility[] = [];
  let visibility = initialVisibility;
  const feed: FakeFeed = {
    published,
    visibilityChanges,
    disposed: false,
    getVisibility() {
      return visibility;
    },
    setVisibility(next) {
      visibility = next;
      visibilityChanges.push(next);
    },
    publishHeartbeat(input) {
      if (opts.throwOnPublish) throw new Error('boom publish');
      published.push(input);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (opts.throwOnUnsub) throw new Error('boom unsub');
      };
    },
    emit(next) {
      for (const l of listeners) l(next);
    },
    dispose() {
      feed.disposed = true;
      if (opts.throwOnDispose) throw new Error('boom dispose');
    },
  };
  return feed;
}

function makeHarness(
  spec: RingSpec,
  opts: {
    throwOnOffView?: boolean;
    throwOnOffRing?: boolean;
    livePos?: RingPos;
    liveLook?: [number, number];
    liveTick?: number;
  } = {},
) {
  const docMock = makeMockEventTarget();
  const winMock = makeMockEventTarget();
  const doc = Object.assign(docMock.target, {
    activeElement: null,
    querySelector: () => null,
    documentElement: { classList: { contains: () => false } },
  }) as unknown as Document;
  const win = winMock.target as unknown as Window;

  const sent: MainToSim[] = [];
  let viewCb: ((m: Extract<SimToMain, { type: 'view' }>) => void) | null = null;
  let ringCb:
    | ((next: { spec: RingSpec; spawn: RingPos; look: [number, number]; timeS: number }) => void)
    | null = null;

  const app = {
    spec,
    address: { ring: spec.name, overrides: {}, flags: ['sky-arch-beacons'] },
    sim: {
      send(msg: MainToSim) {
        sent.push(msg);
      },
      on(type: string, cb: (m: Extract<SimToMain, { type: 'view' }>) => void) {
        if (type === 'view') viewCb = cb;
        return () => {
          if (type === 'view') viewCb = null;
          if (opts.throwOnOffView) throw new Error('boom offView');
        };
      },
    } as unknown as Parameters<typeof attachSkyArchBeacons>[0]['sim'],
    readLiveView() {
      if (!opts.livePos) return null;
      return {
        pos: opts.livePos,
        look: opts.liveLook ?? ([0, 0] as [number, number]),
        tick: opts.liveTick ?? 1,
      };
    },
    readCurrentView() {
      return null;
    },
    onRingChange(
      cb: (next: { spec: RingSpec; spawn: RingPos; look: [number, number]; timeS: number }) => void,
    ) {
      ringCb = cb;
      return () => {
        ringCb = null;
        if (opts.throwOnOffRing) throw new Error('boom offRing');
      };
    },
  } as unknown as Parameters<typeof attachSkyArchBeacons>[0];

  return {
    doc,
    win,
    docMock,
    winMock,
    sent,
    app,
    emitView(pos: RingPos, timeS: number) {
      viewCb?.({
        v: 1,
        type: 'view',
        pos,
        look: [0, 0],
        timeS,
      } as Extract<SimToMain, { type: 'view' }>);
    },
    emitRingChange(next: {
      spec: RingSpec;
      spawn: RingPos;
      look: [number, number];
      timeS: number;
    }) {
      ringCb?.(next);
    },
  };
}

describe('apps/web/presence/boot (#1993)', () => {
  const specA = ringSpecFromSeed(101n, 'presence-a', presets.small).spec;
  const specB = ringSpecFromSeed(202n, 'presence-b', presets.small).spec;

  it('guards nullish events and documents in shouldIgnorePresenceHotkey', () => {
    expect(shouldIgnorePresenceHotkey(null as unknown as KeyboardEvent, null)).toBe(true);
    const keyEvent = {
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnorePresenceHotkey(keyEvent, null)).toBe(false);
    expect(shouldIgnorePresenceHotkey(keyEvent, undefined)).toBe(false);
  });

  it('allows heartbeats and live reclustering after backward sim-time rewind and handles extreme ts0', () => {
    const h = makeHarness(specA);
    let activeFeed: FakeFeed | null = null;
    const ctrl = attachSkyArchBeacons(h.app, {
      doc: h.doc,
      win: h.win,
      prefStore: createPresencePrefStore({ storage: null }),
      createFeed: (_s, _rk, vis) => {
        activeFeed = makeFakeFeed(vis);
        return activeFeed;
      },
    });

    ctrl.setVisibility('public');
    expect(activeFeed).not.toBeNull();
    const feed = activeFeed as unknown as FakeFeed;

    h.emitView({ ts0: 0, s: 100, u: 0, h: 10 }, 100);
    const countAt100 = feed.published.length;
    const panelsAt100 = h.docMock.events.length;

    // Backward time rewind (e.g. time-of-day scrub to 20 s) must NOT silence heartbeat or recluster
    h.emitView({ ts0: 0, s: 110, u: 0, h: 10 }, 20);
    expect(feed.published.length).toBe(countAt100 + 1);
    expect(h.docMock.events.length).toBeGreaterThan(panelsAt100);

    // Extreme ts0 = 1e308 must produce finite normalized sNorm/uNorm without throwing
    h.emitView({ ts0: 1e308, s: 50, u: 100, h: 5 }, 50);
    const lastHb = feed.published[feed.published.length - 1];
    expect(lastHb).toBeDefined();
    expect(Number.isFinite(lastHb?.sNorm)).toBe(true);
    expect(Number.isFinite(lastHb?.uNorm)).toBe(true);

    ctrl.stop();
  });

  it('rejects invalid custom-event visibility/filter/toggle payloads and ignores stale feed updates', () => {
    const h = makeHarness(specA);
    const feeds: FakeFeed[] = [];
    const ctrl = attachSkyArchBeacons(h.app, {
      doc: h.doc,
      win: h.win,
      prefStore: createPresencePrefStore({ storage: null }),
      createFeed: (_s, _rk, vis) => {
        const f = makeFakeFeed(vis);
        feeds.push(f);
        return f;
      },
    });

    // Malformed visibility/filter events must NOT bypass 'stealth' privacy
    h.doc.dispatchEvent(
      new CustomEvent(SKY_ARCH_BEACONS_ACTION_EVENT, {
        detail: { type: 'setVisibility', visibility: 'bogus-public' },
      }),
    );
    h.doc.dispatchEvent(
      new CustomEvent(SKY_ARCH_BEACONS_ACTION_EVENT, {
        detail: { type: 'setFilter', filter: 'bogus-filter' },
      }),
    );
    h.doc.dispatchEvent(
      new CustomEvent(SKY_ARCH_BEACONS_ACTION_EVENT, {
        detail: { type: 'toggleOverlay', visible: 'not-a-bool' },
      }),
    );
    const latest = h.docMock.events[h.docMock.events.length - 1]?.detail;
    expect(latest?.active).toBe(true);
    if (latest?.active) {
      expect(latest.visibility).toBe('stealth');
      expect(latest.filter).toBe('all');
      expect(latest.overlayVisible).toBe(true);
    }

    // Switch rings; a stale callback emitted by feed #0 must be ignored
    const staleFeed = feeds[0] as FakeFeed;
    h.emitRingChange({
      spec: specB,
      spawn: { ts0: 0, s: 0, u: 0, h: 0 },
      look: [0, 0],
      timeS: 10,
    });
    const panelsAfterSwitch = h.docMock.events.length;
    staleFeed.emit([
      {
        sector: 'tavu-mirel',
        sNorm: 0.2,
        uNorm: 0,
        activity: 'walking',
        updatedSimS: 10,
      },
    ]);
    expect(h.docMock.events.length).toBe(panelsAfterSwitch);

    // Missing spec on ring change detaches cleanly and publishes { active: false }
    h.emitRingChange({
      spec: undefined as unknown as RingSpec,
      spawn: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      look: [Number.NaN, 0],
      timeS: Number.NaN,
    });
    const afterDetach = h.docMock.events[h.docMock.events.length - 1]?.detail;
    expect(afterDetach?.active).toBe(false);
    expect(ctrl.feed).toBeNull();

    ctrl.stop();
  });

  it('guards degenerate ring dimensions, non-finite live views, and throwing teardown disposers', () => {
    const badSpec: RingSpec = { ...specA, circumferenceM: 0, widthM: 0 };
    const h = makeHarness(badSpec, {
      throwOnOffView: true,
      throwOnOffRing: true,
      livePos: { ts0: 0, s: 10, u: 5, h: 2 },
      liveLook: [Number.NaN, 0],
      liveTick: Number.NaN,
    });
    const ctrl = attachSkyArchBeacons(h.app, {
      doc: h.doc,
      win: h.win,
      prefStore: createPresencePrefStore({ storage: null }),
      createFeed: (_s, _rk, vis) =>
        makeFakeFeed(vis, { throwOnDispose: true, throwOnUnsub: true, throwOnPublish: true }),
    });

    ctrl.setVisibility('public');
    expect(() => h.emitView({ ts0: 0, s: 500, u: 0, h: 2 }, 50)).not.toThrow();

    const detail = h.docMock.events[h.docMock.events.length - 1]?.detail;
    expect(detail?.active).toBe(true);
    if (detail?.active) {
      const out = { ts0: 0, s: 0, u: 0, h: 0, yaw: 0, pitch: 0, fovRad: 1, tick: 0, timeS: 0 };
      expect(detail.readView?.(out as ViewState)).toBe(false);
    }

    // Throwing disposers in stop() must still remove DOM/window listeners and publish active:false
    expect(() => ctrl.stop()).not.toThrow();
    expect(h.docMock.removeCount()).toBe(1);
    expect(h.winMock.removeCount()).toBe(1);
    const finalDetail = h.docMock.events[h.docMock.events.length - 1]?.detail;
    expect(finalDetail?.active).toBe(false);
  });

  it('guards isComposing, composedPath, aria-modal, throwing querySelector/readLiveView, and array events', () => {
    const plainDoc = {
      activeElement: null,
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;
    expect(
      shouldIgnorePresenceHotkey(
        { code: 'KeyU', isComposing: true } as unknown as KeyboardEvent,
        plainDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnorePresenceHotkey(
        {
          code: 'KeyU',
          composedPath: () => [{ tagName: 'INPUT', type: 'text', isContentEditable: false }],
        } as unknown as KeyboardEvent,
        plainDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnorePresenceHotkey(
        { code: 'KeyU' } as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: (sel: string) =>
            sel.includes('[aria-modal="true"]:not([hidden])') ? ({} as Element) : null,
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnorePresenceHotkey(
        { code: 'KeyU' } as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: () => {
            throw new Error('stub boom');
          },
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(false);

    const h = makeHarness(specA);
    h.app.readLiveView = () => {
      throw new Error('live boom');
    };
    h.app.readCurrentView = () => {
      throw new Error('current boom');
    };
    const ctrl = attachSkyArchBeacons(h.app, {
      doc: h.doc,
      win: h.win,
      prefStore: createPresencePrefStore({ storage: null }),
    });
    expect(() =>
      h.doc.dispatchEvent(new CustomEvent(SKY_ARCH_BEACONS_ACTION_EVENT, { detail: [] })),
    ).not.toThrow();
    expect(() => ctrl.setVisibility('public')).not.toThrow();
    ctrl.stop();
  });
});
