import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  GEAR_ACTION_EVENT,
  GEAR_HUD_EVENT,
  GEAR_READY_EVENT,
  GEAR_SNAPSHOT_VERSION,
  type GearActionDetail,
  type GearHudDetail,
  type GearSnapshot,
  INVENTORY_HUD_EVENT,
} from '@arcward/sim';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import gearFlag from '../flags/gear.ts';
import { allFlags } from '../skeleton/flags.ts';
import {
  classifyGearBeaconAnchor,
  createGearBridge,
  GEAR_BEACON_DEPLOYED_EVENT,
  GEAR_BIOME_TUNINGS,
  GEAR_TUNING_GENERATORS,
  GEAR_V3_CSS,
  GEAR_V3_STYLE_ID,
  hasCuratedGearBiomeTuning,
  isGearPosOnOptionBWindow,
  resolveGearBiomeTuning,
  resolveGearOptionBPairCount,
  resolveGearOptionBStripCount,
  shouldCloseGearOnEscape,
  shouldIgnoreGearHotkey,
  shouldIgnoreVisorHotkey,
  wrapGearAbsS,
} from './bridge.ts';
import { type GearPortPayload, isGearPortMessage } from './render-bridge.ts';
import {
  createBrowserGearStorage,
  type GearStorageBackend,
  gearRingKey,
  gearStorageKey,
  MAX_GEAR_RING_KEY_LEN,
  MAX_GEAR_STORAGE_BYTES,
  MAX_REPAIRED_TRANSIT_SEGMENTS,
  normalizeGearSnapshot,
} from './storage.ts';

function makeStubEnv() {
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const dispatched: Array<{ type: string; detail: unknown }> = [];

  const doc = {
    documentElement: { classList: { contains: () => false } },
    activeElement: null as unknown,
    querySelector: () => null,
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
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      dispatched.push({ type: ev.type, detail: ev.detail });
      const set = docListeners.get(ev.type);
      if (set) for (const fn of set) fn(ev);
      return true;
    },
  } as unknown as Document & {
    dispatchEvent(ev: { type: string; detail?: unknown }): boolean;
  };

  const win = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev: {
        defaultPrevented: boolean;
        repeat: boolean;
        ctrlKey: boolean;
        metaKey: boolean;
        altKey: boolean;
        shiftKey: boolean;
        code: string;
        target: null;
        preventDefault(): void;
      } = {
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          ev.defaultPrevented = true;
        },
        ...(over as Record<string, unknown>),
      };
      const set = winListeners.get('keydown');
      if (set) for (const fn of set) fn(ev);
    },
  } as unknown as Window & { dispatchKey(over: Partial<KeyboardEvent>): void };

  return { doc, win, dispatched };
}

