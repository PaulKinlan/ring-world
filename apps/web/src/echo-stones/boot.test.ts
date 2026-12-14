import type {
  EchoCadence,
  EchoStonePlayer,
  EchoStoneTriggerRequest,
  EchoTimbre,
} from '@arcward/audio';
import type { RingPos, RingSpec, SimToMain, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { type EchoStoneSnapshot, RingEchoStoneLog } from '@arcward/sim';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  type AudioCaptionCue,
  ECHO_STONES_ACTION_EVENT,
  ECHO_STONES_DATASET_KEY,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
  type EchoStonesActionDetail,
  type EchoStonesPanelDetail,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import echoStonesFlag from '../flags/echo-stones.ts';
import {
  attachEchoStones,
  isEchoStoneRingSilent,
  isWebEchoStonePosOnOptionBWindow,
  resolveWebEchoStoneOptionBPairs,
  shouldIgnoreEchoStoneHotkey,
  WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN,
  WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD,
  wrapWebEchoStoneAbsS,
} from './boot.ts';
import { dropModeratedPlacements } from './shared-placements.ts';
import type { EchoStoneStore } from './store.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

it('drops legacy and opaque shared placements but never a private ID', () => {
  const { spec } = ringSpecFromName('amber-reach');
  const log = new RingEchoStoneLog(ringKey(spec));
  const { store, saved } = makeMockStore();
  for (const id of ['es:1', 'es:explorer-local:2', 'es:12345678-1234-4567-89ab-0123456789ab']) {
    log.applyPlace(
      { ts0: 0, s: 500, u: 0, h: 0 },
      'crystal',
      'beacon',
      { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'compass' },
      0,
      spec.circumferenceM,
      'explorer-local',
      id,
    );
  }
  expect(log.count).toBe(3);
  dropModeratedPlacements(
    log,
    { sharedMode: true, ringKey: log.ringKey, isStoneRemoved: () => true },
    store,
    1,
  );
  expect(saved.at(-1)?.stones.map((s) => s.id)).toEqual(['es:1']);
});

class FakeDoc extends EventTarget {
  documentElement = {
    dataset: {} as Record<string, string>,
    classList: { contains: (cls: string) => cls === 'aw-clean' && this.cleanRoot },
  };
  body = {
    classList: { contains: (cls: string) => cls === 'aw-clean' && this.cleanBody },
  };
  activeElement: Element | null = null;
  cleanRoot = false;
  cleanBody = false;
  cleanUi = false;
  openDialog = false;

  querySelector(sel: string): Element | null {
    if (sel === 'dialog[open]') return this.openDialog ? ({} as Element) : null;
    if (sel === '.aw-ui.aw-clean') return this.cleanUi ? ({} as Element) : null;
    return null;
  }
}

class FakeWin extends EventTarget {
  keydownCalls = 0;

  dispatchKey(init: Record<string, unknown>) {
    let prevented = false;
    const { target: targetOverride, ...rest } = init;
    const ev = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyN',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      ...rest,
    });
    if (targetOverride !== undefined) {
      Object.defineProperty(ev, 'target', { value: targetOverride, configurable: true });
    }
    const origPrevent = ev.preventDefault.bind(ev);
    ev.preventDefault = () => {
      prevented = true;
      origPrevent();
    };
    this.dispatchEvent(ev);
    return prevented;
  }
}

function makeFakePlayer() {
  const calls: string[] = [];
  const spatialUpdates: Array<Record<string, unknown>> = [];
  let playing = false;
  let disposed = false;

  const player: EchoStonePlayer = {
    ready: Promise.resolve(),
    get isPlaying() {
      return playing;
    },
    get activeStrikeCount() {
      return 0;
    },
    get disposed() {
      return disposed;
    },
    warmup: () => Promise.resolve(),
    preview(first: EchoStoneTriggerRequest | EchoTimbre, cadence?: EchoCadence) {
      const t = typeof first === 'string' ? first : first.timbre;
      const c = typeof first === 'string' ? (cadence ?? 'beacon') : first.cadence;
      calls.push(`preview:${t}:${c}`);
    },
    play(first: EchoStoneTriggerRequest | EchoTimbre, cadence?: EchoCadence) {
      playing = true;
      const t = typeof first === 'string' ? first : first.timbre;
      const c = typeof first === 'string' ? (cadence ?? 'beacon') : first.cadence;
      calls.push(`play:${t}:${c}`);
    },
    strike() {
      return { id: 0, active: false, release() {} };
    },
    release() {},
    stop() {
      playing = false;
      calls.push('stop');
    },
    updateSpatial(params) {
      spatialUpdates.push({ ...params });
      return {
        duckGain: playing ? 0.42 : 1,
        humLevel: 0.02,
        activeProgress: 0.1,
        direction: 'center' as const,
      };
    },
    setVolume() {},
    getOutputLatencyMs: () => 0,
    getDuckGain: () => (playing ? 0.42 : 1),
    getFrame: () => ({
      duckGain: playing ? 0.42 : 1,
      humLevel: 0.02,
      activeProgress: 0.1,
      direction: 'center' as const,
    }),
    dispose() {
      disposed = true;
      playing = false;
      calls.push('dispose');
    },
  };

  return { player, calls, spatialUpdates, isDisposed: () => disposed };
}

