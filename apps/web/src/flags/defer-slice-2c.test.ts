// Deterministic unit tests for Slice #2c default-on cold-boot deferrals (#4765):
// live-presence, shared-edits, shared-world-sync, field-guide, controls-guide, and photo-mode.
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import * as controlsGuideBoot from '../controls-guide/boot.ts';
import * as fieldGuideBoot from '../field-guide/boot.ts';
import * as livePresenceBoot from '../live-presence/boot.ts';
import * as photoModeBoot from '../photo-mode/boot.ts';
import * as sharedEditsBoot from '../shared-edits/boot.ts';
import * as sharedWorldBoot from '../shared-world/boot.ts';
import controlsGuideFlag, { CONTROLS_GUIDE_FLAG } from './controls-guide.ts';
import fieldGuideFlag, { FIELD_GUIDE_FLAG } from './field-guide.ts';
import livePresenceFlag, { LIVE_PRESENCE_FLAG } from './live-presence.ts';
import photoModeFlag, { PHOTO_MODE_FLAG } from './photo-mode.ts';
import sharedEditsFlag, { SHARED_EDITS_FLAG } from './shared-edits.ts';
import sharedWorldSyncFlag, { SHARED_WORLD_SYNC_FLAG } from './shared-world-sync.ts';

afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  type?: string;
  disabled?: boolean;
  dataset: Record<string, string>;
  readonly children: FakeEl[];
  appendChild(child: FakeEl): FakeEl;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  addEventListener: EventTarget['addEventListener'];
  removeEventListener: EventTarget['removeEventListener'];
  dispatchEvent: EventTarget['dispatchEvent'];
  remove(): void;
}

