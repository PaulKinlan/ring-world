import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  GEAR_ACTION_EVENT,
  GEAR_HUD_EVENT,
  GEAR_READY_EVENT,
  type GearHudDetail,
} from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import gearFlag from '../flags/gear.ts';
import { allFlags } from '../skeleton/flags.ts';
import { createGearBridge, shouldIgnoreGearHotkey, shouldIgnoreVisorHotkey } from './bridge.ts';
import { type GearPortPayload, isGearPortMessage } from './render-bridge.ts';
import {
  createBrowserGearStorage,
  type GearStorageBackend,
  gearRingKey,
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
});
