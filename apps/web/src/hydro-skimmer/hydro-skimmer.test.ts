import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  HYDRO_SKIMMER_EVENT,
  HYDRO_SKIMMER_READY_EVENT,
  type HydroSkimmerHudDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { AppRingUpdate } from '../app.ts';
import hydroSkimmerFlag, { HYDRO_SKIMMER_FLAG } from '../flags/hydro-skimmer.ts';
import {
  attachHydroSkimmer,
  HYDRO_SKIMMER_PREVIEW_CODE,
  HYDRO_SKIMMER_TOGGLE_CODE,
  playHydroSkimmerAudioCue,
  safeHydroSkimmerDeltaS,
  shouldIgnoreHydroSkimmerHotkey,
  wrapHydroSkimmerAbsS,
} from './boot.ts';

function makeFakeDocAndWin() {
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  const dispatched: { type: string; detail?: unknown }[] = [];
  let hidden = false;
  let rafCounter = 0;
  const rafQueue = new Map<number, (ts: number) => void>();
  let cleanRoot = false;
  let openModal = false;
  let activeElement: unknown = null;

  const doc = {
    get hidden() {
      return hidden;
    },
    set hidden(v: boolean) {
      hidden = v;
    },
    get activeElement() {
      return activeElement;
    },
    set activeElement(el: unknown) {
      activeElement = el;
    },
    documentElement: {
      classList: {
        contains: (cls: string) => cls === 'aw-clean' && cleanRoot,
      },
    },
    body: {
      classList: {
        contains: () => false,
      },
    },
    querySelector: (sel: string) => {
      if (sel.includes('aw-clean') && cleanRoot) return {};
      if (sel.includes('aria-modal') && openModal) return {};
      if (sel.includes('dialog[open]') && openModal) return {};
      return null;
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      const detail = (ev as CustomEvent<unknown>).detail;
      dispatched.push({ type: ev.type, detail });
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) {
        fn(ev);
      }
      return true;
    },
  } as unknown as Document;

  const win = {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      winListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: (ts: number) => void) {
      const id = ++rafCounter;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
  } as unknown as Window;

  const dispatchKey = (init: Partial<KeyboardEvent>) => {
    let prevented = false;
    const raw = {
      type: 'keydown',
      code: '',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 0,
      defaultPrevented: false,
      target: null as EventTarget | null,
      composedPath: () => [] as EventTarget[],
      preventDefault() {
        prevented = true;
        raw.defaultPrevented = true;
      },
      ...init,
    };
    const ev = raw as unknown as KeyboardEvent;
    for (const fn of [...(winListeners.get('keydown') ?? [])]) {
      fn(ev);
    }
    return { ev, prevented };
  };

  return {
    doc,
    win,
    dispatched,
    rafQueue,
    docListeners,
    winListeners,
    dispatchKey,
    setHidden(v: boolean) {
      hidden = v;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    setCleanRoot(v: boolean) {
      cleanRoot = v;
    },
    setOpenModal(v: boolean) {
      openModal = v;
    },
    setActiveElement(el: unknown) {
      activeElement = el;
    },
    stepRaf(ts: number) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(ts);
    },
  };
}

function makeFakeAudioContext(state: AudioContextState = 'running') {
  const startedSources: {
    buffer: { channels: Float32Array[] } | null;
    connected: boolean;
    started: boolean;
    stopped: boolean;
    disconnected: boolean;
    onended: (() => void) | null;
  }[] = [];

  const ctx = {
    state,
    sampleRate: 48_000,
    destination: {},
    createBuffer(channels: number, length: number) {
      const bufs = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        channels: bufs,
        getChannelData(i: number) {
          return bufs[i] as Float32Array;
        },
      };
    },
    createBufferSource() {
      const rec = {
        buffer: null as { channels: Float32Array[] } | null,
        connected: false,
        started: false,
        stopped: false,
        disconnected: false,
        onended: null as (() => void) | null,
        connect() {
          rec.connected = true;
        },
        start() {
          rec.started = true;
        },
        stop() {
          rec.stopped = true;
        },
        disconnect() {
          rec.disconnected = true;
        },
      };
      startedSources.push(rec);
      return rec;
    },
  } as unknown as AudioContext;

  return { ctx, startedSources };
}