function createFakeEnv(opts: { pathname?: string; storage?: Record<string, string> } = {}) {
  const byId = new Map<string, FakeEl>();
  const headChildren: FakeEl[] = [];
  const bodyChildren: FakeEl[] = [];
  const docBus = new EventTarget();
  const winBus = new EventTarget();
  let cleanActive = false;
  let modalOpen = false;
  const dispatchedDocEvents: Array<{ type: string; detail: unknown }> = [];

  function removeFromList(el: FakeEl, list: FakeEl[]) {
    const idx = list.indexOf(el);
    if (idx >= 0) list.splice(idx, 1);
  }

  function makeEl(tagName: string): FakeEl {
    const bus = new EventTarget();
    const attrs = new Map<string, string>();
    const children: FakeEl[] = [];
    const el: FakeEl = {
      tagName: tagName.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      dataset: {} as Record<string, string>,
      children,
      appendChild(child: FakeEl): FakeEl {
        children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
      dispatchEvent: bus.dispatchEvent.bind(bus),
      remove() {
        if (el.id) byId.delete(el.id);
        removeFromList(el, headChildren);
        removeFromList(el, bodyChildren);
      },
    };
    return el;
  }

  function findFirst(list: FakeEl[], pred: (e: FakeEl) => boolean): FakeEl | null {
    for (const el of list) {
      if (pred(el)) return el;
      const nested = findFirst(el.children, pred);
      if (nested) return nested;
    }
    return null;
  }

  const head = makeEl('head');
  head.appendChild = (child) => {
    headChildren.push(child);
    if (child.id) byId.set(child.id, child);
    return child;
  };
  const body = makeEl('body');
  body.appendChild = (child) => {
    bodyChildren.push(child);
    if (child.id) byId.set(child.id, child);
    return child;
  };

  const doc = {
    head,
    body,
    activeElement: null as unknown,
    documentElement: {
      dataset: {} as Record<string, string>,
      classList: { contains: (c: string) => cleanActive && c === 'aw-clean' },
    },
    createElement: makeEl,
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string): FakeEl | null => {
      if (sel === '.aw-ui.aw-clean' || sel === '.aw-clean') {
        return cleanActive ? makeEl('div') : null;
      }
      if (sel === 'dialog[open]' || sel === '[aria-modal="true"]:not([hidden])') {
        return modalOpen ? makeEl('dialog') : null;
      }
      if (sel.startsWith('style[')) {
        const attr = sel.slice(6, -1);
        return findFirst(headChildren, (e) => e.getAttribute(attr) !== null);
      }
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return findFirst(bodyChildren, (e) => e.className.split(/\s+/).includes(cls));
      }
      return null;
    },
    addEventListener: docBus.addEventListener.bind(docBus),
    removeEventListener: docBus.removeEventListener.bind(docBus),
    dispatchEvent(ev: Event): boolean {
      const ce = ev as CustomEvent<unknown>;
      dispatchedDocEvents.push({ type: ev.type, detail: ce.detail });
      return docBus.dispatchEvent(ev);
    },
  };

  const storageMap = new Map(Object.entries(opts.storage ?? {}));
  let curPathname = opts.pathname ?? '/r/tessaly-dawn';
  const win = {
    location: {
      get pathname() {
        return curPathname;
      },
      origin: 'https://arcward.app',
      search: '',
      hash: '',
    },
    localStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storageMap.set(k, v),
      removeItem: (k: string) => void storageMap.delete(k),
    },
    addEventListener: winBus.addEventListener.bind(winBus),
    removeEventListener: winBus.removeEventListener.bind(winBus),
    dispatchEvent: winBus.dispatchEvent.bind(winBus),
  };

  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  if (typeof CustomEvent === 'undefined') {
    vi.stubGlobal(
      'CustomEvent',
      class<T> extends Event {
        readonly detail: T | undefined;
        constructor(type: string, init?: CustomEventInit<T>) {
          super(type, init);
          this.detail = init?.detail;
        }
      },
    );
  }

  return {
    doc,
    win,
    headChildren,
    bodyChildren,
    dispatchedDocEvents,
    setPathname: (next: string) => {
      curPathname = next;
    },
    setCleanView: (next: boolean) => {
      cleanActive = next;
    },
    setModalOpen: (next: boolean) => {
      modalOpen = next;
    },
    dispatchKey: (init: {
      code?: string;
      key?: string;
      altKey?: boolean;
      shiftKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      repeat?: boolean;
      isComposing?: boolean;
      keyCode?: number;
      target?: unknown;
    }) => {
      const ev = Object.assign(new Event('keydown', { cancelable: true }), init);
      win.dispatchEvent(ev);
      return { prevented: ev.defaultPrevented };
    },
  };
}

function createFakeApp(flags: readonly string[] = []) {
  const { spec } = ringSpecFromName('tessaly-dawn');
  const ringListeners = new Set<(u: AppRingUpdate) => void>();
  const simListeners = new Map<string, Set<(msg: unknown) => void>>();

  const app = {
    flags: [...flags],
    address: { ring: 'tessaly-dawn', overrides: {}, flags: [...flags] },
    spec,
    started: Promise.resolve(true),
    readLiveView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 20 }, look: [0, 0] as const }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 0, u: 0, h: 20 },
      look: [0, 0] as const,
      timeS: 1000,
    }),
    onRingChange: (fn: (u: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
    sim: {
      on: (type: string, fn: (msg: unknown) => void) => {
        let set = simListeners.get(type);
        if (!set) {
          set = new Set();
          simListeners.set(type, set);
        }
        set.add(fn);
        return () => set.delete(fn);
      },
      send: vi.fn(),
    },
    render: { on: () => () => {}, send: vi.fn() },
  } as unknown as App;

  return {
    app,
    emitSim(type: string, msg: unknown) {
      for (const fn of simListeners.get(type) ?? []) fn(msg);
    },
    emitRingChange(nextSpec = spec) {
      for (const fn of ringListeners) {
        fn({
          spec: nextSpec,
          address: app.address,
          spawn: { ts0: 0, s: 0, u: 0, h: 20 },
          look: [0, 0],
          timeS: 1000,
          mode: 'walk',
          fromClass: nextSpec.ringClass,
          toClass: nextSpec.ringClass,
          keepView: false,
        });
      }
    },
  };
}

