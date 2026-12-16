import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_LAUNCH_DURATION_S,
  SYSTEM_SPACE_RETURN_DURATION_S,
} from '@arcward/sim';
import {
  UNIVERSE_CHART_ACTION_EVENT,
  UNIVERSE_CHART_EVENT,
  UNIVERSE_CHART_READY_EVENT,
  type UniverseChartPanelDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import {
  attachSystemSpace,
  computeSafeInterRingSpawn,
  SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT,
  SYSTEM_SPACE_V3_CSS,
  shouldIgnoreSystemSpaceHotkey,
} from './boot.ts';
import {
  evaluateSystemSpaceJumpSequence,
  formatSystemSpaceCraftRegime,
  normalizeSystemSpaceOptionBBandPairs,
  resolveSystemSpaceOneillExterior,
  SYSTEM_SPACE_ONEILL_MIRROR_BANK_DEG,
  sanitizeSystemSpaceCraftEnvelope,
} from './jump-sequence.ts';
import {
  attachSystemSpaceRenderBridge,
  createSystemSpaceSender,
  type SystemSpaceRenderSnapshot,
} from './render-bridge.ts';
import {
  DiscoveredUniverseStore,
  MAX_UNIVERSE_STORAGE_BYTES,
  UNIVERSE_STORE_KEY,
} from './store.ts';

function fakeDoc(): {
  doc: Document;
  dispatched: Array<{ type: string; detail: unknown }>;
  listeners: Map<string, Set<EventListener>>;
} {
  const listeners = new Map<string, Set<EventListener>>();
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const doc = {
    activeElement: null,
    documentElement: { classList: { contains: () => false }, dataset: {} },
    querySelector: () => null,
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      const detail = (ev as CustomEvent).detail;
      dispatched.push({ type: ev.type, detail });
      for (const fn of listeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };
  return { doc: doc as unknown as Document, dispatched, listeners };
}

function keyEv(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    code: 'KeyU',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe('web-system-space-flag boot controller (Wave M6-A/B)', () => {
  it('enforces Shift+U guards and avoids colliding with non-Shift KeyU', () => {
    const clean = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;
    expect(shouldIgnoreSystemSpaceHotkey(keyEv(), clean)).toBe(false);
    expect(shouldIgnoreSystemSpaceHotkey(keyEv({ shiftKey: false }), clean)).toBe(true);
    expect(shouldIgnoreSystemSpaceHotkey(keyEv({ ctrlKey: true }), clean)).toBe(true);
    expect(shouldIgnoreSystemSpaceHotkey(keyEv({ repeat: true }), clean)).toBe(true);
    expect(
      shouldIgnoreSystemSpaceHotkey(keyEv(), {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (s: string) => (s === '.aw-ui.aw-clean' ? ({} as Element) : null),
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreSystemSpaceHotkey(keyEv(), {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (s: string) => (s === '.aw-ui[hidden]' ? ({} as Element) : null),
      } as unknown as Document),
    ).toBe(false);
  });

  it('bridges rim-port spin launch, whole-ring reveal, render snapshots, return dock, jump, and budget', async () => {
    const { spec } = ringSpecFromName('salt-reef', {
      ringClass: 'small',
      gravityG: 1,
      radiusM: 5_000_000,
    });
    const { doc } = fakeDoc();
    const winListeners = new Map<string, Set<EventListener>>();
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const sent: unknown[] = [];
    const ringUpdates: unknown[] = [];
    const renderSnaps: SystemSpaceRenderSnapshot[] = [];
    const uiEvents: UniverseChartPanelDetail[] = [];
    doc.addEventListener(UNIVERSE_CHART_EVENT, (ev) => {
      uiEvents.push((ev as CustomEvent<UniverseChartPanelDetail>).detail);
    });
    const latestUi = (): UniverseChartPanelDetail | undefined => uiEvents[uiEvents.length - 1];

    const mem = new Map<string, string>();
    const ctrl = attachSystemSpace(
      {
        spec,
        address: {
          ring: spec.name,
          overrides: { ringClass: spec.ringClass },
          flags: [SYSTEM_SPACE_FLAG],
        },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 10, u: 0, h: 10 }, look: [0, 0] }),
        readCurrentView: () => ({
          pos: { ts0: 0, s: 10, u: 0, h: 10 },
          look: [0, 0],
          timeS: 12,
          mode: 'walk',
        }),
        onRingChange: () => () => {},
        sim: {
          send: (m: unknown) => sent.push(m),
          on: () => () => {},
        } as unknown as NonNullable<Parameters<typeof attachSystemSpace>[0]['sim']>,
        updateRing: (next) => ringUpdates.push(next),
      },
      {
        doc,
        win,
        pollMs: 60_000,
        storage: {
          getItem: (k) => mem.get(k) ?? null,
          setItem: (k, v) => mem.set(k, v),
        },
        onRenderSnapshot: (s) => renderSnaps.push(s),
      },
    );

    expect(latestUi()?.active).toBe(true);
    expect(latestUi()?.mode).toBe('on-ring');
    expect(latestUi()?.rimSpinKms).toBeGreaterThan(6.5);

    for (const fn of winListeners.get('keydown') ?? []) fn(keyEv());
    expect(ctrl.dialogOpen).toBe(true);
    doc.dispatchEvent(new CustomEvent(UNIVERSE_CHART_READY_EVENT));
    expect(latestUi()?.openDialog).toBe(true);

    doc.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, { detail: { action: 'launch-rim-port' } }),
    );
    expect(ctrl.mode).toBe('rim-launch');
    expect(sent.some((m) => (m as { type: string }).type === 'teleport')).toBe(true);

    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('whole-ring-reveal');
    expect(latestUi()?.speedKms).toBeGreaterThan(6.5);
    expect(renderSnaps[renderSnaps.length - 1]?.active).toBe(true);
    expect(renderSnaps[renderSnaps.length - 1]?.gateAnglesRad?.length).toBeGreaterThan(0);

    doc.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, { detail: { action: 'return-rim-port' } }),
    );
    expect(ctrl.mode).toBe('system-space');
    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_RETURN_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('on-ring');

    doc.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, {
        detail: { action: 'jump-system', systemId: 'pale-span', method: 'gate' },
      }),
    );
    expect(ringUpdates.length).toBe(1);

    // CPU budget check on sampleNow() via measureBudget (real <= 0.10 ms, Rule 9 10x CI cap).
    const n = 500;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) ctrl.sampleNow();
      },
      { rounds: 3 },
    );
    const msPerCall = budget.normalisedMs / n;
    console.info(
      `[web-system-space-flag] sampleNow=${(msPerCall * 1000).toFixed(2)}us (factor=${budget.runnerFactor.toFixed(2)}, budget=100us)`,
    );
    expect(msPerCall).toBeLessThan(1.0);

    ctrl.stop();
    expect(latestUi()?.active).toBe(false);
  });

  it('forwards SystemSpaceRenderSnapshot and ring clears over dedicated MessagePort bridge', async () => {
    const { spec } = ringSpecFromName('salt-reef', { ringClass: 'small' });
    const { ringKey } = await import('@arcward/ringspec');
    const rk = ringKey(spec);
    const channel = new MessageChannel();
    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const hooks = attachSystemSpaceRenderBridge({
      addEventListener(_t: string, fn: (ev: MessageEvent) => void) {
        scopeListeners.add(fn);
      },
    } as unknown as Parameters<typeof attachSystemSpaceRenderBridge>[0]);
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardSystemSpacePort: true, port: channel.port2 } } as MessageEvent);
    }

    const applied: Array<SystemSpaceRenderSnapshot | null> = [];
    const reducedFlags: boolean[] = [];
    const fakePass = {
      name: 'system-space',
      order: 335,
      init: async () => {},
      setRing: () => {},
      encode: () => {},
      destroy: () => {},
      setSystemState: (s: SystemSpaceRenderSnapshot | null) => applied.push(s),
      setReducedMotion: (r: boolean) => reducedFlags.push(r),
    };
    hooks.onPasses?.([fakePass], spec);

    const sender = createSystemSpaceSender(channel.port1);
    const sendAndWait = async (emit: () => void): Promise<void> => {
      let delivered = false;
      const onMessage = (): void => {
        delivered = true;
      };
      channel.port2.addEventListener('message', onMessage, { once: true });
      try {
        emit();
        await vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 });
      } finally {
        channel.port2.removeEventListener('message', onMessage);
      }
    };
    try {
      await sendAndWait(() => {
        sender.send(rk, { active: true, blendAlpha: 0.75, camStarPosM: [1, 2, 3] }, true);
      });
      expect(applied.some((s) => s?.active === true && s.blendAlpha === 0.75)).toBe(true);
      expect(reducedFlags).toContain(true);

      await sendAndWait(() => {
        sender.clear(rk);
      });
      expect(applied[applied.length - 1]).toBeNull();
    } finally {
      sender.close();
      channel.port2.close();
    }
  });

  it('wires rim-launch, dock-seal, gate-jump, and stop through attachSystemSpace audio bridge lazily', () => {
    const { spec } = ringSpecFromName('salt-reef', {
      ringClass: 'small',
      gravityG: 1,
      radiusM: 5_000_000,
    });
    const { doc } = fakeDoc();
    const winListeners = new Map<string, Set<EventListener>>();
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const audioCalls = {
      unlocks: 0,
      disposes: 0,
      dockSeals: 0,
      gateJumps: 0,
      rimLaunches: 0,
      plasmaEntries: 0,
      updates: 0,
    };
    const createAudioController = vi.fn(() => ({
      ready: Promise.resolve(),
      disposed: false,
      unlocked: true,
      underruns: null,
      unlock: vi.fn(() => {
        audioCalls.unlocks += 1;
      }),
      setSeed: vi.fn(),
      update: vi.fn(() => ({
        activeVoices: 1,
        cabinMix: 0,
        launchMix: 1,
        plasmaMix: 0,
        launchHz: 60,
      })),
      updateSnapshot: vi.fn((snap: { active: boolean }) => {
        audioCalls.updates += 1;
        return {
          activeVoices: snap.active ? 1 : 0,
          cabinMix: 0,
          launchMix: snap.active ? 1 : 0,
          plasmaMix: 0,
          launchHz: 60,
        };
      }),
      triggerEvent: vi.fn((kind: string) => {
        if (kind === 'rim-launch') audioCalls.rimLaunches += 1;
        else if (kind === 'dock-seal') audioCalls.dockSeals += 1;
        else if (kind === 'gate-jump') audioCalls.gateJumps += 1;
        else if (kind === 'plasma-entry') audioCalls.plasmaEntries += 1;
      }),
      setVolume: vi.fn(),
      stats: vi.fn(async () => null),
      dispose: vi.fn(() => {
        audioCalls.disposes += 1;
      }),
    }));

    const ctrl = attachSystemSpace(
      {
        spec,
        address: {
          ring: spec.name,
          overrides: { ringClass: spec.ringClass },
          flags: [SYSTEM_SPACE_FLAG],
        },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 10, u: 0, h: 10 }, look: [0, 0] }),
        readCurrentView: () => ({
          pos: { ts0: 0, s: 10, u: 0, h: 10 },
          look: [0, 0],
          timeS: 12,
          mode: 'walk',
        }),
        onRingChange: () => () => {},
        updateRing: () => {},
      },
      {
        doc,
        win,
        pollMs: 60_000,
        storage: null,
        enableAudio: true,
        createAudioController: createAudioController as unknown as NonNullable<
          Parameters<typeof attachSystemSpace>[1]
        >['createAudioController'],
      },
    );

    // Zero audio controller allocation while idle on-ring before gesture or flight!
    expect(createAudioController).not.toHaveBeenCalled();

    doc.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, { detail: { action: 'launch-rim-port' } }),
    );
    expect(createAudioController).toHaveBeenCalledTimes(1);
    expect(audioCalls.rimLaunches).toBe(1);
    expect(audioCalls.updates).toBeGreaterThan(0);

    // First user gesture unlocks the controller.
    for (const fn of winListeners.get('pointerdown') ?? []) fn(new Event('pointerdown'));
    expect(audioCalls.unlocks).toBe(1);

    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('whole-ring-reveal');
    doc.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, { detail: { action: 'return-rim-port' } }),
    );
    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_RETURN_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('on-ring');
    expect(audioCalls.plasmaEntries).toBe(1);
    expect(audioCalls.dockSeals).toBe(1);

    doc.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, {
        detail: { action: 'jump-system', systemId: 'pale-span', method: 'gate' },
      }),
    );
    expect(audioCalls.gateJumps).toBe(1);

    ctrl.stop();
    expect(audioCalls.disposes).toBe(1);
  });

  it('omits openDialog on routine polls, syncs Shift+U with DOM dialog, restores pre-launch mode, and clears departing ringKey (#1791)', async () => {
    const { ringKey } = await import('@arcward/ringspec');
    const { spec: specA } = ringSpecFromName('salt-reef', {
      ringClass: 'small',
      gravityG: 1,
      radiusM: 5_000_000,
    });
    const { spec: specB } = ringSpecFromName('pale-span', {
      ringClass: 'great',
    });
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const fakeDialog = { open: false, hasAttribute: () => false };
    const { doc } = fakeDoc();
    (doc as unknown as { querySelector: (sel: string) => unknown }).querySelector = (
      sel: string,
    ) => (sel === 'dialog.aw-uchart-dialog' ? fakeDialog : null);

    const winListeners = new Map<string, Set<EventListener>>();
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const sent: Array<Record<string, unknown>> = [];
    const uiEvents: UniverseChartPanelDetail[] = [];
    const renderSnaps: SystemSpaceRenderSnapshot[] = [];
    doc.addEventListener(UNIVERSE_CHART_EVENT, (ev) => {
      uiEvents.push((ev as CustomEvent<UniverseChartPanelDetail>).detail);
    });

    const portPosted: Array<Record<string, unknown>> = [];
    const fakePort = {
      postMessage: (msg: Record<string, unknown>) => portPosted.push(msg),
      close: () => {},
    } as unknown as MessagePort;

    const ringListeners = new Set<(next: unknown) => void>();
    const mem = new Map<string, string>();
    mem.set(
      'arcward.universe.v1',
      JSON.stringify([
        { id: '   ', name: 'Blank Id', ringClass: 'great' },
        { id: 'blank-name', name: '   ', ringClass: 'great' },
        { id: 'bad-class', name: 'Bad Class', ringClass: 'nonexistent-ring-class-xyz' },
      ]),
    );

    const ctrl = attachSystemSpace(
      {
        spec: specA,
        address: {
          ring: specA.name,
          overrides: { ringClass: specA.ringClass },
          flags: [SYSTEM_SPACE_FLAG],
        },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: Number.NaN },
          look: [0, 0],
        }),
        readCurrentView: () => ({
          pos: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: Number.NaN },
          look: [0, 0],
          timeS: Number.NaN,
          mode: 'walk',
        }),
        onRingChange: (cb) => {
          ringListeners.add(cb as (next: unknown) => void);
          return () => ringListeners.delete(cb as (next: unknown) => void);
        },
        sim: {
          send: (m: unknown) => sent.push(m as Record<string, unknown>),
          on: () => () => {},
        } as unknown as NonNullable<Parameters<typeof attachSystemSpace>[0]['sim']>,
      },
      {
        doc,
        win,
        pollMs: Number.NaN,
        renderPort: fakePort,
        onRenderSnapshot: (s) => renderSnaps.push(s),
        storage: {
          getItem: (k) => mem.get(k) ?? null,
          setItem: (k, v) => mem.set(k, v),
        },
      },
    );

    // 1. Initial & routine sampleNow() polls omit openDialog so they never fight DOM dialog controls,
    //    and non-finite pose/clock never poison finite UI/render metrics.
    const initial = uiEvents[uiEvents.length - 1];
    expect(initial?.openDialog).toBeUndefined();
    expect(Number.isFinite(initial?.rimSpinKms)).toBe(true);
    expect(initial?.systems.some((s) => s.id.trim() === '')).toBe(false);
    expect(initial?.systems.some((s) => s.id === 'blank-name')).toBe(false);
    const snap0 = renderSnaps[renderSnaps.length - 1];
    expect(snap0?.camStarPosM?.every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(snap0?.shadowPhaseRad)).toBe(true);

    // Shift+U opens dialog; user closes via Escape/Close (fakeDialog.open = false);
    // routine poll leaves openDialog undefined; next Shift+U re-opens on first press.
    for (const fn of winListeners.get('keydown') ?? []) fn(keyEv());
    expect(uiEvents[uiEvents.length - 1]?.openDialog).toBe(true);
    fakeDialog.open = true;
    fakeDialog.open = false;
    ctrl.sampleNow();
    expect(uiEvents[uiEvents.length - 1]?.openDialog).toBeUndefined();
    for (const fn of winListeners.get('keydown') ?? []) fn(keyEv());
    expect(uiEvents[uiEvents.length - 1]?.openDialog).toBe(true);

    // 2. Launch switches to fly; docking restores pre-launch 'walk' mode.
    expect(ctrl.launchFromRimPort()).toBe(true);
    expect(sent.filter((m) => m.type === 'setMode').map((m) => m.mode)).toEqual(['fly']);
    expect(ctrl.returnToRimPort()).toBe(true);
    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_RETURN_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('on-ring');
    expect(sent.filter((m) => m.type === 'setMode').map((m) => m.mode)).toEqual(['fly', 'walk']);

    // 3. Mid-flight ring change clears departing ringKey (keyA, not keyB) & restores walk mode.
    expect(ctrl.launchFromRimPort()).toBe(true);
    portPosted.length = 0;
    for (const cb of ringListeners) {
      cb({
        spec: specB,
        address: { ring: specB.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
        spawn: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        fromClass: specA.ringClass,
        toClass: specB.ringClass,
        keepView: false,
      });
    }
    expect(portPosted[0]).toEqual({ type: 'clear', ringKey: keyA });
    expect(portPosted[1]).toEqual({ type: 'clear', ringKey: keyB });
    expect(sent.filter((m) => m.type === 'setMode').map((m) => m.mode)).toEqual([
      'fly',
      'walk',
      'fly',
      'walk',
    ]);

    // 4. Jump with corrupt stored ringClass degrades gracefully without throwing,
    //    and mid-flight stop() restores pre-launch 'walk' mode.
    expect(() => ctrl.jumpToSystem('bad-class')).not.toThrow();
    expect(ctrl.launchFromRimPort()).toBe(true);
    ctrl.stop();
    expect(sent.filter((m) => m.type === 'setMode').map((m) => m.mode)).toEqual([
      'fly',
      'walk',
      'fly',
      'walk',
      'fly',
      'walk',
    ]);
  });

  it('guards stub-doc hotkeys, extreme ts0/timeS overflow, pollMs=0, duplicate bindPort, store arrays & throwing teardown', async () => {
    const { DiscoveredUniverseStore } = await import('./store.ts');
    const { spec } = ringSpecFromName('pale-span', { ringClass: 'great' });

    // Stub doc lacking querySelector must NOT ignore Shift+U (previously undefined !== null -> true).
    expect(
      shouldIgnoreSystemSpaceHotkey(
        keyEv(),
        {} as unknown as Parameters<typeof shouldIgnoreSystemSpaceHotkey>[1],
      ),
    ).toBe(false);
    expect(
      shouldIgnoreSystemSpaceHotkey(
        null as unknown as Parameters<typeof shouldIgnoreSystemSpaceHotkey>[0],
        {} as unknown as Parameters<typeof shouldIgnoreSystemSpaceHotkey>[1],
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSystemSpaceHotkey(keyEv(), {
        activeElement: null,
        documentElement: { classList: { contains: () => false } },
        querySelector: (sel: string) => (sel.includes('[hidden]') ? ({} as Element) : null),
      } as unknown as Document),
    ).toBe(true);

    // Store rejects array entries, guards non-string find, and guards malformed registerRing.
    const store = new DiscoveredUniverseStore({
      getItem: () => JSON.stringify([['array-entry'], { id: 'ok-ring', name: 'Ok Ring' }]),
      setItem: () => {},
    });
    expect(store.find(null as unknown as string)).toBeNull();
    expect(store.find('ok-ring')?.name).toBe('Ok Ring');
    const fallbackEntry = store.registerRing({ name: '   ' } as unknown as typeof spec);
    expect(fallbackEntry.id).toBe('unknown-ring');

    // Duplicate bindPort on same MessagePort registers listener only once and guards throwing ringKey.
    const portListeners: EventListener[] = [];
    const mockPort = {
      addEventListener: (_t: string, fn: EventListener) => portListeners.push(fn),
      removeEventListener: () => {},
      close: () => {},
      start: () => {},
    } as unknown as MessagePort;
    const scopeListeners: Array<(ev: MessageEvent) => void> = [];
    const baseOnRing = vi.fn();
    const hooks = attachSystemSpaceRenderBridge(
      {
        addEventListener: (_t: string, fn: (ev: MessageEvent) => void) => scopeListeners.push(fn),
      } as unknown as Parameters<typeof attachSystemSpaceRenderBridge>[0],
      { onRing: baseOnRing },
    );
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardSystemSpacePort: true, port: mockPort } } as MessageEvent);
      fn({ data: { __arcwardSystemSpacePort: true, port: mockPort } } as MessageEvent);
    }
    expect(portListeners).toHaveLength(1);
    expect(() => hooks.onRing?.({} as unknown as typeof spec)).not.toThrow();
    expect(baseOnRing).toHaveBeenCalledTimes(1);

    // Extreme ts0 + extreme timeS stay finite, pollMs=0 disables interval cleanly, and throwing stop() seams stay isolated.
    const { doc } = fakeDoc();
    const renderSnaps: SystemSpaceRenderSnapshot[] = [];
    let ringListener: ((next: unknown) => void) | null = null;
    const ctrl = attachSystemSpace(
      {
        spec,
        address: { ring: spec.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: 1e308, s: 10, u: 5, h: 10 },
          look: [0, 0],
        }),
        readCurrentView: () => ({
          pos: { ts0: 1e308, s: 10, u: 5, h: 10 },
          look: [0, 0],
          timeS: 1e308,
          mode: 'walk',
        }),
        onRingChange: (cb) => {
          ringListener = cb as (next: unknown) => void;
          return () => {
            throw new Error('offRing threw');
          };
        },
      },
      {
        doc,
        win: {
          addEventListener: () => {},
          removeEventListener: () => {
            throw new Error('win.removeEventListener threw');
          },
        } as unknown as Window,
        pollMs: 0,
        nowMs: () => {
          throw new Error('clock threw');
        },
        storage: null,
        onRenderSnapshot: (s) => renderSnaps.push(s),
      },
    );
    const snap = renderSnaps[renderSnaps.length - 1];
    expect(snap?.camStarPosM?.every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(snap?.shadowPhaseRad)).toBe(true);
    expect(() => ringListener?.(null)).not.toThrow();
    expect(() => ctrl.stop()).not.toThrow();
  });

  it('supports M6 v2 nearest-port launch, live Float64 orbital flight, camera basis & O’Neill mirrorDeploy streaming, spin-match, and Option B safe inter-ring spawn', () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillOdd = {
      ...base,
      name: 'island-three-banded',
      ends: 'caps' as const,
      bands: 3,
      radiusM: 3_259,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
      spinMps: 180,
      rotationS: 114,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillEven = { ...oneillOdd, bands: 6 };

    // 1. Option B safe inter-ring spawn lands squarely on Land Strip 1 center (phase 0.25) for both even=6 & odd=3
    for (const cyl of [oneillEven, oneillOdd]) {
      const spawn = computeSafeInterRingSpawn(cyl);
      const absS = spawn.ts0 * 64 + spawn.s;
      const phase = ((absS / cyl.circumferenceM) * 3) % 1;
      expect(phase).toBeCloseTo(0.25, 2);
    }

    const { doc } = fakeDoc();
    const winListeners = new Map<string, Set<EventListener>>();
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const renderSnaps: SystemSpaceRenderSnapshot[] = [];
    const ctrl = attachSystemSpace(
      {
        spec: oneillOdd,
        address: {
          ring: oneillOdd.name,
          overrides: { ends: 'caps', bands: 3 },
          flags: [SYSTEM_SPACE_FLAG],
        },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => ({ tick: 1, pos: { ts0: 26, s: 44, u: 0, h: 10 }, look: [0, 0] }),
        readCurrentView: () => ({
          pos: { ts0: 26, s: 44, u: 0, h: 10 },
          look: [0, 0],
          timeS: 5,
          mode: 'walk',
        }),
        onRingChange: () => () => {},
        sim: {
          send: () => {},
          on: () => () => {},
        } as unknown as NonNullable<Parameters<typeof attachSystemSpace>[0]['sim']>,
      },
      {
        doc,
        win,
        pollMs: 0,
        storage: null,
        onRenderSnapshot: (s) => renderSnaps.push(s),
      },
    );

    // 2. Launch into whole-ring-reveal streams unit orthonormal camForward/camRight/camUp + mirrorDeploy = 1
    expect(ctrl.launchFromRimPort()).toBe(true);
    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('whole-ring-reveal');

    const startTelem = ctrl.getOrbitalTelemetry();
    expect(startTelem.active).toBe(true);
    expect(startTelem.mirrorDeploy).toBe(1);
    const snap = renderSnaps[renderSnaps.length - 1];
    expect(snap?.mirrorDeploy).toBe(1);
    expect(snap?.camForward?.length).toBe(3);
    expect(snap?.camRight?.length).toBe(3);
    expect(snap?.camUp?.length).toBe(3);
    const fLen = Math.hypot(
      snap?.camForward?.[0] ?? 0,
      snap?.camForward?.[1] ?? 0,
      snap?.camForward?.[2] ?? 0,
    );
    expect(fLen).toBeCloseTo(1, 6);

    // 3. Live Float64 orbital flight integrates thrust + boost + camera yaw and moves shipStarPosM
    ctrl.setOrbitalControls({ forward: 1, strafe: 0.5, boost: true, yawRate: 0.5 });
    for (let i = 0; i < 8; i++) ctrl.stepFlight(0.25);
    const movedTelem = ctrl.getOrbitalTelemetry();
    const movedDist = Math.hypot(
      movedTelem.shipStarPosM[0] - startTelem.shipStarPosM[0],
      movedTelem.shipStarPosM[1] - startTelem.shipStarPosM[1],
      movedTelem.shipStarPosM[2] - startTelem.shipStarPosM[2],
    );
    expect(movedDist).toBeGreaterThan(100);

    // 4. Assisted spin-match converges velocity back to target port spin velocity
    ctrl.setOrbitalControls({
      forward: 0,
      strafe: 0,
      boost: false,
      matchRingSpin: true,
    });
    for (let i = 0; i < 20; i++) ctrl.stepFlight(0.25);
    expect(ctrl.getOrbitalTelemetry().spinMatched).toBe(true);

    // 5. Return entry glides smoothly back to on-ring dock and cleans up key listeners on stop()
    expect(ctrl.returnToRimPort()).toBe(true);
    for (let i = 0; i < Math.ceil(SYSTEM_SPACE_RETURN_DURATION_S / 0.25) + 1; i++) {
      ctrl.stepFlight(0.25);
    }
    expect(ctrl.mode).toBe('on-ring');
    ctrl.stop();
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(winListeners.get('keyup')?.size ?? 0).toBe(0);
    expect(winListeners.get('blur')?.size ?? 0).toBe(0);
  });

  it('supports M6 v3 craft-flight-envelope coupling across all 5 regimes, O’Neill even/odd/omitted 3L+3W 45° mirrors, additive render-event fields, body.aw-clean & forced-colors hygiene', () => {
    const base = ringSpecFromName('salt-reef', { ringClass: 'bishop' }).spec;
    const oneillEven = {
      ...base,
      name: 'island-three-even',
      ends: 'caps' as const,
      bands: 6,
      radiusM: 3_259,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 0,
      spinMps: 180,
      rotationS: 114,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillOdd = { ...oneillEven, name: 'island-three-odd', bands: 3 };
    const oneillOmitted = { ...oneillEven, name: 'island-three-omitted', bands: undefined };

    // 1. Even 6, odd 3, AND omitted bands on oneill-banded-v1 all normalize to 3L+3W (45° mirror bank)
    expect(normalizeSystemSpaceOptionBBandPairs(base)).toBe(0);
    for (const cyl of [oneillEven, oneillOdd, oneillOmitted]) {
      expect(normalizeSystemSpaceOptionBBandPairs(cyl)).toBe(3);
      const ext = resolveSystemSpaceOneillExterior(cyl, 'whole-ring-reveal', null);
      expect(ext.bandPairs).toBe(3);
      expect(ext.mirrorDeploy).toBe(1);
      expect(ext.mirrorBankDeg).toBe(SYSTEM_SPACE_ONEILL_MIRROR_BANK_DEG);
      expect(ext.axialZeroGActive).toBe(true);
      expect(ext.axialCeilingM).toBe(Math.floor(cyl.radiusM * 0.85));
      const spawn = computeSafeInterRingSpawn(cyl);
      const phase = (((spawn.ts0 * 64 + spawn.s) / cyl.circumferenceM) * 3) % 1;
      expect(phase).toBeCloseTo(0.25, 2);
    }

    // 2. All 5 #3410 regimes sanitize cleanly; invalid payloads return null
    expect(sanitizeSystemSpaceCraftEnvelope(null)).toBeNull();
    expect(sanitizeSystemSpaceCraftEnvelope({ regime: 'invalid' })).toBeNull();
    for (const regime of [
      'surface-aero',
      'stratosphere-blend',
      'exosphere-rcs',
      'orbital-handoff',
      'oneill-axial-lowg',
    ] as const) {
      const snap = sanitizeSystemSpaceCraftEnvelope({
        regime,
        altitudeM: 24_000,
        aeroAuthority: 0.4,
        rcsAuthority: 0.6,
        localGravityG: 0.9,
        orbitalHandoffReady: regime === 'orbital-handoff',
      });
      expect(snap?.regime).toBe(regime);
      expect(formatSystemSpaceCraftRegime(regime).length).toBeGreaterThan(4);
    }

    // 3. Passive WeakSet doc->win deduplicated craft-flight-envelope listener + additive render fields
    const { doc, listeners: docListeners } = fakeDoc();
    const winListeners = new Map<string, Set<EventListener>>();
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const ringCallbacks: Array<(next: unknown) => void> = [];
    const renderSnaps: SystemSpaceRenderSnapshot[] = [];
    const ctrl = attachSystemSpace(
      {
        spec: base,
        address: { ring: base.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 10, u: 0, h: 10 }, look: [0, 0] }),
        readCurrentView: () => ({
          pos: { ts0: 0, s: 10, u: 0, h: 10 },
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
        }),
        onRingChange: (cb) => {
          ringCallbacks.push(cb as (next: unknown) => void);
          return () => {
            ringCallbacks.length = 0;
          };
        },
        sim: {
          send: () => {},
          on: () => () => {},
        } as unknown as NonNullable<Parameters<typeof attachSystemSpace>[0]['sim']>,
      },
      {
        doc,
        win,
        pollMs: 0,
        storage: null,
        onRenderSnapshot: (s) => renderSnaps.push(s),
      },
    );

    // Idle on open ring -> jump sequence strip hidden
    expect(ctrl.getJumpSequenceStatus().visible).toBe(false);

    // Same Event object bubbling doc -> win updates state exactly once
    const beforeCount = renderSnaps.length;
    const handoffEv = {
      detail: {
        regime: 'orbital-handoff',
        altitudeM: 50_200,
        aeroAuthority: 0,
        rcsAuthority: 1,
        localGravityG: 0.96,
        orbitalHandoffReady: true,
        isOneillCylinder: false,
        ceilingExceeded: false,
        overOptionBWindow: false,
        landingSafe: true,
        landingWarning: null,
      },
    } as unknown as Event;
    for (const fn of [...(docListeners.get(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT) ?? [])])
      fn(handoffEv);
    for (const fn of [...(winListeners.get(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT) ?? [])])
      fn(handoffEv);
    expect(renderSnaps.length).toBe(beforeCount + 1);
    expect(ctrl.craftEnvelope?.regime).toBe('orbital-handoff');
    const latestSnap = renderSnaps[renderSnaps.length - 1];
    expect(latestSnap?.orbitalHandoffReady).toBe(true);
    expect(latestSnap?.craftRegime).toBe('orbital-handoff');
    expect(latestSnap?.plumeClimbPhase).toBe('pre-handoff');
    expect(latestSnap?.gateApproach01).toBeGreaterThan(0);

    // Ring change to O'Neill Option B with omitted bands clears stale envelope & exposes 3L+3W 45° mirrors
    for (const cb of ringCallbacks) cb({ spec: oneillOmitted });
    expect(ctrl.craftEnvelope).toBeNull();
    const oneillSnap = renderSnaps[renderSnaps.length - 1];
    expect(oneillSnap?.oneillBandPairs).toBe(3);
    expect(oneillSnap?.mirrorDeploy).toBe(1);
    expect(oneillSnap?.mirrorBankDeg).toBe(45);
    expect(oneillSnap?.axialZeroGRadiusM).toBe(oneillOmitted.radiusM);

    const seq = evaluateSystemSpaceJumpSequence({
      spec: oneillOmitted,
      mode: 'rim-launch',
      launchArcProgress: 0.5,
      gateNearby: true,
      nearestPortDistM: 12_000,
      spinMatched: false,
      envelope: null,
    });
    expect(seq.plumePhase).toBe('plume-burn');
    expect(seq.badgeState).toBe('climb');

    // Hotkey Clean View (body.aw-clean) & IME (isComposing / keyCode 229) guards
    const cleanBodyDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(
      shouldIgnoreSystemSpaceHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: true,
          target: null,
        },
        cleanBodyDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSystemSpaceHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: true,
          isComposing: true,
          target: null,
        },
        doc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSystemSpaceHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: true,
          keyCode: 229,
          target: null,
        },
        doc,
      ),
    ).toBe(true);

    // CSS hygiene: zero !important, body.aw-clean, full forced-colors separation
    expect(SYSTEM_SPACE_V3_CSS).not.toContain('!important');
    expect(SYSTEM_SPACE_V3_CSS).toContain('body.aw-clean .aw-ss-v3-strip');
    expect(SYSTEM_SPACE_V3_CSS).toContain('ButtonFace');
    expect(SYSTEM_SPACE_V3_CSS).toContain('GrayText');

    // stop() detaches all listeners cleanly
    ctrl.stop();
    expect(docListeners.get(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT)?.size ?? 0).toBe(0);
    expect(winListeners.get(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT)?.size ?? 0).toBe(0);
    expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
  });

  it('hardens Option A/open-ring gates, prototype/array payload sanitization, store payload cap, and v4 mobile/Clean View/forced-colors CSS invariants', () => {
    const base = ringSpecFromName('salt-reef', { ringClass: 'bishop' }).spec;

    // 1. Explicit Option A (bands: 1) AND open rings (ends !== 'caps') NEVER return 3L+3W even on oneill-banded-v1
    const explicitOptionA = {
      ...base,
      ends: 'caps' as const,
      bands: 1,
      generator: 'oneill-banded-v1' as const,
    };
    expect(normalizeSystemSpaceOptionBBandPairs(explicitOptionA)).toBe(0);
    const optionAExt = resolveSystemSpaceOneillExterior(explicitOptionA, 'on-ring', null);
    expect(optionAExt.isOneillCylinder).toBe(true);
    expect(optionAExt.bandPairs).toBe(0);
    expect(optionAExt.mirrorDeploy).toBe(0);
    expect(optionAExt.mirrorBankDeg).toBe(0);

    const openRingWithBandedGen = {
      ...base,
      ends: 'rim' as const,
      bands: undefined,
      generator: 'oneill-banded-v1' as const,
    };
    expect(normalizeSystemSpaceOptionBBandPairs(openRingWithBandedGen)).toBe(0);
    const openExt = resolveSystemSpaceOneillExterior(openRingWithBandedGen, 'on-ring', null);
    expect(openExt.isOneillCylinder).toBe(false);
    expect(openExt.bandPairs).toBe(0);
    expect(openExt.mirrorDeploy).toBe(0);

    // NaN bands on closed ends:'caps' + mixed-case ' ONEILL-BANDED-V1 ' defaults cleanly to 3 pairs
    const nanBandedCaps = {
      ...base,
      ends: 'caps' as const,
      bands: Number.NaN,
      generator: ' ONEILL-BANDED-V1 ' as RingSpec['generator'],
    };
    expect(normalizeSystemSpaceOptionBBandPairs(nanBandedCaps)).toBe(3);

    // 2. Prototype-chain & array payloads rejected/isolated in sanitizeSystemSpaceCraftEnvelope
    const arrWithRegime = Object.assign([], { regime: 'orbital-handoff', altitudeM: 60_000 });
    expect(sanitizeSystemSpaceCraftEnvelope(arrWithRegime)).toBeNull();
    const protoDetail = Object.create({
      regime: 'orbital-handoff',
      altitudeM: 55_000,
      orbitalHandoffReady: true,
    });
    expect(sanitizeSystemSpaceCraftEnvelope(protoDetail)).toBeNull();
    const ownRegimeProtoFields = Object.assign(
      Object.create({
        altitudeM: 99_999,
        orbitalHandoffReady: true,
        landingSafe: false,
        landingWarning: 'inherited-spoof',
      }),
      { regime: 'surface-aero' },
    );
    const cleanSnap = sanitizeSystemSpaceCraftEnvelope(ownRegimeProtoFields);
    expect(cleanSnap).not.toBeNull();
    expect(cleanSnap?.altitudeM).toBe(0);
    expect(cleanSnap?.orbitalHandoffReady).toBe(false);
    expect(cleanSnap?.landingSafe).toBe(true);
    expect(cleanSnap?.landingWarning).toBeNull();

    // 3. DiscoveredUniverseStore caps oversized raw storage blobs & supports /w/ addresses safely
    const bigRaw = JSON.stringify([
      {
        id: 'oversized-ring',
        name: 'Oversized Ring',
        starClass: 'yellow',
        ringClass: 'great',
        address: `/r/${'a'.repeat(MAX_UNIVERSE_STORAGE_BYTES + 128)}`,
      },
    ]);
    expect(bigRaw.length).toBeGreaterThan(MAX_UNIVERSE_STORAGE_BYTES);
    const oversizedStore = new DiscoveredUniverseStore({
      getItem: (k) => (k === UNIVERSE_STORE_KEY ? bigRaw : null),
      setItem: () => {},
    });
    expect(oversizedStore.find('oversized-ring')).toBeNull();

    const validRaw = JSON.stringify([
      {
        id: 'shared-oasis',
        name: 'Shared Oasis',
        starClass: 'white',
        ringClass: 'orbital',
        address: '/w/shared-oasis?class=orbital',
        gateLinked: true,
        discovered: true,
      },
      {
        id: 'unsafe-addr',
        name: 'Unsafe Addr',
        address: 'javascript:alert(1)',
      },
    ]);
    const safeStore = new DiscoveredUniverseStore({
      getItem: (k) => (k === UNIVERSE_STORE_KEY ? validRaw : null),
      setItem: () => {},
    });
    expect(safeStore.find('shared-oasis')?.address).toBe('/w/shared-oasis?class=orbital');
    expect(safeStore.find('unsafe-addr')?.address).toBe('/r/unsafe-addr');

    // 4. Prototype-spoofed / array UNIVERSE_CHART_ACTION_EVENT payloads are ignored safely
    const { doc } = fakeDoc();
    const ringUpdates: unknown[] = [];
    const ctrl = attachSystemSpace(
      {
        spec: base,
        address: { ring: base.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => ({ tick: 1, pos: { ts0: 1e305, s: 12, u: 0, h: 10 }, look: [0, 0] }),
        readCurrentView: () => ({
          pos: { ts0: 1e305, s: 12, u: 0, h: 10 },
          look: [0, 0],
          timeS: 4,
          mode: 'walk',
        }),
        onRingChange: () => () => {},
        sim: { send: () => {}, on: () => () => {} } as unknown as NonNullable<
          Parameters<typeof attachSystemSpace>[0]['sim']
        >,
        updateRing: (next) => ringUpdates.push(next),
      },
      { doc, pollMs: 0, storage: null },
    );
    const protoAction = Object.create({ action: 'jump-system', systemId: 'pale-span' });
    doc.dispatchEvent(new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, { detail: protoAction }));
    doc.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_ACTION_EVENT, {
        detail: Object.assign([], { action: 'jump-system', systemId: 'pale-span' }),
      }),
    );
    expect(ringUpdates).toHaveLength(0);
    // Extreme ts0 = 1e305 produces finite orbital telemetry without NaN
    expect(ctrl.launchFromRimPort()).toBe(true);
    ctrl.stepFlight(0.25);
    const extremeTelem = ctrl.getOrbitalTelemetry();
    expect(extremeTelem.shipStarPosM.every(Number.isFinite)).toBe(true);
    expect(extremeTelem.shipStarVelMps.every(Number.isFinite)).toBe(true);
    ctrl.stop();

    // 5. CSS v4 hygiene: all 5 Clean View selectors (strip & dialog), mobile clamp, HUD yields, forced-color-adjust: auto last
    expect(SYSTEM_SPACE_V3_CSS).not.toContain('!important');
    for (const sel of [
      'html.aw-clean .aw-ss-v3-strip',
      'body.aw-clean .aw-ss-v3-strip',
      '.aw-clean .aw-ss-v3-strip',
      '.aw-ui.aw-clean .aw-ss-v3-strip',
      'body:has(.aw-ui.aw-clean) .aw-ss-v3-strip',
      'html.aw-clean dialog.aw-uchart-dialog',
      'body.aw-clean dialog.aw-uchart-dialog',
      '.aw-clean dialog.aw-uchart-dialog',
      '.aw-ui.aw-clean dialog.aw-uchart-dialog',
      'body:has(.aw-ui.aw-clean) dialog.aw-uchart-dialog',
      ':where(body:has(.aw-live-presence:not([hidden]))) dialog.aw-uchart-dialog',
      ':where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-uchart-dialog',
      '@media (max-width: 600px)',
      'forced-color-adjust: auto;',
    ]) {
      expect(SYSTEM_SPACE_V3_CSS).toContain(sel);
    }
    const mobileIdx = SYSTEM_SPACE_V3_CSS.indexOf('@media (max-width: 600px)');
    const forcedIdx = SYSTEM_SPACE_V3_CSS.indexOf('@media (forced-colors: active)');
    expect(mobileIdx).toBeGreaterThan(-1);
    expect(forcedIdx).toBeGreaterThan(mobileIdx);
    const forcedBlock = SYSTEM_SPACE_V3_CSS.slice(forcedIdx);
    expect(forcedBlock).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/);
  });

  it('preserves terrainVersion=2 across Orrery jumpToSystem while leaving v1 omitted (#7010)', () => {
    const v2Base = ringSpecFromName(
      'salt-reef',
      { ringClass: 'small' },
      { terrainVersion: 2 },
    ).spec;
    const { doc } = fakeDoc();
    const updates: Array<{ spec: RingSpec }> = [];
    const ctrlV2 = attachSystemSpace(
      {
        spec: v2Base,
        address: { ring: v2Base.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 12, u: 0, h: 10 }, look: [0, 0] }),
        readCurrentView: () => ({
          pos: { ts0: 0, s: 12, u: 0, h: 10 },
          look: [0, 0],
          timeS: 4,
          mode: 'walk',
        }),
        onRingChange: () => () => {},
        sim: { send: () => {}, on: () => () => {} } as unknown as NonNullable<
          Parameters<typeof attachSystemSpace>[0]['sim']
        >,
        updateRing: (next) => updates.push(next),
      },
      { doc, pollMs: 0, storage: null },
    );
    expect(ctrlV2.jumpToSystem('pale-span', 'gate')).toBe(true);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.spec.name).toBe('pale-span');
    expect(updates[0]?.spec.terrainVersion).toBe(2);
    ctrlV2.stop();

    const v1Base = ringSpecFromName('salt-reef', { ringClass: 'small' }).spec;
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'location');
    try {
      const updatesV1: Array<{ spec: RingSpec }> = [];
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: { search: '?terrainVersion=1' },
      });
      const ctrlV1 = attachSystemSpace(
        {
          spec: v1Base,
          address: { ring: v1Base.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
          flags: [SYSTEM_SPACE_FLAG],
          readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 12, u: 0, h: 10 }, look: [0, 0] }),
          readCurrentView: () => ({
            pos: { ts0: 0, s: 12, u: 0, h: 10 },
            look: [0, 0],
            timeS: 4,
            mode: 'walk',
          }),
          onRingChange: () => () => {},
          sim: { send: () => {}, on: () => () => {} } as unknown as NonNullable<
            Parameters<typeof attachSystemSpace>[0]['sim']
          >,
          updateRing: (next) => updatesV1.push(next),
        },
        { doc, pollMs: 0, storage: null },
      );
      expect(ctrlV1.jumpToSystem('pale-span', 'jump-drive')).toBe(true);
      expect(updatesV1[0]?.spec.terrainVersion).toBeUndefined();
      ctrlV1.stop();

      const updatesQueryV2: Array<{ spec: RingSpec }> = [];
      Object.defineProperty(globalThis, 'location', {
        configurable: true,
        value: { search: '?class=small&terrainVersion=2' },
      });
      const ctrlQueryV2 = attachSystemSpace(
        {
          spec: v1Base,
          address: { ring: v1Base.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
          flags: [SYSTEM_SPACE_FLAG],
          readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 12, u: 0, h: 10 }, look: [0, 0] }),
          readCurrentView: () => ({
            pos: { ts0: 0, s: 12, u: 0, h: 10 },
            look: [0, 0],
            timeS: 4,
            mode: 'walk',
          }),
          onRingChange: () => () => {},
          sim: { send: () => {}, on: () => () => {} } as unknown as NonNullable<
            Parameters<typeof attachSystemSpace>[0]['sim']
          >,
          updateRing: (next) => updatesQueryV2.push(next),
        },
        { doc, pollMs: 0, storage: null },
      );
      expect(ctrlQueryV2.jumpToSystem('pale-span', 'gate')).toBe(true);
      expect(updatesQueryV2[0]?.spec.terrainVersion).toBe(2);
      ctrlQueryV2.stop();
    } finally {
      if (prevDesc) {
        Object.defineProperty(globalThis, 'location', prevDesc);
      } else {
        delete (globalThis as { location?: unknown }).location;
      }
    }
  });
});