function makeMockStore(overrides: Partial<EchoStoneStore> = {}) {
  const saved: EchoStoneSnapshot[] = [];
  let flushed = 0;
  let disposed = 0;

  const store: EchoStoneStore = {
    backend: () => 'memory',
    load: async () => null,
    save(snap) {
      saved.push(snap);
    },
    async flush() {
      flushed++;
    },
    dispose() {
      disposed++;
    },
    ...overrides,
  };

  return {
    store,
    saved,
    getFlushed: () => flushed,
    getDisposed: () => disposed,
  };
}

function makeMockApp(
  spec: RingSpec | undefined,
  initialPos: RingPos,
  opts: { withCurrentView?: boolean; initialLook?: [number, number] } = {},
) {
  let pos = initialPos;
  let look: [number, number] = opts.initialLook ?? [0, 0];
  let timeS = 20;
  let tick = 1200;
  let exitCalls = 0;

  const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
  const ringListeners = new Set<(next: AppRingUpdate) => void>();

  const app = {
    spec,
    sim: {
      on(type: string, cb: (m: never) => void) {
        if (type === 'view') {
          viewListeners.add(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
          return () =>
            viewListeners.delete(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
        }
        return () => {};
      },
      send() {},
    } as unknown as NonNullable<App['sim']>,
    address: { ring: spec?.name ?? 'amber-reach', overrides: {}, flags: ['echo-stones'] },
    readLiveView: () => ({ tick, pos, look }),
    ...(opts.withCurrentView !== false
      ? { readCurrentView: () => ({ pos, look, timeS, mode: 'walk' as const }) }
      : {}),
    onRingChange: (cb: (next: AppRingUpdate) => void) => {
      ringListeners.add(cb);
      return () => ringListeners.delete(cb);
    },
    exitPointerLock: () => {
      exitCalls++;
    },
  } as unknown as App;

  return {
    app,
    getExitCalls: () => exitCalls,
    viewListenerCount: () => viewListeners.size,
    ringListenerCount: () => ringListeners.size,
    emitView(nextPos: RingPos, nextTimeS = timeS, nextLook: [number, number] = [0, 0]) {
      pos = nextPos;
      timeS = nextTimeS;
      look = nextLook;
      tick = Math.floor(timeS * 60);
      for (const cb of viewListeners) {
        cb({ v: 1, type: 'view', pos, look: nextLook, timeS: nextTimeS, mode: 'walk' });
      }
    },
    emitRingChange(nextSpec: RingSpec, spawn: RingPos, lookVec: [number, number] = [0, 0]) {
      pos = spawn;
      look = lookVec;
      const update: AppRingUpdate = {
        spec: nextSpec,
        address: { ring: nextSpec.name, overrides: {}, flags: ['echo-stones'] },
        spawn,
        look: lookVec,
        timeS: 0,
        mode: 'walk',
        fromClass: spec?.ringClass ?? 'ringlet',
        toClass: nextSpec.ringClass,
        keepView: false,
      };
      for (const cb of ringListeners) cb(update);
    },
  };
}

describe('apps/web/src/echo-stones/boot lifecycle, hardening & budgets', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays dormant on bare / (spec missing) and safely cancels early lazy-flag cleanup', async () => {
    expect(echoStonesFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();

    const doc = new FakeDoc();
    const { player } = makeFakePlayer();
    const { store, getFlushed, getDisposed } = makeMockStore();
    const events: EchoStonesPanelDetail[] = [];
    doc.addEventListener(ECHO_STONES_EVENT, (ev) => {
      events.push((ev as CustomEvent<EchoStonesPanelDetail>).detail);
    });

    const harness = makeMockApp(undefined, { ts0: 0, s: 0, u: 0, h: 0 });
    const ctrl = attachEchoStones(harness.app, {
      doc: doc as unknown as Document,
      win: new FakeWin() as unknown as Window,
      store,
      player,
      policyStorage: null,
    });
    await ctrl.ready;
    expect(ctrl.playStone('missing')).toBe(false);
    ctrl.openComposer();
    expect(events.at(-1)?.active).toBe(false);

    ctrl.stop();
    expect(getFlushed()).toBeGreaterThanOrEqual(1);
    expect(getDisposed()).toBe(0);
  });

  it('guards KeyN with keyboard-guards semantics, minimal docs, and .aw-clean', () => {
    // Minimal doc without classList/querySelector/activeElement must never throw.
    const bareDoc = {} as Document;
    const cleanKey = {
      code: 'KeyN',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreEchoStoneHotkey(cleanKey, bareDoc)).toBe(false);

    const doc = new FakeDoc();
    expect(
      shouldIgnoreEchoStoneHotkey(
        { ...cleanKey, target: { tagName: 'INPUT', type: 'range' } as unknown as EventTarget },
        doc as unknown as Document,
      ),
    ).toBe(false);
    expect(
      shouldIgnoreEchoStoneHotkey(
        { ...cleanKey, target: { tagName: 'SELECT' } as unknown as EventTarget },
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreEchoStoneHotkey(
        { ...cleanKey, target: { isContentEditable: true } as unknown as EventTarget },
        doc as unknown as Document,
      ),
    ).toBe(true);

    doc.cleanUi = true;
    expect(shouldIgnoreEchoStoneHotkey(cleanKey, doc as unknown as Document)).toBe(true);
    doc.cleanUi = false;
    doc.openDialog = true;
    expect(shouldIgnoreEchoStoneHotkey(cleanKey, doc as unknown as Document)).toBe(true);
  });

  it('ignores non-finite views/spawns, recovers from rejecting store.load, and wraps spatial pan safely', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const doc = new FakeDoc();
    const win = new FakeWin();
    const { player, spatialUpdates } = makeFakePlayer();
    const { store } = makeMockStore({
      load: async () => {
        throw new Error('corrupt-idb');
      },
    });

    const events: EchoStonesPanelDetail[] = [];
    doc.addEventListener(ECHO_STONES_EVENT, (ev) => {
      events.push((ev as CustomEvent<EchoStonesPanelDetail>).detail);
    });

    const harness = makeMockApp(
      spec,
      { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      { initialLook: [Number.NaN, Number.NaN] },
    );

    const ctrl = attachEchoStones(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      player,
      policyStorage: null,
    });

    // Rejecting store.load must not surface an unhandled rejection.
    await expect(ctrl.ready).resolves.toBeUndefined();

    // Non-finite view coordinates are rejected; valid move near seam updates safely.
    harness.emitView({ ts0: 0, s: 12, u: Number.POSITIVE_INFINITY, h: 0 }, 25);
    const seamPos: RingPos = { ts0: 0, s: 10, u: 0, h: 2 };
    harness.emitView(seamPos, 26, [Number.NaN, Number.NaN]);

    const readOut = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 0,
      yaw: 9,
      pitch: 9,
      fovRad: 1,
      tick: 0,
      timeS: 0,
    } as ViewState;
    expect(events.at(-1)?.readView?.(readOut)).toBe(true);
    expect(readOut.yaw).toBe(0);
    expect(readOut.pitch).toBe(0);

    // Trigger KeyN composer & READY replay.
    expect(win.dispatchKey({ code: 'KeyN' })).toBe(true);
    expect(harness.getExitCalls()).toBe(1);
    const nonce = events.at(-1)?.openComposerNonce;
    expect(nonce).toBe(1);

    doc.dispatchEvent(new CustomEvent(ECHO_STONES_READY_EVENT));
    expect(events.at(-1)?.active).toBe(true);

    // Non-finite ring-change spawn does not poison subsequent pan/readView.
    const nextSpec = ringSpecFromName('birch-hollow', { ringClass: 'ringlet' }).spec;
    harness.emitRingChange(nextSpec, { ts0: 0, s: Number.NaN, u: 0, h: 0 }, [Number.NaN, 0]);
    expect(spatialUpdates.every((u) => Number.isFinite(u.pan as number))).toBe(true);

    ctrl.stop();
  });

  it('cancels stale async loads on rapid ring switch, isolates per-ring stores, and expires playback cleanly', async () => {
    vi.useFakeTimers();
    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('birch-hollow', { ringClass: 'ringlet' }).spec;

    const ringALog = new RingEchoStoneLog('v1:ringlet:amber-reach');
    ringALog.applyPlace(
      { ts0: 2, s: 10, u: 8, h: 1 },
      'basalt',
      'welcome',
      { direction: 'spinward', subject: 'overlook', distance: '40m', glyph: 'arch' },
      10,
      specA.circumferenceM,
    );
    const staleSnapA = ringALog.exportSnapshot();

    let resolveLoadA!: (s: EchoStoneSnapshot | null) => void;
    let loadCalls = 0;
    const { store, saved } = makeMockStore({
      load: () => {
        loadCalls++;
        if (loadCalls === 1) {
          return new Promise<EchoStoneSnapshot | null>((res) => {
            resolveLoadA = res;
          });
        }
        return Promise.resolve(null);
      },
    });

    const doc = new FakeDoc();
    const win = new FakeWin();
    const { player, calls } = makeFakePlayer();
    const harness = makeMockApp(specA, { ts0: 2, s: 10, u: 0, h: 1 });
    const panels: EchoStonesPanelDetail[] = [];
    const cues: AudioCaptionCue[] = [];
    doc.addEventListener(ECHO_STONES_EVENT, (ev) => {
      panels.push((ev as CustomEvent<EchoStonesPanelDetail>).detail);
    });
    doc.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, (ev) => {
      cues.push((ev as CustomEvent<AudioCaptionCue>).detail);
    });

    const ctrl = attachEchoStones(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      player,
      mono: true,
      policyStorage: null,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
    });

    // Switch to Ring B before Ring A finishes loading -> stale Ring A snapshot must be ignored!
    harness.emitRingChange(specB, { ts0: 0, s: 0, u: 0, h: 0 });
    resolveLoadA(staleSnapA);
    await ctrl.ready;
    await Promise.resolve();
    expect(panels.at(-1)?.totalCount).toBe(0);

    // Move beyond the 35 m spawn protection zone on Ring B, then place a stone cleanly.
    harness.emitView({ ts0: 2, s: 10, u: 0, h: 1 }, 25);
    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: {
          type: 'place',
          timbre: 'brass',
          cadence: 'beacon',
          phrase: { direction: 'spinward', subject: 'overlook', distance: '200m', glyph: 'wave' },
        },
      }),
    );
    expect(saved.length).toBe(1);
    const id = panels.at(-1)?.stones?.[0]?.id;
    expect(id).toBeTruthy();

    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: { type: 'preview', timbre: 'reed', cadence: 'mystery' },
      }),
    );
    expect(calls).toContain('preview:reed:mystery');

    expect(ctrl.playStone(id as string)).toBe(true);
    expect(cues.at(-1)?.pan).toBe(0);
    expect(panels.at(-1)?.playback?.active).toBe(true);

    // Advancing past 6 s playback duration automatically clears timer and stops player.
    await vi.advanceTimersByTimeAsync(6_500);
    expect(calls.at(-1)).toBe('stop');
    expect(panels.at(-1)?.playback).toBeNull();

    // Remove stone updates store cleanly; invalid/empty remove id is ignored safely.
    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: { type: 'remove', id: '' },
      }),
    );
    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: { type: 'remove', id: id as string },
      }),
    );
    expect(panels.at(-1)?.totalCount).toBe(0);
    expect(saved.length).toBe(2);

    // Full teardown removes dataset & all listeners cleanly.
    ctrl.stop();
    expect(doc.documentElement.dataset[ECHO_STONES_DATASET_KEY]).toBeUndefined();
    expect(harness.viewListenerCount()).toBe(0);
    expect(harness.ringListenerCount()).toBe(0);
    expect(panels.at(-1)?.active).toBe(false);

    const eventsAfterStop = panels.length;
    doc.dispatchEvent(new CustomEvent(ECHO_STONES_READY_EVENT));
    expect(win.dispatchKey({ code: 'KeyN' })).toBe(false);
    expect(panels.length).toBe(eventsAfterStop);
  });

  it('meets Rule-9 main-thread budget on spatial proximity updates', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const doc = new FakeDoc();
    const win = new FakeWin();
    const { player } = makeFakePlayer();
    const { store } = makeMockStore();
    const harness = makeMockApp(spec, { ts0: 2, s: 10, u: 0, h: 1 });

    const ctrl = attachEchoStones(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      player,
      policyStorage: null,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
    });
    await ctrl.ready;

    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: {
          type: 'place',
          timbre: 'crystal',
          cadence: 'wonder',
          phrase: { direction: 'spinward', subject: 'water', distance: '40m', glyph: 'wave' },
        },
      }),
    );

    // Real CPU budget <= 0.25 ms per view tick; 10x CI ceiling = 2.5 ms per Rule 9.
    let step = 0;
    const measured = await measureBudget(
      () => {
        step++;
        harness.emitView({ ts0: 2, s: 10 + (step % 12), u: 4, h: 1 }, 20 + step * 0.05);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    console.info(
      `[echo-stones-boot] viewTick: raw=${measured.ms.toFixed(4)} ms norm=${measured.normalisedMs.toFixed(4)} ms factor=${measured.runnerFactor.toFixed(2)}`,
    );
    expect(measured.normalisedMs).toBeLessThan(0.25 * 10);
    ctrl.stop();
  });

  it('enforces O’Neill Option B glass-bay exclusion, overflow-safe wrap, and body.aw-clean hotkey guard', async () => {
    // Pair resolution: even/odd/defaulted oneill-banded-v1 -> 3; explicit Option A & open rings -> 0.
    expect(
      resolveWebEchoStoneOptionBPairs({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolveWebEchoStoneOptionBPairs({ ends: 'caps', bands: 3, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolveWebEchoStoneOptionBPairs({
        ends: 'caps',
        bands: undefined,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(
      resolveWebEchoStoneOptionBPairs({
        ends: 'caps',
        bands: Number.NaN,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(
      resolveWebEchoStoneOptionBPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveWebEchoStoneOptionBPairs({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveWebEchoStoneOptionBPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    // Overflow-safe multi-tile wrap keeps extreme ts0 finite and inside [0, C).
    const wrapped = wrapWebEchoStoneAbsS({ ts0: 1e305, s: 12.5 }, 131_072);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(131_072);

    const baseSpec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const optionBSpec: RingSpec = {
      ...baseSpec,
      ends: 'caps',
      bands: undefined,
      generator: ' ONEILL-BANDED-V1 ',
    };
    const C = optionBSpec.circumferenceM;
    // Pair 0 spans [0, C/3): land is [margin, 0.5 - margin), window is [0.5 - margin, 1) U [0, margin).
    const landS = (C / 3) * 0.25;
    const glassS = (C / 3) * 0.75;
    const seamS = (C / 3) * (WEB_ECHO_STONE_OPTION_B_SEAM_MARGIN * 0.5);
    expect(isWebEchoStonePosOnOptionBWindow(optionBSpec, { ts0: 0, s: landS })).toBe(false);
    expect(isWebEchoStonePosOnOptionBWindow(optionBSpec, { ts0: 0, s: glassS })).toBe(true);
    expect(isWebEchoStonePosOnOptionBWindow(optionBSpec, { ts0: 0, s: seamS })).toBe(true);

    // body.aw-clean must suppress KeyN cleanly.
    const cleanDoc = new FakeDoc();
    cleanDoc.cleanBody = true;
    const keyN = {
      code: 'KeyN',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      defaultPrevented: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreEchoStoneHotkey(keyN, cleanDoc as unknown as Document)).toBe(true);

    // Placing an Echo-Stone on an Option B glass window strip is rejected with a clear status.
    const doc = new FakeDoc();
    const win = new FakeWin();
    const { player } = makeFakePlayer();
    const { store, saved } = makeMockStore();
    const panels: EchoStonesPanelDetail[] = [];
    doc.addEventListener(ECHO_STONES_EVENT, (ev) => {
      panels.push((ev as CustomEvent<EchoStonesPanelDetail>).detail);
    });

    const harness = makeMockApp(optionBSpec, { ts0: 0, s: glassS, u: 0, h: 1 });
    const ctrl = attachEchoStones(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      player,
      policyStorage: null,
      initialSpawnAnchor: { ts0: 0, s: landS, u: 0, h: 0 },
    });
    await ctrl.ready;

    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: {
          type: 'place',
          timbre: 'crystal',
          cadence: 'beacon',
          phrase: { direction: 'spinward', subject: 'overlook', distance: '40m', glyph: 'arch' },
        },
      }),
    );
    expect(saved.length).toBe(0);
    expect(panels.at(-1)?.statusMessage?.kind).toBe('error');
    expect(panels.at(-1)?.statusMessage?.text).toMatch(/glass window strip/i);

    // Inherited-prototype and array action details must be ignored safely.
    const protoDetail = Object.create({ type: 'stop' }) as EchoStonesActionDetail;
    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, { detail: protoDetail }),
    );
    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: [] as unknown as EchoStonesActionDetail,
      }),
    );
    expect(panels.at(-1)?.totalCount).toBe(0);

    // Moving onto the adjacent land strip allows placement cleanly.
    harness.emitView({ ts0: 0, s: landS + 50, u: 0, h: 1 }, 25);
    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: {
          type: 'place',
          timbre: 'brass',
          cadence: 'welcome',
          phrase: { direction: 'spinward', subject: 'overlook', distance: '40m', glyph: 'arch' },
        },
      }),
    );
    expect(saved.length).toBe(1);
    expect(panels.at(-1)?.totalCount).toBe(1);
    ctrl.stop();
  });

  it('silences acoustic playback, auto-play, and proximity hum on airless vacuum and wrecked rings', async () => {
    const baseSpec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const vacuumSpec: RingSpec = {
      ...baseSpec,
      atmosphere: { ...baseSpec.atmosphere, density: WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD },
    };
    const wreckedSpec: RingSpec = {
      ...baseSpec,
      condition: 'wrecked',
    };
    expect(isEchoStoneRingSilent(baseSpec)).toBe(false);
    expect(isEchoStoneRingSilent(vacuumSpec)).toBe(true);
    expect(isEchoStoneRingSilent(wreckedSpec)).toBe(true);

    const rk = `v1:${vacuumSpec.ringClass}:${vacuumSpec.name}`;
    const preLog = new RingEchoStoneLog(rk);
    const placed = preLog.applyPlace(
      { ts0: 2, s: 10, u: 0, h: 1 },
      'basalt',
      'warning',
      { direction: 'here', subject: 'ruin', distance: 'near', glyph: 'arch' },
      12,
      vacuumSpec.circumferenceM,
    );
    const snap = preLog.exportSnapshot();

    const doc = new FakeDoc();
    const win = new FakeWin();
    const { player, calls, spatialUpdates } = makeFakePlayer();
    const { store } = makeMockStore({ load: async () => snap });
    const cues: AudioCaptionCue[] = [];
    doc.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, (ev) => {
      cues.push((ev as CustomEvent<AudioCaptionCue>).detail);
    });

    const harness = makeMockApp(vacuumSpec, { ts0: 2, s: 10, u: 0, h: 1 });
    const ctrl = attachEchoStones(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      player,
      policyStorage: { getItem: () => 'auto', setItem: () => {} },
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
    });
    await ctrl.ready;

    // Auto-play and manual playStone must remain completely silent on vacuum rings.
    harness.emitView({ ts0: 2, s: 10, u: 0, h: 1 }, 26);
    expect(ctrl.playStone(placed.stone.id)).toBe(false);
    expect(calls.some((c) => c.startsWith('play:'))).toBe(false);
    expect(cues.length).toBe(0);
    expect(spatialUpdates.length).toBeGreaterThan(0);
    expect(spatialUpdates.every((u) => u.active === false && u.airDensity === 0)).toBe(true);

    // Switching to a wrecked hulk with default breathable density also stays acoustically silent.
    harness.emitRingChange(wreckedSpec, { ts0: 2, s: 10, u: 0, h: 1 });
    await Promise.resolve();
    await Promise.resolve();
    harness.emitView({ ts0: 2, s: 10, u: 0, h: 1 }, 30);
    expect(ctrl.playStone(placed.stone.id)).toBe(false);
    expect(calls.some((c) => c.startsWith('play:'))).toBe(false);
    expect(spatialUpdates.every((u) => u.active === false && u.airDensity === 0)).toBe(true);
    ctrl.stop();
  });

  it('makes ZERO fetch calls on /r/ untouched worlds across startup, movement, placement, reporting, and teardown', async () => {
    const { spec } = ringSpecFromName('amber-reach');
    const doc = new FakeDoc();
    const win = new FakeWin();
    const { player } = makeFakePlayer();
    const { store } = makeMockStore();
    const fetchSpy = vi.fn<typeof fetch>();

    const harness = makeMockApp(spec, { ts0: 0, s: 500, u: 0, h: 0 });
    const ctrl = attachEchoStones(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      player,
      policyStorage: null,
      pathname: '/r/amber-reach',
      remoteOrigin: 'https://arcward.app',
      fetchFn: fetchSpy,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
    });
    await ctrl.ready;
    expect(ctrl.remote.sharedMode).toBe(false);

    // Move across regions, place a stone, and report it — fetch must NEVER be called.
    harness.emitView({ ts0: 0, s: 2200, u: 0, h: 0 }, 25);
    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: {
          type: 'place',
          timbre: 'crystal',
          cadence: 'beacon',
          phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'compass' },
        },
      }),
    );
    const reportRes = await ctrl.reportStone('es:1', 'test');
    expect(reportRes.ok).toBe(true);
    if (reportRes.ok) expect(reportRes.localOnly).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    ctrl.stop();
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it('gives independent first shared placements distinct IDs and preserves each ID on retry', async () => {
    const { spec } = ringSpecFromName('amber-reach');
    async function firstPlacement() {
      const doc = new FakeDoc();
      const { store, saved } = makeMockStore();
      const { app } = makeMockApp(spec, { ts0: 0, s: 500, u: 0, h: 0 });
      const posted: string[] = [];
      const ctrl = attachEchoStones(app, {
        doc: doc as unknown as Document,
        win: new FakeWin() as unknown as Window,
        store,
        player: makeFakePlayer().player,
        policyStorage: null,
        pathname: '/w/amber-reach',
        remoteOrigin: 'https://arcward.app',
        remotePollIntervalMs: 0,
        fetchFn: async (_, init) => {
          if (init?.method === 'POST') posted.push(JSON.parse(String(init.body)).objectId);
          return new Response(null, { status: 503 });
        },
        initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
      });
      try {
        await ctrl.ready;
        const place = vi.spyOn(ctrl.remote, 'placeStone');
        doc.dispatchEvent(
          new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
            detail: {
              type: 'place',
              timbre: 'crystal',
              cadence: 'beacon',
              phrase: {
                direction: 'here',
                subject: 'overlook',
                distance: 'near',
                glyph: 'compass',
              },
            },
          }),
        );
        const input = place.mock.calls[0]?.[0];
        if (!input) throw new Error('Expected shared placement');
        await place.mock.results[0]?.value;
        await ctrl.remote.placeStone(input);
        expect(posted).toEqual([input.objectId, input.objectId]);
        expect(saved.at(-1)?.stones[0]?.id).toBe(input.objectId);
        return input.objectId;
      } finally {
        ctrl.stop();
      }
    }
    const first = await firstPlacement();
    expect(await firstPlacement()).not.toBe(first);
    expect(first).toMatch(/^es:[0-9a-f-]{36}$/);
  });

  it('syncs /w/ shared-world Echo-Stones, enforces one-click reportStone & muteAuthor immediate audio/UI stop, and rolls back 403 protected_zone', async () => {
    const { spec } = ringSpecFromName('amber-reach');
    const rk = ringKey(spec);
    const doc = new FakeDoc();
    const win = new FakeWin();
    const { player, calls } = makeFakePlayer();
    const { store } = makeMockStore();
    const events: EchoStonesPanelDetail[] = [];
    doc.addEventListener(ECHO_STONES_EVENT, (ev) => {
      events.push((ev as CustomEvent<EchoStonesPanelDetail>).detail);
    });

    const remoteStoneA = {
      seq: 10,
      ringKey: rk,
      objectId: 'es-other-a',
      rs: 0,
      ru: 0,
      authorId: 'explorer-lyra',
      authorKind: 'human' as const,
      timbre: 'brass' as const,
      cadence: 'welcome' as const,
      pos: { ts0: 0, s: 510, u: 0, h: 0 },
      normal: [0, 0, 1] as const,
      audioKey: null,
      transcript: 'Lookout ridge welcomes travelers',
      createdSimS: 10,
      createdAt: 1_700_000_000_000,
    };
    const remoteStoneB = {
      ...remoteStoneA,
      seq: 11,
      objectId: 'es:explorer-local:1', // Legacy shared placement, still reportable.
      authorId: 'explorer-orion',
      pos: { ts0: 0, s: 512, u: 0, h: 0 },
      transcript: 'Water cascade spinward',
    };

    let placeReject403 = false;
    let moderatedId = '';
    let nextRemovedSeq = 0;
    const postedReports: string[] = [];
    const fetchSpy = vi.fn<typeof fetch>(async (url, init) => {
      const u = String(url);
      if (init?.method === 'GET' && u.includes('/echo-stones/0/0?')) {
        return new Response(
          JSON.stringify({
            ringKey: rk,
            rs: 0,
            ru: 0,
            since: 0,
            nextSeq: 11,
            stones: moderatedId ? [] : [remoteStoneA, remoteStoneB],
            removedIds: moderatedId ? [moderatedId] : [],
            nextRemovedSeq,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init?.method === 'POST' && u.endsWith('/report')) {
        postedReports.push(u);
        return new Response(
          JSON.stringify({
            ok: true,
            reported: true,
            duplicate: false,
            reportCount: 1,
            hiddenForReporter: true,
            hiddenGlobally: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (init?.method === 'POST' && u.endsWith('/echo-stones')) {
        if (placeReject403) {
          return new Response(
            JSON.stringify({ ok: false, code: 'protected_zone', error: 'within 35 m spawn' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true, duplicate: false, seq: 12, stone: null }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: false, code: 'not_found', error: 'nope' }), {
        status: 404,
      });
    });

    const harness = makeMockApp(spec, { ts0: 0, s: 500, u: 0, h: 0 });
    const sharedApp = Object.assign(harness.app, { route: { kind: 'shared' as const } });
    const ctrl = attachEchoStones(sharedApp, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      player,
      policyStorage: null,
      authorId: 'explorer-self',
      remoteOrigin: 'https://arcward.app',
      remotePollIntervalMs: 0,
      fetchFn: fetchSpy,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
    });
    await ctrl.ready;
    await vi.waitFor(
      () => {
        expect((events.at(-1)?.stones ?? []).map((s) => s.id)).toEqual([
          'es-other-a',
          remoteStoneB.objectId,
        ]);
      },
      { interval: 1 },
    );

    expect(ctrl.remote.sharedMode).toBe(true);
    expect(events.at(-1)?.stones?.[0]?.label).toBe('Lookout ridge welcomes travelers');

    // Play remoteStoneA, then immediately mute its author -> stops playback & drops from UI list.
    expect(ctrl.playStone('es-other-a')).toBe(true);
    expect(calls.includes('play:brass:welcome')).toBe(true);
    expect(ctrl.muteAuthor('explorer-lyra')).toBe(true);
    expect(calls.at(-1)).toBe('stop');
    expect((events.at(-1)?.stones ?? []).map((s) => s.id)).toEqual([remoteStoneB.objectId]);
    expect(ctrl.playStone('es-other-a')).toBe(false);

    // Play remoteStoneB, then one-click reportStone -> stops playback immediately & POSTs report.
    expect(ctrl.playStone(remoteStoneB.objectId)).toBe(true);
    const reportPromise = ctrl.reportStone(remoteStoneB.objectId, 'noise spam');
    expect(calls.at(-1)).toBe('stop');
    expect((events.at(-1)?.stones ?? []).map((s) => s.id)).toEqual([]);
    expect(ctrl.playStone(remoteStoneB.objectId)).toBe(false);
    const reportRes = await reportPromise;
    expect(reportRes.ok).toBe(true);
    expect(postedReports.length).toBe(1);
    expect(postedReports[0]).toContain('/echo-stones/es%3Aexplorer-local%3A1/report');

    // A moderation delta stops current playback and republishes the panel without a reload.
    ctrl.unmuteAuthor('explorer-lyra');
    expect(ctrl.playStone('es-other-a')).toBe(true);
    moderatedId = 'es-other-a';
    nextRemovedSeq++;
    await ctrl.remote.pollRegion(0, 0);
    expect(calls.at(-1)).toBe('stop');
    expect(ctrl.playStone('es-other-a')).toBe(false);
    expect(events.at(-1)?.stones).toEqual([]);

    // Placing on /w/ when server returns 403 protected_zone rolls back cleanly without throwing.
    placeReject403 = true;
    const place = () =>
      doc.dispatchEvent(
        new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
          detail: {
            type: 'place',
            timbre: 'crystal',
            cadence: 'beacon',
            phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'compass' },
          },
        }),
      );
    place();
    await vi.waitFor(
      () => {
        expect(events.at(-1)?.statusMessage?.kind).toBe('error');
      },
      { interval: 1 },
    );
    expect(events.at(-1)?.statusMessage?.text).toContain('35 m');
    expect(events.at(-1)?.totalCount).toBe(0);

    // An author's shared copy in the local log must not keep playing either.
    placeReject403 = false;
    harness.emitView({ ts0: 0, s: 500, u: 0, h: 0 }, 1000);
    place();
    expect(events.at(-1)?.totalCount).toBe(1);
    moderatedId = events.at(-1)?.stones?.[0]?.id ?? '';
    expect(moderatedId).toMatch(/^es:(?:explorer-self:\d+|[0-9a-f-]{36})$/);
    nextRemovedSeq++;
    await ctrl.remote.pollRegion(0, 0);
    expect(events.at(-1)?.totalCount).toBe(0);
    expect(ctrl.playStone(moderatedId)).toBe(false);

    // Switching ring resets remote ringKey cleanly without leaking previous ring stones.
    const { spec: nextSpec } = ringSpecFromName('obsidian-vale');
    harness.emitRingChange(nextSpec, { ts0: 0, s: 500, u: 0, h: 0 });
    expect(ctrl.remote.ringKey).toBe(ringKey(nextSpec));

    ctrl.stop();
  });

  it('seeds read-only ancient Echo-Stones on fresh /r/ rings without fetch, autoplay, or consuming 24-stone cap', async () => {
    const { spec } = ringSpecFromName('amber-reach');
    const doc = new FakeDoc();
    const win = new FakeWin();
    const { player, calls } = makeFakePlayer();
    const { store, saved } = makeMockStore();
    const fetchSpy = vi.fn<typeof fetch>();
    const panels: EchoStonesPanelDetail[] = [];
    const cues: AudioCaptionCue[] = [];
    doc.addEventListener(ECHO_STONES_EVENT, (ev) => {
      panels.push((ev as CustomEvent<EchoStonesPanelDetail>).detail);
    });
    doc.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, (ev) => {
      cues.push((ev as CustomEvent<AudioCaptionCue>).detail);
    });

    const sector0Stone = {
      id: 'ancient:site:0000cafe',
      pos: { ts0: 0, s: 80, u: 0, h: 1 },
      timbre: 'crystal' as const,
      cadence: 'wonder' as const,
      phrase: {
        direction: 'spinward' as const,
        subject: 'ruin' as const,
        distance: '40m' as const,
        glyph: 'arch' as const,
      },
      author: 'ancient:builders',
      createdSimS: -259_200,
      seq: 77,
    };
    const sector2Stone = {
      ...sector0Stone,
      id: 'ancient:site:0000babe',
      pos: { ts0: 8, s: 40, u: 0, h: 1 },
      timbre: 'brass' as const,
      cadence: 'beacon' as const,
      seq: 88,
    };

    const harness = makeMockApp(spec, { ts0: 0, s: 70, u: 0, h: 1 });
    const ctrl = attachEchoStones(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      player,
      policyStorage: null,
      pathname: '/r/amber-reach',
      fetchFn: fetchSpy,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
      seedAncient: (_s, p) => (p.ts0 >= 6 ? [sector2Stone] : [sector0Stone]),
    });
    await ctrl.ready;

    // Fresh arrival exposes the nearby ancient monolith while preserving totalCount === 0 and press-to-play.
    const latest = panels.at(-1);
    expect(latest?.stones?.map((s) => s.id)).toEqual(['ancient:site:0000cafe']);
    expect(latest?.stones?.[0]?.author).toBe('ancient:builders');
    expect(latest?.totalCount).toBe(0);
    expect(ctrl.getPolicy()).toBe('manual');
    expect(calls.some((c) => c.startsWith('play:'))).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Explicit Play plays the ancient monolith and emits its Tier 1 caption cue.
    expect(ctrl.playStone('ancient:site:0000cafe')).toBe(true);
    expect(calls).toContain('play:crystal:wonder');
    expect(cues.at(-1)?.label).toContain('Echo-Stone:');

    // Mute Ancient Stones stops active playback and hides ancient monoliths; unmute restores them.
    expect(ctrl.muteAuthor('ancient:builders')).toBe(true);
    expect(calls.at(-1)).toBe('stop');
    expect(panels.at(-1)?.stones).toEqual([]);
    expect(ctrl.unmuteAuthor('ancient:builders')).toBe(true);
    expect(panels.at(-1)?.stones?.map((s) => s.id)).toEqual(['ancient:site:0000cafe']);

    // Crossing sectors updates nearby ancient monoliths cleanly.
    harness.emitView({ ts0: 8, s: 32, u: 0, h: 1 }, 10);
    expect(panels.at(-1)?.stones?.map((s) => s.id)).toEqual(['ancient:site:0000babe']);

    // Ancient stones never consume the user's 24-stone placement cap and are never written to store.save.
    for (let i = 0; i < 24; i++) {
      harness.emitView({ ts0: 10 + i * 2, s: 10, u: 0, h: 1 }, 20 + i * 15);
      doc.dispatchEvent(
        new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
          detail: {
            type: 'place',
            timbre: 'crystal',
            cadence: 'beacon',
            phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'compass' },
          },
        }),
      );
    }
    expect(panels.at(-1)?.totalCount).toBe(24);
    expect(saved.at(-1)?.stones.some((s) => s.author === 'ancient:builders')).toBe(false);

    // The 25th user stone hits capacity cleanly.
    harness.emitView({ ts0: 60, s: 10, u: 0, h: 1 }, 500);
    doc.dispatchEvent(
      new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
        detail: {
          type: 'place',
          timbre: 'crystal',
          cadence: 'beacon',
          phrase: { direction: 'here', subject: 'overlook', distance: 'near', glyph: 'compass' },
        },
      }),
    );
    expect(panels.at(-1)?.statusMessage?.kind).toBe('error');
    expect(panels.at(-1)?.statusMessage?.text).toContain('24');

    // Airless vacuum ring hides ancient monoliths cleanly.
    const vacuumSpec: RingSpec = {
      ...spec,
      atmosphere: { ...spec.atmosphere, density: WEB_ECHO_STONE_VACUUM_DENSITY_THRESHOLD },
    };
    harness.emitRingChange(vacuumSpec, { ts0: 0, s: 70, u: 0, h: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(panels.at(-1)?.stones).toEqual([]);
    expect(ctrl.playStone('ancient:site:0000cafe')).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    ctrl.stop();
  });
});