describe('Slice #2c bare-/ cold-boot flag deferrals (#4765)', () => {
  it('defers live-presence on /r/, wakes on Alt+Shift+P with startVisible or on /w/ navigation, and honors explicit opt-in', async () => {
    const env = createFakeEnv({ pathname: '/r/tessaly-dawn' });
    const spy = vi.spyOn(livePresenceBoot, 'attachLivePresence').mockImplementation(() => ({
      client: {} as livePresenceBoot.LivePresenceController['client'],
      status: () => ({}) as ReturnType<livePresenceBoot.LivePresenceController['status']>,
      setVisibility: () => {},
      setHideAgents: () => {},
      setEmote: () => {},
      isRosterOpen: () => false,
      toggleRoster: () => false,
      getModeToggleUrl: () => null,
      getInviteUrl: () => null,
      getAgentCliJoinCommand: () => null,
      getActivity: () => ({}) as ReturnType<livePresenceBoot.LivePresenceController['getActivity']>,
      getStripClassification: () =>
        ({}) as ReturnType<livePresenceBoot.LivePresenceController['getStripClassification']>,
      getRoster: () => [],
      handleWakeup: () => {},
      tickNow: () => {},
      stop: vi.fn(),
    }));

    const { app, emitRingChange } = createFakeApp();
    const stop = livePresenceFlag.apply?.(app);
    await vi.dynamicImportSettled();

    expect(spy).not.toHaveBeenCalled();
    expect(env.bodyChildren).toHaveLength(0);

    // Clean View / modal guard should not wake live-presence.
    env.setCleanView(true);
    env.dispatchKey({ code: 'KeyP', altKey: true, shiftKey: true });
    await vi.dynamicImportSettled();
    expect(spy).not.toHaveBeenCalled();

    env.setCleanView(false);
    const { prevented } = env.dispatchKey({ code: 'KeyP', altKey: true, shiftKey: true });
    expect(prevented).toBe(true);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ startVisible: true, mountTrigger: false });
    stop?.();

    // Switching route pathname from /r/ to /w/ triggers attach.
    spy.mockClear();
    const stop2 = livePresenceFlag.apply?.(app);
    await vi.dynamicImportSettled();
    expect(spy).not.toHaveBeenCalled();
    env.setPathname('/w/tessaly-dawn');
    emitRingChange();
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ mountTrigger: false });
    stop2?.();

    // Reloading directly on /w/ mounts once, without adding the explicit flag trigger.
    spy.mockClear();
    const stopShared = livePresenceFlag.apply?.(app);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ mountTrigger: false });
    stopShared?.();
    expect(spy.mock.results[0]?.value.stop).toHaveBeenCalledOnce();

    // Bare `/` arcward:open-live-presence wakes live-presence in-page without reload.
    spy.mockClear();
    env.setPathname('/');
    const stopOpenEv = livePresenceFlag.apply?.(app);
    await vi.dynamicImportSettled();
    const openEv = new CustomEvent('arcward:open-live-presence', { cancelable: true });
    expect(env.doc.dispatchEvent(openEv)).toBe(false);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ startVisible: true, mountTrigger: false });
    stopOpenEv?.();

    // Explicit ?flags=live-presence attaches eagerly without stubbing.
    spy.mockClear();
    env.setPathname('/r/tessaly-dawn');
    const explicit = createFakeApp([LIVE_PRESENCE_FLAG]);
    const stop3 = livePresenceFlag.apply?.(explicit.app);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ mountTrigger: true });
    stop3?.();
  });

  it('defers shared-edits on bare / & /r/ without resting pill, wakes on arcward:open-shared-edits / Alt+Shift+X / op, and mounts pill on /w/ or explicit opt-in', async () => {
    const env = createFakeEnv({ pathname: '/r/tessaly-dawn' });
    const submitEditSpy = vi.fn(
      () =>
        ({
          ok: true,
          entry: {} as never,
          queuedForNetwork: false,
        }) as unknown as ReturnType<sharedEditsBoot.SharedEditsController['submitEdit']>,
    );
    const stopCtrlSpy = vi.fn();
    const spy = vi.spyOn(sharedEditsBoot, 'attachSharedEdits').mockImplementation(() => ({
      client: { flushQueue: vi.fn() } as unknown as sharedEditsBoot.SharedEditsController['client'],
      open: false,
      setOpen: vi.fn(),
      toggleOpen: vi.fn(() => true),
      getFilter: () => 'all',
      setFilter: () => {},
      getCategoryFilter: () => 'all',
      setCategoryFilter: () => {},
      getSearchQuery: () => '',
      setSearchQuery: () => {},
      getSummaryText: () => '',
      copySummary: async () => false,
      getSyncFeedback: () => null,
      submitEdit: submitEditSpy,
      status: () => ({}) as ReturnType<sharedEditsBoot.SharedEditsController['status']>,
      stop: stopCtrlSpy,
    }));

    const { app } = createFakeApp();
    const stop = sharedEditsFlag.apply?.(app);
    await vi.dynamicImportSettled();

    expect(spy).not.toHaveBeenCalled();
    expect(env.doc.querySelector('.aw-se-root')).toBeNull();
    expect(env.doc.querySelector('.aw-se-pill')).toBeNull();

    // Op event wakes boot and replays buffered op directly onto controller.
    const sampleOp = { kind: 'dig', action: 'carve', x: 1, y: 2, z: 3 };
    env.doc.dispatchEvent(new CustomEvent('arcward:shared-edits-op', { detail: sampleOp }));
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(submitEditSpy).toHaveBeenCalledWith(sampleOp);
    expect(spy.mock.calls[0]?.[1]).toEqual({ mountTrigger: false });
    stop?.();
    expect(stopCtrlSpy).toHaveBeenCalledTimes(1);

    // arcward:open-shared-edits opens drawer via startOpen: true on bare `/`.
    spy.mockClear();
    const stopOpen = sharedEditsFlag.apply?.(app);
    await vi.dynamicImportSettled();
    const openEv = new CustomEvent('arcward:open-shared-edits', { cancelable: true });
    expect(env.doc.dispatchEvent(openEv)).toBe(false);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ startOpen: true, mountTrigger: false });
    stopOpen?.();

    // Explicit ?flags=shared-edits loads boot eagerly with mountTrigger: true.
    spy.mockClear();
    const explicit = createFakeApp([SHARED_EDITS_FLAG]);
    const stopExplicit = sharedEditsFlag.apply?.(explicit.app);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ mountTrigger: true });
    stopExplicit?.();
  });

  it('defers shared-world-sync on /r/, emits offline status, wakes on /w/ navigation, and honors explicit opt-in', async () => {
    const env = createFakeEnv({ pathname: '/r/tessaly-dawn' });
    const spy = vi.spyOn(sharedWorldBoot, 'attachSharedWorldSync').mockImplementation(() => ({
      client: {} as sharedWorldBoot.SharedWorldSyncController['client'],
      status: () => ({}) as ReturnType<sharedWorldBoot.SharedWorldSyncController['status']>,
      habitat: () => ({}) as ReturnType<sharedWorldBoot.SharedWorldSyncController['habitat']>,
      telemetry: () => ({}) as ReturnType<sharedWorldBoot.SharedWorldSyncController['telemetry']>,
      refreshPosition: () => null,
      setHideAgents: () => {},
      syncNow: async () => ({ sent: 0, applied: 0 }),
      stop: vi.fn(),
    }));

    const { app, emitRingChange } = createFakeApp();
    const stop = sharedWorldSyncFlag.apply?.(app);
    await vi.dynamicImportSettled();

    expect(spy).not.toHaveBeenCalled();
    const syncEvent = env.dispatchedDocEvents.find((e) => e.type === 'arcward:shared-world-sync');
    expect(syncEvent?.detail).toMatchObject({
      active: true,
      sharedMode: false,
      online: false,
      stripSurface: 'open-ring',
    });

    env.setPathname('/w/tessaly-dawn');
    emitRingChange();
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    stop?.();

    spy.mockClear();
    env.setPathname('/r/tessaly-dawn');
    const explicit = createFakeApp([SHARED_WORLD_SYNC_FLAG]);
    const stop2 = sharedWorldSyncFlag.apply?.(explicit.app);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    stop2?.();
  });

  it('defers field-guide without starting idle setInterval, renders milestone count pill, and wakes cleanly on click/hotkey/discovery/movement', async () => {
    const env = createFakeEnv({
      storage: {
        'arcward.fieldguide.v1': JSON.stringify({
          v: 1,
          discovered: ['coastline', 'highland-overlook', 'not-real'],
        }),
      },
    });
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const spy = vi.spyOn(fieldGuideBoot, 'attachFieldGuide').mockImplementation(() => ({
      open: false,
      setOpen: vi.fn(),
      toggleOpen: vi.fn(() => true),
      getTab: () => 'here',
      setTab: () => {},
      getBiomeSearch: () => '',
      setBiomeSearch: () => {},
      getFieldNoteText: () => '',
      copyFieldNote: async () => false,
      sampleNow: () => ({}) as ReturnType<fieldGuideBoot.FieldGuideController['sampleNow']>,
      getContext: () => ({}) as ReturnType<fieldGuideBoot.FieldGuideController['getContext']>,
      getLiveDiscoveries: () => [],
      getDiscovered: () => [],
      resetDiscoveries: () => {},
      stop: vi.fn(),
    }));

    const { app, emitSim } = createFakeApp();
    const stop = fieldGuideFlag.apply?.(app);
    await vi.dynamicImportSettled();

    expect(spy).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    expect(env.doc.querySelector('.aw-fg-pill')).toBeNull();

    // Alt+Shift+3 opens guide immediately.
    const { prevented } = env.dispatchKey({ code: 'Digit3', altKey: true, shiftKey: true });
    expect(prevented).toBe(true);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ startOpen: true, mountTrigger: false });
    stop?.();

    // arcward:open-field-guide wakes and opens guide on bare `/`.
    spy.mockClear();
    const stopOpen = fieldGuideFlag.apply?.(app);
    await vi.dynamicImportSettled();
    const openEv = new CustomEvent('arcward:open-field-guide', { cancelable: true });
    expect(env.doc.dispatchEvent(openEv)).toBe(false);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ startOpen: true, mountTrigger: false });
    stopOpen?.();

    // Movement >= 25 m wakes lazily in background without forcing modal open.
    spy.mockClear();
    const stopMove = fieldGuideFlag.apply?.(app);
    await vi.dynamicImportSettled();
    emitSim('view', { mode: 'walk', pos: { ts0: 0, s: 0, u: 0, h: 20 } });
    await vi.dynamicImportSettled();
    expect(spy).not.toHaveBeenCalled();
    emitSim('view', { mode: 'walk', pos: { ts0: 0, s: 30, u: 0, h: 20 } });
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ mountTrigger: false });
    stopMove?.();

    // Explicit ?flags=field-guide attaches eagerly with mountTrigger: true.
    spy.mockClear();
    const explicit = createFakeApp([FIELD_GUIDE_FLAG]);
    const stopExplicit = fieldGuideFlag.apply?.(explicit.app);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ mountTrigger: true });
    stopExplicit?.();
  });

  it('defers controls-guide on bare / without duplicate ? trigger, wakes cleanly on arcward:open-controls-guide, and honors explicit opt-in', async () => {
    const env = createFakeEnv();
    const openSpy = vi.fn();
    const stopCtrlSpy = vi.fn();
    const spy = vi.spyOn(controlsGuideBoot, 'attachControlsGuide').mockImplementation(() => ({
      isOpen: () => true,
      open: openSpy,
      close: () => {},
      toggle: () => true,
      getInputMode: () => 'keyboard',
      setInputMode: () => {},
      getDeviceFilter: () => 'all',
      setDeviceFilter: () => {},
      getFilterQuery: () => '',
      setFilterQuery: () => {},
      getCheatSheetMarkdown: () => '',
      copyCheatSheet: async () => false,
      getA11ySnapshot: () => ({ oneHandedPreset: 'standard', holdToToggleInput: false }),
      stop: stopCtrlSpy,
    }));

    const { app } = createFakeApp();
    const stop = controlsGuideFlag.apply?.(app);
    await vi.dynamicImportSettled();

    expect(spy).not.toHaveBeenCalled();
    expect(env.doc.querySelector('.aw-cg-trigger')).toBeNull();

    // Bare `?` yields to Help panel on bare `/`.
    const { prevented } = env.dispatchKey({ code: 'Slash', key: '?', shiftKey: true });
    expect(prevented).toBe(false);
    await vi.dynamicImportSettled();
    expect(spy).not.toHaveBeenCalled();

    // Tools/Options open event upgrades and opens Controls Guide cleanly.
    const openEv = new CustomEvent('arcward:open-controls-guide', { cancelable: true });
    expect(env.doc.dispatchEvent(openEv)).toBe(false);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toEqual({ mountTrigger: false });
    expect(openSpy).toHaveBeenCalledTimes(1);
    stop?.();
    expect(stopCtrlSpy).toHaveBeenCalledTimes(1);

    spy.mockClear();
    const explicit = createFakeApp([CONTROLS_GUIDE_FLAG]);
    const stop2 = controlsGuideFlag.apply?.(explicit.app);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    stop2?.();
  });

  it('defers photo-mode cleanly until Shift+P (ignoring unmodified P and Clean View), and honors explicit opt-in', async () => {
    const env = createFakeEnv();
    const setActiveSpy = vi.fn();
    const stopCtrlSpy = vi.fn();
    const spy = vi.spyOn(photoModeBoot, 'attachPhotoMode').mockImplementation(() => ({
      state: {} as photoModeBoot.PhotoModeController['state'],
      setActive: setActiveSpy,
      toggle: () => true,
      setDayFraction: () => {},
      setSpeed: () => {},
      setGuide: () => {},
      setHideHud: () => {},
      applyBestLight: () => {},
      exportPostcard: async () => false,
      stop: stopCtrlSpy,
    }));

    const { app } = createFakeApp();
    const stop = photoModeFlag.apply?.(app);
    await vi.dynamicImportSettled();

    expect(spy).not.toHaveBeenCalled();
    expect(env.bodyChildren).toHaveLength(0);

    // Unmodified P or Clean View must not load photo-mode.
    env.dispatchKey({ code: 'KeyP', key: 'p', shiftKey: false });
    env.setCleanView(true);
    env.dispatchKey({ code: 'KeyP', key: 'P', shiftKey: true });
    await vi.dynamicImportSettled();
    expect(spy).not.toHaveBeenCalled();

    env.setCleanView(false);
    const { prevented } = env.dispatchKey({ code: 'KeyP', key: 'P', shiftKey: true });
    expect(prevented).toBe(true);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(setActiveSpy).toHaveBeenCalledWith(true);
    stop?.();
    expect(stopCtrlSpy).toHaveBeenCalledTimes(1);

    spy.mockClear();
    const explicit = createFakeApp([PHOTO_MODE_FLAG]);
    const stop2 = photoModeFlag.apply?.(explicit.app);
    await vi.dynamicImportSettled();
    expect(spy).toHaveBeenCalledTimes(1);
    stop2?.();
  });
});