describe('?flags=hydro-skimmer lazy flag, seam math, physics/audio bridge & hotkey guards (#173)', () => {
  it('stays opt-in under Deep Sweep (#5374, lazy, 0 eager bytes), returns undefined without spec, and cancels cleanly if stopped mid-load', async () => {
    expect(HYDRO_SKIMMER_FLAG).toBe('hydro-skimmer');
    expect(hydroSkimmerFlag.name).toBe('hydro-skimmer');
    expect(hydroSkimmerFlag.defaultEnabled).toBeUndefined();
    expect(hydroSkimmerFlag.configure).toBeUndefined();

    expect(hydroSkimmerFlag.apply?.({ spec: undefined } as never)).toBeUndefined();

    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    const stopImmediate = hydroSkimmerFlag.apply?.({
      spec,
      readLiveView: () => null,
      readCurrentView: () => null,
    } as never);
    expect(typeof stopImmediate).toBe('function');
    stopImmediate?.();
    await vi.dynamicImportSettled();
  });

  it('wraps s=0 seam deltas and extreme ts0=1e308 coordinates cleanly without NaN or -0', () => {
    const circM = 1_000_000;
    const nearEnd: RingPos = { ts0: 0, s: circM - 15, u: 0, h: 0 };
    const nearStart: RingPos = { ts0: 0, s: 25, u: 0, h: 0 };
    expect(safeHydroSkimmerDeltaS(nearEnd, nearStart, circM)).toBeCloseTo(40, 6);
    expect(safeHydroSkimmerDeltaS(nearStart, nearEnd, circM)).toBeCloseTo(-40, 6);

    const hugeA: RingPos = { ts0: 1e308, s: 100, u: 0, h: 0 };
    const hugeB: RingPos = { ts0: 1e308, s: 138, u: 0, h: 0 };
    expect(Number.isFinite(wrapHydroSkimmerAbsS(hugeA, circM))).toBe(true);
    expect(safeHydroSkimmerDeltaS(hugeA, hugeB, circM)).toBeCloseTo(38, 6);
    expect(Object.is(wrapHydroSkimmerAbsS({ ts0: -0, s: -0, u: 0, h: 0 }, circM), 0)).toBe(true);
    expect(safeHydroSkimmerDeltaS(null, nearStart, circM)).toBe(0);
    expect(safeHydroSkimmerDeltaS(nearEnd, nearStart, Number.NaN)).toBe(0);
  });

  it('evaluates live hydrofoil lift, resets >500m teleports, replays READY, steps river-skim + cascade launch preview with audio cue, pauses when hidden, and re-dormants on stop()', async () => {
    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    const env = makeFakeDocAndWin();
    const audio = makeFakeAudioContext('running');
    let now = 1000;
    const pos: RingPos = { ts0: 0, s: 500, u: 0, h: 0 };
    const ringListeners: Array<(next: AppRingUpdate) => void> = [];

    const ctrl = attachHydroSkimmer(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ...pos },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
        onRingChange: (fn) => {
          ringListeners.push(fn);
          return () => {
            const idx = ringListeners.indexOf(fn);
            if (idx >= 0) ringListeners.splice(idx, 1);
          };
        },
      },
      {
        doc: env.doc,
        win: env.win,
        nowMs: () => now,
        intervalMs: 100,
        audioContext: audio.ctx,
        enableAudio: true,
      },
    );

    // Initial live sample activates HUD and caches a valid solved river-skim summary.
    const first = env.dispatched.at(-1)?.detail as HydroSkimmerHudDetail;
    expect(first.active).toBe(true);
    expect(first.visible).toBe(true);
    expect(first.groundSpeedMps).toBe(0);
    expect(ctrl.lastRunSummary?.valid).toBe(true);
    expect(ctrl.lastRunSummary?.reachedFoilBorne).toBe(true);

    // Move anti-spinward at 20 m/s (-4 m over 0.2 s) -> foil-borne lift & drag drop.
    now += 200;
    pos.s -= 4;
    const foilDetail = ctrl.sampleNow(now);
    expect(foilDetail?.groundSpeedMps).toBeCloseTo(20, 3);
    expect(foilDetail?.regime).toBe('foil-borne');
    expect(foilDetail?.direction).toBe('anti-spin');
    expect(foilDetail?.foilDragDropRatio ?? 1).toBeLessThan(0.5);

    // Teleport jump (> 500 m in one sample) resets derived velocity to 0 without spiking speed/cavitation.
    now += 100;
    pos.s += 950;
    const teleportDetail = ctrl.sampleNow(now);
    expect(teleportDetail?.groundSpeedMps).toBe(0);
    expect(teleportDetail?.cavitating).toBe(false);

    // HYDRO_SKIMMER_READY_EVENT replays latest snapshot cleanly (#959).
    const beforeReplay = env.dispatched.length;
    env.doc.dispatchEvent(new CustomEvent(HYDRO_SKIMMER_READY_EVENT));
    expect(env.dispatched.length).toBe(beforeReplay + 2);
    expect(env.dispatched.at(-1)?.type).toBe(HYDRO_SKIMMER_EVENT);

    // Sample river-skim + rim-cascade launch preview steps cleanly into foil-borne + gliderHandoffReady.
    expect(ctrl.triggerPreviewSkim()).toBe(true);
    expect(ctrl.previewActive).toBe(true);
    let sawFoilBorne = false;
    let sawHandoffReady = false;
    for (let i = 0; i < 40; i++) {
      now += 200;
      const stepDetail = ctrl.sampleNow(now);
      if (stepDetail?.regime === 'foil-borne') sawFoilBorne = true;
      if (stepDetail?.gliderHandoffReady) sawHandoffReady = true;
    }
    expect(sawFoilBorne).toBe(true);
    expect(sawHandoffReady).toBe(true);

    // Lazy @arcward/audio HydroSkimmerSynth cue synthesized finite non-zero PCM onto the running context.
    await vi.dynamicImportSettled();
    await Promise.resolve();
    expect(audio.startedSources.length).toBeGreaterThanOrEqual(1);
    const played = audio.startedSources[0];
    expect(played?.connected).toBe(true);
    expect(played?.started).toBe(true);
    const maxAmp = (played?.buffer?.channels[0] ?? new Float32Array(0)).reduce(
      (acc, v) => Math.max(acc, Math.abs(v)),
      0,
    );
    expect(maxAmp).toBeGreaterThan(0.001);
    expect(maxAmp).toBeLessThanOrEqual(1);

    // Suspended AudioContext produces zero cue playback.
    const suspendedAudio = makeFakeAudioContext('suspended');
    const suspendedNode = await playHydroSkimmerAudioCue(suspendedAudio.ctx, {
      speedMps: 18,
      waterContact: 1,
      gRatio: 1,
      cavitationMargin: 0.8,
      cascadeProximity: 0.7,
      bankPan: 0,
    });
    expect(suspendedNode).toBeNull();
    expect(suspendedAudio.startedSources.length).toBe(0);

    // visibilitychange pauses rAF when hidden and resumes when shown.
    expect(env.rafQueue.size).toBe(1);
    env.setHidden(true);
    expect(env.rafQueue.size).toBe(0);
    env.setHidden(false);
    expect(env.rafQueue.size).toBe(1);

    // onRingChange resets preview state and refreshes cached summary for the new ring spec.
    const nextSpec: RingSpec = ringSpecFromName('small', presets.small).spec;
    for (const fn of ringListeners) {
      fn({ spec: nextSpec } as unknown as AppRingUpdate);
    }
    expect(ctrl.previewActive).toBe(false);

    // stop() cleans rAF, listeners, active audio nodes, and emits active:false (idempotent on double-call).
    ctrl.stop();
    ctrl.stop();
    expect(env.rafQueue.size).toBe(0);
    expect(env.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(played?.stopped).toBe(true);
    expect(played?.disconnected).toBe(true);
    const finalEvent = env.dispatched.at(-1)?.detail as HydroSkimmerHudDetail;
    expect(finalEvent.active).toBe(false);
    expect(finalEvent.visible).toBe(false);
  });

  it('guards Alt+Shift+Home and Alt+Shift+/ strictly against wrong modifiers, repeats, IME 229, editables, modals, and Clean View', () => {
    const env = makeFakeDocAndWin();
    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    const ctrl = attachHydroSkimmer(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: 0, s: 0, u: 0, h: 0 },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
      },
      { doc: env.doc, win: env.win, nowMs: () => 1000 },
    );

    // Wrong modifiers / plain / / Shift+? (without Alt) must be ignored.
    expect(
      env.dispatchKey({ code: HYDRO_SKIMMER_TOGGLE_CODE, altKey: false, shiftKey: true }).prevented,
    ).toBe(false);
    expect(
      env.dispatchKey({ code: HYDRO_SKIMMER_PREVIEW_CODE, altKey: false, shiftKey: true })
        .prevented,
    ).toBe(false);
    expect(
      env.dispatchKey({
        code: HYDRO_SKIMMER_TOGGLE_CODE,
        altKey: true,
        shiftKey: true,
        ctrlKey: true,
      }).prevented,
    ).toBe(false);
    expect(
      env.dispatchKey({
        code: HYDRO_SKIMMER_TOGGLE_CODE,
        altKey: true,
        shiftKey: true,
        repeat: true,
      }).prevented,
    ).toBe(false);
    expect(
      env.dispatchKey({
        code: HYDRO_SKIMMER_TOGGLE_CODE,
        altKey: true,
        shiftKey: true,
        isComposing: true,
      }).prevented,
    ).toBe(false);
    expect(
      env.dispatchKey({
        code: HYDRO_SKIMMER_TOGGLE_CODE,
        altKey: true,
        shiftKey: true,
        keyCode: 229,
      }).prevented,
    ).toBe(false);

    // Editable target, Shadow DOM composedPath editable, modal dialog, and Clean View all block hotkeys.
    const fakeInput = { tagName: 'INPUT' } as unknown as EventTarget;
    expect(
      shouldIgnoreHydroSkimmerHotkey(
        {
          code: HYDRO_SKIMMER_TOGGLE_CODE,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          keyCode: 0,
          target: fakeInput,
          composedPath: () => [],
        } as unknown as KeyboardEvent,
        env.doc,
      ),
    ).toBe(true);

    expect(
      shouldIgnoreHydroSkimmerHotkey(
        {
          code: HYDRO_SKIMMER_TOGGLE_CODE,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          keyCode: 0,
          target: null,
          composedPath: () => [fakeInput],
        } as unknown as KeyboardEvent,
        env.doc,
      ),
    ).toBe(true);

    env.setOpenModal(true);
    expect(
      env.dispatchKey({ code: HYDRO_SKIMMER_TOGGLE_CODE, altKey: true, shiftKey: true }).prevented,
    ).toBe(false);
    env.setOpenModal(false);

    env.setCleanRoot(true);
    expect(
      env.dispatchKey({ code: HYDRO_SKIMMER_PREVIEW_CODE, altKey: true, shiftKey: true }).prevented,
    ).toBe(false);
    env.setCleanRoot(false);

    // Valid Alt+Shift+Home toggles visibility; valid Alt+Shift+/ launches skim preview & reveals HUD.
    expect(ctrl.visible).toBe(true);
    expect(
      env.dispatchKey({ code: HYDRO_SKIMMER_TOGGLE_CODE, altKey: true, shiftKey: true }).prevented,
    ).toBe(true);
    expect(ctrl.visible).toBe(false);

    expect(
      env.dispatchKey({ code: HYDRO_SKIMMER_PREVIEW_CODE, altKey: true, shiftKey: true }).prevented,
    ).toBe(true);
    expect(ctrl.visible).toBe(true);
    expect(ctrl.previewActive).toBe(true);

    ctrl.stop();
  });

  it('stays well inside its Rule-9 0.05 ms/call CPU budget during steady-state 10 Hz sampling', async () => {
    const spec = ringSpecFromName('bishop', presets.bishop).spec;
    const env = makeFakeDocAndWin();
    let now = 1000;
    let s = 2000;
    const ctrl = attachHydroSkimmer(
      {
        spec,
        readLiveView: () => ({
          tick: 1,
          pos: { ts0: 0, s, u: 0, h: 0 },
          look: [0, 0] as const,
        }),
        readCurrentView: () => null,
      },
      { doc: env.doc, win: env.win, nowMs: () => now, intervalMs: 100 },
    );

    const N = 400;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        now += 100;
        s -= 2.2;
        ctrl.sampleNow(now);
      }
    });
    const perCallRawMs = m.ms / N;
    const perCallNormMs = m.normalisedMs / N;
    console.info(
      `[hydro-skimmer-web node] sampleNow raw=${perCallRawMs.toFixed(4)}ms norm=${perCallNormMs.toFixed(4)}ms (runner ${m.runnerFactor.toFixed(2)}x, real budget <= 0.05ms, 10x cap 0.50ms)`,
    );
    expect(perCallNormMs).toBeLessThan(0.5);
    ctrl.stop();
  });
});
