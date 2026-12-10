import {
  absS,
  type MainToSim,
  type RingPos,
  type RingSpec,
  type SimToMain,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { presets, ringSpecFromSeed } from '@arcward/ringspec';
import type { PresenceFeed, PresenceHeartbeat, PresenceVisibility } from '@arcward/sim';
import {
  SKY_ARCH_BEACONS_ACTION_EVENT,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsPanelDetail,
} from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import {
  attachSkyArchBeacons,
  resolvePresenceOptionBBandPairs,
  shouldIgnorePresenceHotkey,
  snapPresenceJumpToLandStrip,
} from './boot.ts';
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

  it('resolves Option B 3L+3W pairs, snaps glass-bay jumps to solid Land Strips, preserves /w/ paths, and guards body.aw-clean & jump bounds', () => {
    // 1. Canonical Option B pair resolution: defaulted/non-finite oneill-banded-v1 -> 3, explicit bands:1 -> 0, open -> 0.
    expect(
      resolvePresenceOptionBBandPairs({
        ends: 'caps',
        bands: undefined,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(
      resolvePresenceOptionBBandPairs({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(
      resolvePresenceOptionBBandPairs({ ends: 'caps', bands: 6, generator: 'standard-v1' }),
    ).toBe(3);
    expect(
      resolvePresenceOptionBBandPairs({ ends: 'caps', bands: 3, generator: 'standard-v1' }),
    ).toBe(3);
    expect(
      resolvePresenceOptionBBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolvePresenceOptionBBandPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    // 2. Option B glass-bay jump coordinate snaps onto the adjacent solid Land Strip center.
    const optionBSpec: RingSpec = {
      ...specA,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const circ = optionBSpec.circumferenceM;
    const glassRawS = (1.5 / 6) * circ;
    const glassTs0 = Math.floor(glassRawS / TILE_BASE_M);
    const glassPos: RingPos = {
      ts0: glassTs0,
      s: glassRawS - glassTs0 * TILE_BASE_M,
      u: 120,
      h: 4,
    };
    const snapped = snapPresenceJumpToLandStrip(optionBSpec, glassPos);
    expect(absS(snapped)).toBeCloseTo((0.5 / 6) * circ, 3);
    expect(snapped.u).toBe(120);
    expect(snapped.h).toBe(4);

    // Solid Land Strip coordinate passes through unchanged.
    const landRawS = (0.5 / 6) * circ;
    const landTs0 = Math.floor(landRawS / TILE_BASE_M);
    const landPos: RingPos = { ts0: landTs0, s: landRawS - landTs0 * TILE_BASE_M, u: -40, h: 2 };
    expect(snapPresenceJumpToLandStrip(optionBSpec, landPos)).toEqual(landPos);

    // 3. body.aw-clean suppresses presence hotkey.
    expect(
      shouldIgnorePresenceHotkey(
        { code: 'KeyU' } as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: () => null,
          documentElement: { classList: { contains: () => false } },
          body: { classList: { contains: (c: string) => c === 'aw-clean' } },
        } as unknown as Document,
      ),
    ).toBe(true);

    // 4. Jump action on a /w/ shared world preserves /w/ prefix, snaps Option B glass bay, and rejects out-of-bounds/inherited payloads.
    const h = makeHarness(optionBSpec);
    const jumps: Array<{ path: string; pos: RingPos }> = [];
    const ctrl = attachSkyArchBeacons(h.app, {
      doc: h.doc,
      win: h.win,
      pathname: '/w/presence-a/tavu-mirel',
      prefStore: createPresencePrefStore({ storage: null }),
      onJump: (path, pos) => {
        jumps.push({ path, pos });
      },
    });

    // Out-of-bounds ts0 (> int32) and extreme h rejected silently.
    h.doc.dispatchEvent(
      new CustomEvent(SKY_ARCH_BEACONS_ACTION_EVENT, {
        detail: {
          type: 'jump',
          sector: 'tavu-mirel',
          repPos: { ts0: 0x80000000, s: 0, u: 0, h: 0 },
        },
      }),
    );
    h.doc.dispatchEvent(
      new CustomEvent(SKY_ARCH_BEACONS_ACTION_EVENT, {
        detail: { type: 'jump', sector: 'tavu-mirel', repPos: { ts0: 0, s: 0, u: 0, h: 1e9 } },
      }),
    );
    // Prototype-inherited action payload rejected silently.
    h.doc.dispatchEvent(
      new CustomEvent(SKY_ARCH_BEACONS_ACTION_EVENT, {
        detail: Object.create({ type: 'jump', sector: 'tavu-mirel', repPos: landPos }),
      }),
    );
    expect(jumps).toHaveLength(0);

    // Valid Option B glass-bay jump snaps to solid Land Strip AND preserves `/w/` prefix.
    h.doc.dispatchEvent(
      new CustomEvent(SKY_ARCH_BEACONS_ACTION_EVENT, {
        detail: { type: 'jump', sector: 'glass-bay', repPos: glassPos, isOverheadArch: true },
      }),
    );
    expect(jumps).toHaveLength(1);
    expect(jumps[0]?.path.startsWith('/w/')).toBe(true);
    expect(absS(jumps[0]?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 })).toBeCloseTo((0.5 / 6) * circ, 3);

    // 5. Full composedPath walk, .aw-clean selector, null/array opts, and invalid snap pos guards.
    expect(
      shouldIgnorePresenceHotkey(
        {
          code: 'KeyU',
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'search' }],
        } as unknown as KeyboardEvent,
        h.doc,
      ),
    ).toBe(true);
    expect(
      shouldIgnorePresenceHotkey(
        { code: 'KeyU' } as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: (sel: string) => (sel === '.aw-clean' ? ({} as Element) : null),
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(true);
    expect(snapPresenceJumpToLandStrip(optionBSpec, null as unknown as RingPos)).toEqual({
      ts0: 0,
      s: 0,
      u: 0,
      h: 0,
    });
    const nullOptsCtrl = attachSkyArchBeacons(
      h.app,
      null as unknown as Parameters<typeof attachSkyArchBeacons>[1],
    );
    expect(() => nullOptsCtrl.stop()).not.toThrow();

    ctrl.stop();
  });
});
