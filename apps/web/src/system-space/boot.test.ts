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
import { attachSystemSpace, shouldIgnoreSystemSpaceHotkey } from './boot.ts';
import {
  attachSystemSpaceRenderBridge,
  createSystemSpaceSender,
  type SystemSpaceRenderSnapshot,
} from './render-bridge.ts';
import { DiscoveredUniverseStore } from './store.ts';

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
        querySelector: () => ({}) as Element,
      } as unknown as Document),
    ).toBe(true);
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
    sender.send(rk, { active: true, blendAlpha: 0.75, camStarPosM: [1, 2, 3] }, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(applied.some((s) => s?.active === true && s.blendAlpha === 0.75)).toBe(true);
    expect(reducedFlags).toContain(true);

    sender.clear(rk);
    await new Promise((r) => setTimeout(r, 10));
    expect(applied[applied.length - 1]).toBeNull();
    sender.close();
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

  it('hardens stub-doc Shift+U, store clone/prototype guards, idempotent bindPort, and throwing hooks', () => {
    const minimalDoc = new EventTarget() as unknown as Document;
    expect(shouldIgnoreSystemSpaceHotkey(keyEv(), minimalDoc)).toBe(false);

    // DiscoveredUniverseStore rejects prototype IDs & arrays, sanitizes CR/LF addresses, and clones outputs.
    const store = new DiscoveredUniverseStore({
      getItem: () =>
        JSON.stringify([
          { id: '__proto__', name: 'Evil', ringClass: 'great' },
          { id: 'constructor', name: 'Bad', ringClass: 'great' },
          {
            id: 'clean-sys',
            name: 'Clean',
            ringClass: 'orbital',
            address: '/r/bad\r\nheader',
          },
        ]),
      setItem: () => {},
    });
    expect(store.find('__proto__')).toBeNull();
    expect(store.find('constructor')).toBeNull();
    const cleanEntry = store.find('clean-sys');
    expect(cleanEntry?.address).toBe('/r/clean-sys');
    if (cleanEntry) (cleanEntry as { name: string }).name = 'Mutated';
    expect(store.find('clean-sys')?.name).toBe('Clean');

    // attachSystemSpaceRenderBridge deduplicates same-port binds & rejects invalid setState shapes.
    const scope = new EventTarget();
    const hooks = attachSystemSpaceRenderBridge(scope as never);
    let addCalls = 0;
    const msgListeners: Array<(ev: MessageEvent) => void> = [];
    const fakePort = {
      addEventListener(_t: string, fn: (ev: MessageEvent) => void) {
        addCalls++;
        msgListeners.push(fn);
      },
      removeEventListener() {},
      start() {},
      close() {},
    } as unknown as MessagePort;
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardSystemSpacePort: true, port: fakePort },
      }),
    );
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardSystemSpacePort: true, port: fakePort },
      }),
    );
    expect(addCalls).toBe(1);

    const states: Array<SystemSpaceRenderSnapshot | null> = [];
    const { spec } = ringSpecFromName('salt-reef', { ringClass: 'small', radiusM: 5_000_000 });
    hooks.onPasses?.(
      [
        {
          name: 'system-space',
          order: 100,
          init: async () => {},
          encode: () => {},
          destroy: () => {},
          setSystemState(s: SystemSpaceRenderSnapshot | null) {
            states.push(s);
          },
        } as never,
      ],
      spec,
    );
    for (const h of msgListeners) {
      h({ data: { type: 'setState', ringKey: 'k', snapshot: [] } } as MessageEvent);
    }
    expect(states.at(-1)).toBeNull();

    // Throwing readCurrentView / onRenderSnapshot / doc.dispatchEvent / sim hooks stay isolated.
    const { doc } = fakeDoc();
    doc.dispatchEvent = () => {
      throw new Error('dom boom');
    };
    const ctrl = attachSystemSpace(
      {
        spec,
        address: { ring: spec.name, overrides: {}, flags: [SYSTEM_SPACE_FLAG] },
        flags: [SYSTEM_SPACE_FLAG],
        readLiveView: () => {
          throw new Error('live boom');
        },
        readCurrentView: () => {
          throw new Error('view boom');
        },
        onRingChange: () => () => {
          throw new Error('offRing boom');
        },
      },
      {
        doc,
        pollMs: 0,
        enableAudio: false,
        storage: null,
        onRenderSnapshot: () => {
          throw new Error('snap cb boom');
        },
      },
    );
    expect(() => ctrl.sampleNow()).not.toThrow();
    expect(() => ctrl.stop()).not.toThrow();
  });
});