function makeFakeApp(initialName = 'amber-reach') {
  let spec = ringSpecFromName(initialName).spec;
  let listener: ((next: AppRingUpdate) => void) | null = null;
  const app = {
    get spec() {
      return spec;
    },
    readLiveView: () => ({
      tick: 10,
      pos: { ts0: 1, s: 25, u: 5, h: 12 },
      look: [0, 0] as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      listener = fn;
      return () => {
        if (listener === fn) listener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    swapRing(name: string) {
      spec = ringSpecFromName(name).spec;
      listener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: ['gear'],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

function makeMemoryStorage(): GearStorageBackend & { map: Map<string, string> } {
  const map = new Map<string, string>();
  const ls: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
  return Object.assign(createBrowserGearStorage(ls), { map });
}

describe('web-gear-flag (#1472)', () => {
  it('registers ?flags=gear uniquely in allFlags() without duplicating any sibling flag', () => {
    const flags = allFlags();
    const names = flags.map((f) => f.name);
    expect(names).toContain('gear');
    expect(new Set(names).size).toBe(names.length);
    expect(gearFlag.task).toBe('web-gear-flag');
  });

  it('persists snapshots per ring, restores on reload, replays on GEAR_READY_EVENT, and switches on onRingChange', () => {
    const { doc, win, dispatched } = makeStubEnv();
    const storage = makeMemoryStorage();
    const { app, swapRing } = makeFakeApp('amber-reach');

    const ctrl = createGearBridge(app, { doc, win, storage });
    expect(ctrl.getDetail().active).toBe(true);
    expect(ctrl.getDetail().activeLens).toBe('standard');

    // Unlock lens, unlock pressurized suit, deploy beacon, repair light relay
    doc.dispatchEvent({
      type: GEAR_ACTION_EVENT,
      detail: { action: 'unlock-lens', lensId: 'long-range' },
    });
    doc.dispatchEvent({
      type: GEAR_ACTION_EVENT,
      detail: { action: 'unlock-suit', suitTier: 'pressurized-rim-suit' },
    });
    doc.dispatchEvent({
      type: GEAR_ACTION_EVENT,
      detail: { action: 'deploy-beacon', label: 'Ridge Camp' },
    });
    doc.dispatchEvent({
      type: GEAR_ACTION_EVENT,
      detail: { action: 'repair-light-relay', lightRelayIndex: 2 },
    });

    const detail1 = ctrl.getDetail();
    expect(detail1.activeLens).toBe('long-range');
    expect(detail1.equippedSuit).toBe('pressurized-rim-suit');
    expect(detail1.pressurized).toBe(true);
    expect(detail1.beacons).toHaveLength(1);
    expect(detail1.repairedLightMask).toBe(4);

    // Late UI mount replay
    const preCount = dispatched.filter((e) => e.type === GEAR_HUD_EVENT).length;
    doc.dispatchEvent({ type: GEAR_READY_EVENT });
    expect(dispatched.filter((e) => e.type === GEAR_HUD_EVENT).length).toBe(preCount + 1);

    // Ring swap isolates per-ring snapshot cleanly
    swapRing('ring-a');
    expect(ctrl.getDetail().beacons).toHaveLength(0);
    expect(ctrl.getDetail().repairedLightMask).toBe(0);

    // Hotkey Shift+G toggles modal visibility safely; bare G is ignored
    win.dispatchKey({ code: 'KeyG', shiftKey: false });
    expect(ctrl.open).toBe(false);
    win.dispatchKey({ code: 'KeyG', shiftKey: true });
    expect(ctrl.open).toBe(true);

    ctrl.stop();
    expect((dispatched.at(-1)?.detail as GearHudDetail | undefined)?.active).toBe(false);

    // Reloading onto initial ring restores exact persisted progression
    const { app: appReload } = makeFakeApp('amber-reach');
    const reloaded = createGearBridge(appReload, { doc: makeStubEnv().doc, storage });
    expect(reloaded.getDetail().activeLens).toBe('long-range');
    expect(reloaded.getDetail().equippedSuit).toBe('pressurized-rim-suit');
    expect(reloaded.getDetail().beacons).toHaveLength(1);
    expect(reloaded.getDetail().repairedLightMask).toBe(4);
    reloaded.stop();
  });

  it('rejects unlock when seedStarterKit is false and safely guards hotkeys and malformed snapshots', () => {
    const { doc, win } = makeStubEnv();
    const { app } = makeFakeApp('amber-reach');
    const ctrl = createGearBridge(app, {
      doc,
      win,
      storage: makeMemoryStorage(),
      seedStarterKit: false,
    });
    expect(ctrl.handleAction({ action: 'unlock-lens', lensId: 'long-range' })).toEqual({
      ok: false,
      reason: 'missing-materials',
    });
    expect(normalizeGearSnapshot({ version: 99 })).toBeNull();
    expect(normalizeGearSnapshot(null)).toBeNull();
    expect(gearRingKey(undefined)).toBe('no-ring');
    expect(
      shouldIgnoreGearHotkey(
        {
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          code: 'KeyG',
          repeat: false,
          defaultPrevented: false,
          target: { tagName: 'INPUT', type: 'text' },
        } as unknown as KeyboardEvent,
        doc,
      ),
    ).toBe(true);
    ctrl.stop();
  });

  it('stays well under per-call CPU budget via measureBudget', async () => {
    const { doc, win } = makeStubEnv();
    const { app } = makeFakeApp('amber-reach');
    const ctrl = createGearBridge(app, { doc, win, storage: makeMemoryStorage() });

    const N = 200;
    const stats = await measureBudget(() => {
      for (let i = 0; i < N; i++) ctrl.refresh();
    });
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[web-gear] refresh=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms; Rule-9 10x CI limit = 0.50 ms.
    expect(perCallMs).toBeLessThanOrEqual(0.5);
    ctrl.stop();
  });

  it('prevents async OPFS hydration clobber, hydrates OPFS on ring switch, and guards non-finite poses/storage throws (#1950)', async () => {
    const { doc, win } = makeStubEnv();
    const { app, swapRing } = makeFakeApp('amber-reach');

    // 1. Pre-hydration user action must not be clobbered when a slower OPFS read resolves.
    let resolveInitial!: (snap: GearSnapshot | null) => void;
    let resolveRingB!: (snap: GearSnapshot | null) => void;
    const readAsyncCalls: string[] = [];
    const asyncStorage: GearStorageBackend = {
      read: () => null,
      write: () => {},
      readAsync: (key) => {
        readAsyncCalls.push(key);
        return new Promise<GearSnapshot | null>((res) => {
          if (readAsyncCalls.length === 1) resolveInitial = res;
          else resolveRingB = res;
        });
      },
    };

    const ctrl = createGearBridge(app, { doc, win, storage: asyncStorage });
    expect(readAsyncCalls).toHaveLength(1);
    const unlockRes = ctrl.handleAction({ action: 'unlock-lens', lensId: 'long-range' });
    expect(unlockRes.ok).toBe(true);
    expect(ctrl.getDetail().activeLens).toBe('long-range');

    // Stale async snapshot (still on 'standard') resolves after the user unlocked 'long-range'.
    resolveInitial({
      version: GEAR_SNAPSHOT_VERSION,
      ringKey: readAsyncCalls[0] as string,
      activeLens: 'standard',
      equippedSuit: 'none',
      unlockedLensIds: ['standard'],
      unlockedSuitTiers: ['none'],
      activeBeaconId: null,
      beacons: [],
      repairedTransitSegments: [],
      repairedLightMask: 0,
      nextBeaconSeq: 1,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(ctrl.getDetail().activeLens).toBe('long-range');

    // 2. Switching rings must trigger OPFS readAsync for the new ring and apply it when clean.
    swapRing('ring-opfs-b');
    expect(readAsyncCalls).toHaveLength(2);
    resolveRingB({
      version: GEAR_SNAPSHOT_VERSION,
      ringKey: readAsyncCalls[1] as string,
      activeLens: 'long-range',
      equippedSuit: 'pressurized-rim-suit',
      unlockedLensIds: ['standard', 'long-range'],
      unlockedSuitTiers: ['none', 'pressurized-rim-suit'],
      activeBeaconId: null,
      beacons: [],
      repairedTransitSegments: [],
      repairedLightMask: 2,
      nextBeaconSeq: 1,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(ctrl.getDetail().activeLens).toBe('long-range');
    expect(ctrl.getDetail().equippedSuit).toBe('pressurized-rim-suit');
    expect(ctrl.getDetail().repairedLightMask).toBe(2);
    ctrl.stop();

    // 3. Throwing storage, non-finite poses, malformed actions, and throwing offRing stay isolated.
    let listener: ((next: AppRingUpdate) => void) | null = null;
    const hostileApp = {
      spec: ringSpecFromName('amber-reach').spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: Number.NaN, s: 0, u: 0, h: Number.POSITIVE_INFINITY },
        look: [Number.NaN, 0] as const,
      }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        listener = fn;
        return () => {
          throw new Error('offRing boom');
        };
      },
    } as unknown as App;
    const throwingStorage: GearStorageBackend = {
      read: () => {
        throw new Error('read boom');
      },
      write: () => {
        throw new Error('write boom');
      },
      readAsync: () => {
        throw new Error('readAsync boom');
      },
    };

    const ctrl2 = createGearBridge(hostileApp, {
      doc: makeStubEnv().doc,
      win: makeStubEnv().win,
      storage: throwingStorage,
    });
    expect(ctrl2.handleAction(null as unknown as GearActionDetail)).toEqual({
      ok: false,
      reason: 'unknown-id',
    });
    expect(
      ctrl2.handleAction({ action: 'repair-light-relay', lightRelayIndex: Number.NaN }),
    ).toEqual({ ok: false, reason: 'unknown-id' });
    // Deploying a beacon when live pose has NaN falls back cleanly to finite default pose.
    const deployRes = ctrl2.handleAction({ action: 'deploy-beacon', label: 'Safe Camp' });
    expect(deployRes.ok).toBe(true);
    const beaconPos = ctrl2.getDetail().beacons[0]?.pos;
    expect(beaconPos && Number.isFinite(beaconPos.ts0) && Number.isFinite(beaconPos.h)).toBe(true);
    // Missing spec / non-finite spawn in onRingChange must not throw.
    expect(() => listener?.({} as AppRingUpdate)).not.toThrow();
    expect(() => ctrl2.stop()).not.toThrow();

    // 4. normalizeGearSnapshot deduplicates lenses, suits, beacons, and transit segments.
    const dedup = normalizeGearSnapshot({
      version: GEAR_SNAPSHOT_VERSION,
      ringKey: 'great:1',
      activeLens: 'standard',
      equippedSuit: 'none',
      unlockedLensIds: ['standard', 'standard', 'long-range'],
      unlockedSuitTiers: ['none', 'none'],
      activeBeaconId: null,
      beacons: [
        { id: 'b-1', label: 'A', ringKey: 'great:1', pos: { ts0: 0, s: 1, u: 2, h: 3 } },
        { id: ' b-1 ', label: 'Dup', ringKey: 'great:1', pos: { ts0: 0, s: 9, u: 9, h: 9 } },
      ],
      repairedTransitSegments: ['a|b', 'a|b', 'b|c'],
      repairedLightMask: 1,
      nextBeaconSeq: 1e30,
    });
    expect(dedup?.unlockedLensIds).toEqual(['standard', 'long-range']);
    expect(dedup?.unlockedSuitTiers).toEqual(['none']);
    expect(dedup?.beacons).toHaveLength(1);
    expect(dedup?.beacons[0]?.label).toBe('A');
    expect(dedup?.repairedTransitSegments).toEqual(['a|b', 'b|c']);
    expect(dedup?.nextBeaconSeq).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('wires SurveyLens renderPort cleanly: dormant when closed, Shift+V/lens-select active, beacon markers, ring swap & stop cleanup', () => {
    const { doc, win } = makeStubEnv();
    const { app, swapRing } = makeFakeApp('amber-reach');
    const posted: GearPortPayload[] = [];
    let closed = false;
    const renderPort = {
      postMessage(msg: GearPortPayload) {
        posted.push(msg);
      },
      close() {
        closed = true;
      },
    } as unknown as MessagePort;

    const ctrl = createGearBridge(app, {
      doc,
      win,
      storage: makeMemoryStorage(),
      renderPort,
      reducedMotion: false,
    });

    // Dormant on boot when visor is closed (0 GPU draws).
    expect(ctrl.visorOpen).toBe(false);
    expect(posted.at(-1)?.type).toBe('clear');

    // Unshifted KeyV is reserved for scale-guide; Shift+V toggles Survey Lens visor cleanly.
    expect(
      shouldIgnoreVisorHotkey(
        {
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          code: 'KeyV',
          repeat: false,
          defaultPrevented: false,
          target: null,
        } as unknown as KeyboardEvent,
        doc,
      ),
    ).toBe(true);
    win.dispatchKey({ code: 'KeyV', shiftKey: false });
    expect(ctrl.visorOpen).toBe(false);

    win.dispatchKey({ code: 'KeyV', shiftKey: true });
    expect(ctrl.visorOpen).toBe(true);
    expect(posted.at(-1)).toMatchObject({
      type: 'setLens',
      ringKey: ringKey(app.spec as NonNullable<App['spec']>),
      state: { active: true, mode: 'standard' },
      reducedMotion: false,
    });

    // Closing visor with Shift+V immediately clears render state.
    win.dispatchKey({ code: 'KeyV', shiftKey: true });
    expect(ctrl.visorOpen).toBe(false);
    expect(posted.at(-1)?.type).toBe('clear');

    // Selecting an upgraded lens activates visor and includes deployed shelter beacon markers.
    ctrl.handleAction({ action: 'deploy-beacon', label: 'Camp' });
    expect(ctrl.handleAction({ action: 'unlock-lens', lensId: 'long-range' }).ok).toBe(true);
    expect(ctrl.handleAction({ action: 'select-lens', lensId: 'long-range' }).ok).toBe(true);
    expect(ctrl.visorOpen).toBe(true);
    const lensMsg = posted.at(-1);
    expect(lensMsg?.type).toBe('setLens');
    if (lensMsg?.type === 'setLens') {
      expect(lensMsg.state?.mode).toBe('long-range');
      expect(lensMsg.state?.ruinMarkers).toHaveLength(1);
    }

    // Ring swap clears prior ring and carries visor state onto the new ring cleanly.
    const oldKey = ringKey(app.spec as NonNullable<App['spec']>);
    const preSwapLen = posted.length;
    swapRing('ring-a');
    const newKey = ringKey(app.spec as NonNullable<App['spec']>);
    const postSwapMsgs = posted.slice(preSwapLen);
    expect(postSwapMsgs.some((m) => m.type === 'clear' && m.ringKey === oldKey)).toBe(true);
    expect(postSwapMsgs.some((m) => m.type === 'setLens' && m.ringKey === newKey)).toBe(true);

    // Stop resets visor state, emits clear, and closes port cleanly.
    ctrl.stop();
    expect(ctrl.visorOpen).toBe(false);
    expect(ctrl.open).toBe(false);
    expect(closed).toBe(true);
  });

  it('transfers private GearPort to render worker in flags/gear configure() when MessageChannel is available', () => {
    const sent: unknown[] = [];
    const fakeRenderWorker = {
      postMessage(msg: unknown) {
        sent.push(msg);
      },
    } as unknown as Worker;
    const boot = {
      workers: () => fakeRenderWorker,
    } as unknown as Parameters<NonNullable<typeof gearFlag.configure>>[0];

    const cancel = gearFlag.configure?.(boot);
    expect(typeof cancel).toBe('function');
    const created = boot.workers?.('render', 0);
    expect(created).toBe(fakeRenderWorker);
    expect(sent).toHaveLength(1);
    expect(isGearPortMessage(sent[0])).toBe(true);
    cancel?.();
  });

  it('guards O’Neill Option B glass strips on deploy-beacon, emits beacon-deployed event & syncs materials from survival inventory', () => {
    const { doc, win, dispatched } = makeStubEnv();
    let pos = { ts0: 0, s: 3_000, u: 0, h: -8 };
    const bandedSpec = {
      ...ringSpecFromName('amber-reach').spec,
      ends: 'caps' as const,
      bands: 6,
      circumferenceM: 12_000,
    };
    const bandedOdd = { ...bandedSpec, bands: 3 };
    expect(isGearPosOnOptionBWindow(bandedSpec, pos)).toBe(true);
    expect(isGearPosOnOptionBWindow(bandedOdd, pos)).toBe(true);
    expect(isGearPosOnOptionBWindow(bandedSpec, { ts0: 0, s: 1_000, u: 0, h: 12 })).toBe(false);

    const app = {
      spec: bandedSpec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      onRingChange: () => () => {},
    } as unknown as App;

    const mem = new Map<string, GearSnapshot>();
    const storage: GearStorageBackend = {
      read: (k) => mem.get(k) ?? null,
      write: (k, s) => {
        mem.set(k, s);
      },
    };

    const ctrl = createGearBridge(app, { doc, win, storage, seedStarterKit: false });

    // Refuses beacon deployment over Option B glass window strip
    expect(ctrl.handleAction({ action: 'deploy-beacon', label: 'Glass Bad' })).toEqual({
      ok: false,
      reason: 'invalid-target',
    });

    // Live cross-bridge material sync from ?flags=survival INVENTORY_HUD_EVENT
    doc.dispatchEvent({
      type: INVENTORY_HUD_EVENT,
      detail: {
        active: true,
        slots: [
          {
            itemId: 'shelter-beacon',
            label: 'Shelter Respawn Beacon',
            kind: 'gear',
            count: 2,
            maxStack: 2,
            unitWeightKg: 2.8,
            totalWeightKg: 5.6,
          },
          {
            itemId: 'builder-alloy',
            label: 'Builder Alloy',
            kind: 'salvage',
            count: 3,
            maxStack: 12,
            unitWeightKg: 1.4,
            totalWeightKg: 4.2,
          },
        ],
      },
    });

    // Move onto solid Land Strip 1 -> beacon deploys and broadcasts GEAR_BEACON_DEPLOYED_EVENT
    pos = { ts0: 0, s: 1_000, u: 0, h: 12 };
    const okRes = ctrl.handleAction({ action: 'deploy-beacon', label: 'Land Strip Camp' });
    expect(okRes.ok).toBe(true);
    const deployedEv = dispatched.find((e) => e.type === GEAR_BEACON_DEPLOYED_EVENT);
    expect(deployedEv).toBeTruthy();

    ctrl.stop();
  });

  it('enforces defaulted oneill-banded-v1 (omitted bands), multi-tile absS(pos) & seam guard on shelter beacons (#5220)', () => {
    const base = ringSpecFromName('island-three').spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    const oneillOptionA: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      bands: 1,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-habitat-v1',
    };

    expect(resolveGearOptionBStripCount(oneillDefaulted)).toBe(6);
    expect(resolveGearOptionBPairCount(oneillDefaulted)).toBe(3);
    expect(resolveGearOptionBStripCount(oneillOptionA)).toBe(0);
    expect(resolveGearOptionBPairCount(oneillOptionA)).toBe(0);

    // Multi-tile ts0 > 100 glass window bay on pair #2
    const glassAbsS = oneillDefaulted.circumferenceM * (1.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / 64),
      s: glassAbsS % 64,
      u: 140,
      h: -8,
    };
    expect(glassPos.ts0).toBeGreaterThan(100);
    expect(isGearPosOnOptionBWindow(oneillDefaulted, glassPos)).toBe(true);
    const glassAnchor = classifyGearBeaconAnchor(oneillDefaulted, glassPos);
    expect(glassAnchor.optionBPairs).toBe(3);
    expect(glassAnchor.onOptionBWindow).toBe(true);
    expect(glassAnchor.anchorLabel).toContain('Glass Bay Protected (3L+3W)');

    // Strip seam margin (1.5% near land-strip boundary) also protected
    const stripW = oneillDefaulted.circumferenceM / 6;
    const seamAbsS = stripW - stripW * 0.005;
    const seamPos: RingPos = { ts0: Math.floor(seamAbsS / 64), s: seamAbsS % 64, u: 0, h: 10 };
    expect(isGearPosOnOptionBWindow(oneillDefaulted, seamPos)).toBe(true);

    // Solid Land Strip #2 center is safe
    const landAbsS = oneillDefaulted.circumferenceM * (1.25 / 3);
    const landPos: RingPos = { ts0: Math.floor(landAbsS / 64), s: landAbsS % 64, u: 140, h: 12 };
    expect(isGearPosOnOptionBWindow(oneillDefaulted, landPos)).toBe(false);
    const landAnchor = classifyGearBeaconAnchor(oneillDefaulted, landPos);
    expect(landAnchor.onOptionBWindow).toBe(false);
    expect(landAnchor.landStripIndex).toBe(2);
    expect(landAnchor.anchorLabel).toContain('Land Strip 2/3 Beacon Ready');

    // Option A cylinder is never blocked
    expect(isGearPosOnOptionBWindow(oneillOptionA, glassPos)).toBe(false);
    expect(classifyGearBeaconAnchor(oneillOptionA, glassPos).anchorLabel).toContain('Option A');
  });

  it('provides 26 curated generator cloak/torch/beacon tunings (>= 24 live + 2 upcoming) plus future fallback (#5220)', () => {
    const live = listWorldGenerators();
    expect(live.length).toBeGreaterThanOrEqual(24);
    expect(GEAR_TUNING_GENERATORS.length).toBeGreaterThanOrEqual(26);

    for (const gen of live) {
      const tuning = resolveGearBiomeTuning({ generator: gen.id });
      expect(tuning.generator).toBe(gen.id);
      expect(tuning.biomeName.length).toBeGreaterThan(2);
      expect(tuning.beaconWarmthRadiusM).toBeGreaterThanOrEqual(28);
      expect(tuning.fieldNote.length).toBeGreaterThan(12);
    }

    for (const slug of [
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
      'oneill-banded-v1',
    ]) {
      expect(GEAR_BIOME_TUNINGS[slug]).toBeDefined();
    }

    const future = resolveGearBiomeTuning({ generator: 'crystal-caverns-v9' });
    expect(future.generator).toBe('crystal-caverns-v9');
    expect(future.biomeName).toBe('Crystal Caverns');
    expect(future.fieldNote).toContain('Crystal Caverns');
  });

  it('guards Clean View (body.aw-clean), IME 229, NO_ACTIVE_DOC Escape, stacked modal & forced-colors CSS hygiene (#5220)', () => {
    const cleanBodyDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;

    const normalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;

    const shiftG = {
      code: 'KeyG',
      key: 'G',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 71,
      target: null,
    } as unknown as KeyboardEvent;

    const escEv = {
      code: 'Escape',
      key: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 27,
      target: null,
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreGearHotkey(shiftG, normalDoc)).toBe(false);
    expect(shouldIgnoreGearHotkey(shiftG, cleanBodyDoc)).toBe(true);
    expect(
      shouldIgnoreVisorHotkey(
        { ...shiftG, code: 'KeyV', key: 'V' } as unknown as KeyboardEvent,
        cleanBodyDoc,
      ),
    ).toBe(true);

    // Escape guards
    expect(shouldCloseGearOnEscape(escEv, normalDoc, false)).toBe(false);
    expect(shouldCloseGearOnEscape(escEv, normalDoc, true)).toBe(true);
    expect(shouldCloseGearOnEscape(escEv, cleanBodyDoc, true)).toBe(false);
    expect(
      shouldCloseGearOnEscape(
        { ...escEv, keyCode: 229 } as unknown as KeyboardEvent,
        normalDoc,
        true,
      ),
    ).toBe(false);
    expect(
      shouldCloseGearOnEscape(
        { ...escEv, target: { tagName: 'INPUT', type: 'text' } } as unknown as KeyboardEvent,
        normalDoc,
        true,
      ),
    ).toBe(false);

    // Higher stacked foreign <dialog open> blocks Escape from closing gear underneath
    const ownDlg = { tagName: 'DIALOG' } as unknown as Element;
    const foreignDlg = { tagName: 'DIALOG' } as unknown as Element;
    const stackedDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: (sel: string) => (sel === 'dialog.aw-gear-dialog[open]' ? ownDlg : null),
      querySelectorAll: (sel: string) => (sel === 'dialog[open]' ? [ownDlg, foreignDlg] : []),
    } as unknown as Document;
    expect(shouldCloseGearOnEscape(escEv, stackedDoc, true)).toBe(false);

    // CSS hygiene: zero !important, 4-selector Clean View, forced-colors Canvas/CanvasText/Highlight
    expect(GEAR_V3_STYLE_ID).toBe('aw-gear-v3-styles');
    expect(GEAR_V3_CSS).not.toContain('!important');
    expect(GEAR_V3_CSS).toContain('html.aw-clean');
    expect(GEAR_V3_CSS).toContain('body.aw-clean');
    expect(GEAR_V3_CSS).toContain('@media (forced-colors: active)');
    expect(GEAR_V3_CSS).toContain('CanvasText');
    expect(GEAR_V3_CSS).toContain('Highlight');
  });

  it('blocks prototype-key lookup in resolveGearBiomeTuning, enforces storage caps/Object.hasOwn, and wraps extreme ts0 cleanly', () => {
    // Prototype keys must never return Object.prototype functions (e.g. toString/constructor/__proto__).
    for (const key of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(hasCuratedGearBiomeTuning(key)).toBe(false);
      const tuning = resolveGearBiomeTuning({ generator: key });
      expect(typeof tuning).toBe('object');
      expect(tuning.thermalCloakTier).toBe('insulated-cloak');
      expect(tuning.torchOutputMode).toBe('warm-amber');
    }

    // Case-insensitive lookup, control-char stripping, and array spec rejection.
    expect(hasCuratedGearBiomeTuning(' ALPINE-FJORD-V1 ')).toBe(true);
    expect(resolveGearBiomeTuning({ generator: ' \x07Alpine-Fjord-V1\x1b ' }).biomeName).toBe(
      'Alpine Fjord',
    );
    expect(resolveGearBiomeTuning([] as unknown as Pick<RingSpec, 'generator'>).generator).toBe(
      'ring-v1',
    );

    // Overflow-safe Option B wrapping at ts0 = 1e305 and strip cap <= 24 + case-insensitive banded generator.
    const oneillSpec = {
      circumferenceM: 2 * Math.PI * 4_000,
      ends: 'caps' as const,
      bands: undefined,
      generator: ' ONEILL-BANDED-V1 ',
    };
    expect(resolveGearOptionBStripCount(oneillSpec)).toBe(6);
    expect(resolveGearOptionBStripCount({ ...oneillSpec, bands: 999 })).toBe(24);
    expect(resolveGearOptionBStripCount([] as unknown as typeof oneillSpec)).toBe(0);
    const wrapped = wrapGearAbsS({ ts0: 1e305, s: 12 }, oneillSpec.circumferenceM);
    expect(wrapped).not.toBeNull();
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped ?? -1).toBeGreaterThanOrEqual(0);
    expect(wrapped ?? Number.POSITIVE_INFINITY).toBeLessThan(oneillSpec.circumferenceM);
    expect(
      classifyGearBeaconAnchor(oneillSpec, { ts0: 1e305, s: 0, u: 0, h: 2 }).optionBPairs,
    ).toBe(3);

    // Storage guards: non-string ringKey, length cap, array/proto rejection, byte cap before JSON.parse, segment cap.
    expect(gearStorageKey(null as unknown as string)).toBe('arcward.gear.v1.default');
    expect(gearStorageKey('a'.repeat(500)).length).toBeLessThanOrEqual(
      'arcward.gear.v1.'.length + MAX_GEAR_RING_KEY_LEN,
    );
    expect(gearRingKey([] as unknown as { ringClass: string; seed: string })).toBe('no-ring');

    const protoSnap = Object.create({
      version: GEAR_SNAPSHOT_VERSION,
      ringKey: 'standard:1',
      activeLens: 'standard',
      equippedSuit: 'none',
    });
    expect(normalizeGearSnapshot(protoSnap)).toBeNull();
    expect(normalizeGearSnapshot([])).toBeNull();

    const manySegs = Array.from(
      { length: MAX_REPAIRED_TRANSIT_SEGMENTS + 20 },
      (_, i) => `seg-${i}|node-${i + 1}`,
    );
    const norm = normalizeGearSnapshot({
      version: GEAR_SNAPSHOT_VERSION,
      ringKey: 'standard:\x071',
      activeLens: 'standard',
      equippedSuit: 'none',
      repairedTransitSegments: manySegs,
    });
    expect(norm?.ringKey).toBe('standard:1');
    expect(norm?.repairedTransitSegments.length).toBe(MAX_REPAIRED_TRANSIT_SEGMENTS);

    const huge = `{"version":1,"pad":"${'x'.repeat(MAX_GEAR_STORAGE_BYTES + 32)}"}`;
    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      const store = createBrowserGearStorage({
        getItem: () => huge,
        setItem: () => {},
      });
      expect(store.read('standard:1')).toBeNull();
      expect(parseSpy).not.toHaveBeenCalled();
      expect(() => store.write('standard:1', null as unknown as GearSnapshot)).not.toThrow();
    } finally {
      parseSpy.mockRestore();
    }
  });
});
