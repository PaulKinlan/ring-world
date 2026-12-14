import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { estimateLapTimes } from '@arcward/sim';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
} from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachFirstLap } from './boot.ts';
import { formatLapDistance, formatLapDuration, formatLapPercent, lapOfferLine } from './format.ts';
import { createFirstLapModel, FIRST_LAP_STORAGE_PREFIX, type FirstLapState } from './model.ts';

const island: RingSpec = ringSpecFromSeed(1n, 'Island', cylinderPresets.islandThree).spec;
const great: RingSpec = ringSpecFromSeed(1n, 'Great', presets.great ?? {}).spec;
const C = island.circumferenceM;

function at(absS: number, u = 0): RingPos {
  const w = ((absS % C) + C) % C;
  const ts0 = Math.floor(w / TILE_BASE_M);
  return { ts0, s: w - ts0 * TILE_BASE_M, u, h: 0 };
}

function memoryStorage() {
  const map = new Map<string, string>();
  const store = {
    map,
    writes: 0,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.writes++;
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
  return store;
}

/** Walks from `from` to `to` in 40 m steps, 30 s of game time each (1.3 m/s). */
function walk(m: ReturnType<typeof createFirstLapModel>, from: number, to: number, t0: number) {
  const n = Math.ceil(Math.abs(to - from) / 40);
  for (let i = 1; i <= n; i++) m.onView(at(from + ((to - from) * i) / n), t0 + i * 30, 'walk');
  return t0 + n * 30;
}

describe('first-lap model (#4929)', () => {
  it('offers a lap on a cylinder and not on a great ring', () => {
    const m = createFirstLapModel();
    expect(m.state).toEqual({ phase: 'unavailable', reason: 'no-ring' });
    m.setRing(great);
    expect(m.state).toEqual({ phase: 'unavailable', reason: 'too-large' });
    expect(m.start()).toEqual({ ok: false, reason: 'unavailable' });
    m.setRing(island);
    expect(m.state.phase).toBe('idle');
    expect(m.start()).toEqual({ ok: false, reason: 'no-position' });
  });

  it('allows one lap at a time', () => {
    const m = createFirstLapModel();
    m.setRing(island);
    m.onView(at(100), 0, 'walk');
    const first = m.start();
    expect(first.ok).toBe(true);
    expect(m.start()).toEqual({ ok: false, reason: 'lap-active' });
    walk(m, 100, 900, 0);
    expect(m.start()).toEqual({ ok: false, reason: 'lap-active' });
    expect(m.state.phase).toBe('active');
  });

  it('abandoning is one press and leaves the cairn', () => {
    const cairns = [{ id: 'cairn-7', pos: at(105) }];
    const m = createFirstLapModel();
    m.setRing(island);
    m.setCairns(cairns);
    m.onView(at(100), 0, 'walk');
    expect(m.state).toMatchObject({ phase: 'idle', nearCairnId: 'cairn-7' });
    expect(m.start()).toEqual({ ok: true, cairnId: 'cairn-7', placedNew: false });
    walk(m, 100, 3000, 0);
    expect(m.abandon()).toBe(true);
    expect(m.state.phase).toBe('idle');
    expect(m.abandon()).toBe(false);
    // The model never removes or changes cairns: the list it was given is as it was.
    expect(cairns).toEqual([{ id: 'cairn-7', pos: at(105) }]);
    walk(m, 3000, 100, 5000);
    expect(m.state).toMatchObject({ phase: 'idle', nearCairnId: 'cairn-7' });
    expect(m.start()).toMatchObject({ ok: true, cairnId: 'cairn-7' });
  });

  it('sets a new lap cairn when none is in reach, and completes a lap on foot', () => {
    const states: FirstLapState['phase'][] = [];
    const done: string[] = [];
    const m = createFirstLapModel({
      onChange: (s) => states.push(s.phase),
      onComplete: (lap) => done.push(`${lap.mode}:${lap.direction}:${lap.first}`),
    });
    m.setRing(island);
    m.setCairns([{ id: 'far', pos: at(5000) }]);
    m.onView(at(100), 0, 'walk');
    const out = m.start();
    expect(out).toMatchObject({ ok: true, placedNew: true });
    let t = walk(m, 100, 100 + C / 2, 0);
    expect(m.state).toMatchObject({ phase: 'active' });
    if (m.state.phase === 'active') expect(m.state.progress.fraction).toBeCloseTo(0.5, 3);
    t = walk(m, 100 + C / 2, 100 + C, t);
    expect(done).toEqual(['foot:spinward:true']);
    expect(m.state).toMatchObject({ phase: 'complete', ringName: 'Island' });
    m.dismiss();
    expect(m.state).toMatchObject({ phase: 'idle', lapsDone: 1 });
    expect(states).toContain('complete');
  });

  it('records craft, fly camera and fast travel as what they are', () => {
    const run = (drive: (m: ReturnType<typeof createFirstLapModel>) => void) => {
      let mode = '';
      const m = createFirstLapModel({ onComplete: (lap) => (mode = lap.mode) });
      m.setRing(island);
      m.onView(at(0), 0, 'walk');
      m.start();
      drive(m);
      return mode;
    };
    expect(
      run((m) => {
        m.setCraft('flycycle', true);
        for (let i = 1; i <= 64; i++) m.onView(at((C * i) / 64), i * 10, 'walk');
      }),
    ).toBe('craft');
    expect(
      run((m) => {
        for (let i = 1; i <= 64; i++) m.onView(at((C * i) / 64), i * 0.5, 'fly');
      }),
    ).toBe('other');
    expect(
      run((m) => {
        // A jump of 5 km in half a second with no craft is fast travel.
        const t = walk(m, 0, 4000, 0);
        m.onView(at(9000), t + 0.5, 'walk');
        walk(m, 9000, C, t + 1);
      }),
    ).toBe('other');
    expect(
      run((m) => {
        m.setGliding(true);
        for (let i = 1; i <= 640; i++) m.onView(at((C * i) / 640), i * 2, 'walk');
      }),
    ).toBe('glider');
  });

  it('carries a lap across a reload and keeps rings apart', () => {
    const storage = memoryStorage();
    const a = createFirstLapModel({ storage });
    a.setRing(island);
    a.onView(at(200), 0, 'walk');
    a.start();
    const t = walk(a, 200, 200 + 0.4 * C, 0);
    a.flush();
    expect([...storage.map.keys()].every((k) => k.startsWith(FIRST_LAP_STORAGE_PREFIX))).toBe(true);

    const b = createFirstLapModel({ storage });
    b.setRing(island);
    expect(b.state.phase).toBe('active');
    if (b.state.phase === 'active') expect(b.state.progress.fraction).toBeCloseTo(0.4, 3);
    b.setRing(great);
    expect(b.state.phase).toBe('unavailable');
    b.setRing(island);
    expect(b.state.phase).toBe('active');
    walk(b, 200 + 0.4 * C, 200 + C, t);
    expect(b.state.phase).toBe('complete');

    storage.map.set([...storage.map.keys()][0] as string, '{not json');
    const c = createFirstLapModel({ storage });
    c.setRing(island);
    expect(c.state.phase).toBe('idle');
    expect(c.lapCairn).toBeNull();
  });

  it('tracks model.lapCairn across start, reload, completion, and abandon (#4981)', () => {
    const storage = memoryStorage();
    const m = createFirstLapModel({ storage });
    m.setRing(island);
    m.onView(at(240), 0, 'walk');
    expect(m.lapCairn).toBeNull();

    const started = m.start();
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(m.lapCairn).toEqual({ id: started.cairnId, pos: at(240) });
    expect(m.state.phase).toBe('active');
    if (m.state.phase === 'active') {
      expect(m.state.cairnId).toBe(started.cairnId);
      expect(m.state.cairnPos).toEqual(at(240));
    }

    // Reload restores lapCairn from snapshot.
    const t = walk(m, 240, 240 + 0.5 * C, 0);
    m.flush();
    const restored = createFirstLapModel({ storage });
    restored.setRing(island);
    expect(restored.lapCairn).toEqual({ id: started.cairnId, pos: at(240) });

    // Completing keeps lapCairn lit for postcard capture; abandoning clears it.
    walk(restored, 240 + 0.5 * C, 240 + C, t);
    expect(restored.state.phase).toBe('complete');
    expect(restored.lapCairn).toEqual({ id: started.cairnId, pos: at(240) });

    restored.dismiss();
    restored.onView(at(300), t + 60, 'walk');
    restored.start();
    expect(restored.lapCairn).not.toBeNull();
    restored.abandon();
    expect(restored.lapCairn).toBeNull();
  });
});

class FakeEl extends EventTarget {
  readonly tagName: string;
  id = '';
  className = '';
  textContent = '';
  type = '';
  hidden = false;
  dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeEl[] = [];
  parent: FakeEl | null = null;
  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  appendChild(child: FakeEl): FakeEl {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  replaceChildren(...nodes: FakeEl[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }
  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
  findButtons(): FakeEl[] {
    const out: FakeEl[] = [];
    const walkEl = (node: FakeEl) => {
      if (node.tagName === 'BUTTON') out.push(node);
      for (const c of node.children) walkEl(c);
    };
    walkEl(this);
    return out;
  }
}

class FakeDoc extends EventTarget {
  readonly head = new FakeEl('head');
  readonly body = new FakeEl('body');
  visibilityState: DocumentVisibilityState = 'visible';
  createElement(tag: string): FakeEl {
    return new FakeEl(tag);
  }
  createElementNS(_ns: string, tag: string): FakeEl {
    return new FakeEl(tag);
  }
  getElementById(id: string): FakeEl | null {
    return this.head.children.find((c) => c.id === id) ?? null;
  }
  querySelector(): FakeEl | null {
    return null;
  }
}

describe('first-lap boot arch-colour sync (#4981)', () => {
  it('dispatches setLapCairn / clearLapCairn without placing a plain signal beacon, and replays on late SIGNAL_CAIRNS_EVENT', () => {
    const doc = new FakeDoc();
    const storage = memoryStorage();
    const actions: Array<Record<string, unknown>> = [];
    doc.addEventListener(SIGNAL_CAIRNS_ACTION_EVENT, (ev) => {
      actions.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });
    const ringListeners: Array<(next: AppRingUpdate) => void> = [];
    const app = {
      spec: island,
      readCurrentView: () => ({
        pos: at(150),
        look: [0, 0] as [number, number],
        timeS: 10,
        mode: 'walk' as const,
      }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.push(fn);
        return () => {
          const i = ringListeners.indexOf(fn);
          if (i >= 0) ringListeners.splice(i, 1);
        };
      },
      sim: {
        on: () => () => {},
      },
    } as unknown as App;

    const ctrl = attachFirstLap(app, {
      doc: doc as unknown as Document,
      storage,
      playChime: () => {},
    });
    // Start a lap via UI button.
    const startBtn = doc.body.findButtons().find((b) => b.textContent === 'Start a lap here');
    expect(startBtn).toBeDefined();
    startBtn?.dispatchEvent(new Event('click'));

    expect(actions.some((a) => a.type === 'place')).toBe(false);
    const setAction = actions.find((a) => a.type === 'setLapCairn');
    expect(setAction).toMatchObject({
      type: 'setLapCairn',
      pos: at(150),
    });
    expect(typeof setAction?.id).toBe('string');

    // Late signal-cairns activation triggers an immediate setLapCairn replay.
    actions.length = 0;
    doc.dispatchEvent(
      new CustomEvent(SIGNAL_CAIRNS_EVENT, { detail: { active: true, cairns: [] } }),
    );
    expect(actions).toEqual([setAction]);

    // Abandoning dispatches clearLapCairn.
    actions.length = 0;
    const abandonBtn = doc.body.findButtons().find((b) => b.textContent === 'Abandon lap');
    expect(abandonBtn).toBeDefined();
    abandonBtn?.dispatchEvent(new Event('click'));
    expect(actions).toEqual([{ type: 'clearLapCairn' }]);

    // Ring switch to a non-lap ring dispatches clearLapCairn; stop() clears cleanly too.
    actions.length = 0;
    for (const fn of ringListeners) {
      fn({ spec: great, spawn: at(0), look: [0, 0], timeS: 20 } as unknown as AppRingUpdate);
    }
    expect(actions).toEqual([{ type: 'clearLapCairn' }]);

    actions.length = 0;
    ctrl.stop();
    expect(actions).toEqual([{ type: 'clearLapCairn' }]);
  });

  it.each([
    { clock: 'free', scale: 1 },
    { clock: 'real', scale: 1 },
    { clock: 'real', scale: 100 },
    { clock: 'real', scale: 0 },
  ])(
    'times the lap and journal on $clock time at $scale× preview (#5164, #5319)',
    ({ clock, scale }) => {
      const doc = new FakeDoc();
      const storage = memoryStorage();
      const journalActions: unknown[] = [];
      doc.addEventListener(FIELD_JOURNAL_ACTION_EVENT, (ev) => {
        journalActions.push((ev as CustomEvent).detail);
      });
      type View = { pos: RingPos; timeS: number; ringNowS?: number; mode: 'walk' };
      const viewListeners: Array<(m: View) => void> = [];
      const real = clock === 'real';
      const app = {
        spec: island,
        ringRealTime: real,
        readCurrentView: () => ({
          pos: at(150),
          look: [0, 0] as [number, number],
          timeS: real ? 5000 : 10,
          mode: 'walk' as const,
        }),
        onRingChange: () => () => {},
        sim: {
          on: (type: string, fn: (m: View) => void) => {
            if (type === 'view') viewListeners.push(fn);
            return () => {};
          },
        },
      } as unknown as App;

      const ctrl = attachFirstLap(app, {
        doc: doc as unknown as Document,
        storage,
        playChime: () => {},
      });
      const n = Math.ceil(C / 40);
      function send(i: number) {
        const pos = at(150 + (C * i) / n);
        const timeS = (real ? 5000 : 10) + i * 30 * scale;
        const ringNowS = real ? 10 + i * 30 : undefined;
        for (const fn of viewListeners) fn({ pos, timeS, ringNowS, mode: 'walk' });
      }
      if (real) {
        expect(ctrl.model.start()).toEqual({ ok: false, reason: 'no-position' });
        send(0);
      }
      doc.body
        .findButtons()
        .find((b) => b.textContent === 'Start a lap here')
        ?.dispatchEvent(new Event('click'));
      for (let i = 1; i <= n; i++) send(i);

      expect(ctrl.model.state).toMatchObject({
        phase: 'complete',
        lap: { startedSimS: 10, completedSimS: 10 + (n - 1) * 30, mode: 'foot' },
      });

      expect(journalActions).toHaveLength(1);
      expect(journalActions[0]).toMatchObject({
        action: 'record-lap',
        pos: at(150),
        lapLengthM: C,
      });
      expect((journalActions[0] as { simTimeS: number }).simTimeS).toBe(10 + (n - 1) * 30);
      ctrl.stop();
    },
  );
});

describe('first-lap words', () => {
  it('formats distances, times and progress', () => {
    expect(formatLapDistance(840)).toBe('840 m');
    expect(formatLapDistance(12_940)).toBe('12.9 km');
    expect(formatLapDistance(31_457_300)).toBe('31,457 km');
    expect(formatLapDuration(50)).toBe('50 s');
    expect(formatLapDuration(1260)).toBe('21 min');
    expect(formatLapDuration(14_629)).toBe('4.1 h');
    expect(formatLapPercent(0.0312)).toBe('3.1%');
    expect(formatLapPercent(0.379)).toBe('37%');
    expect(formatLapPercent(1)).toBe('99.9%');
    expect(lapOfferLine(estimateFor(island))).toBe('20.5 km round. About 4.1 h on foot.');
  });

  it('tucks idle card on bare / when initialVisible is false and reveals via arcward:open-first-lap or Not now (#5375)', () => {
    const doc = new FakeDoc();
    const storage = memoryStorage();
    const app = {
      spec: island,
      ringRealTime: false,
      readCurrentView: () => ({
        pos: at(150),
        look: [0, 0] as [number, number],
        timeS: 10,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
      sim: { on: () => () => {} },
    } as unknown as App;

    const ctrl = attachFirstLap(app, {
      doc: doc as unknown as Document,
      storage,
      initialVisible: false,
      playChime: () => {},
    });
    const host = doc.body.children.find((c) => c.className === 'aw-fl-host');
    expect(host?.hidden).toBe(true);

    const openEv = new Event('arcward:open-first-lap', { cancelable: true });
    expect(doc.dispatchEvent(openEv)).toBe(false);
    expect(host?.hidden).toBe(false);

    doc.body
      .findButtons()
      .find((b) => b.textContent === 'Not now')
      ?.dispatchEvent(new Event('click'));
    expect(host?.hidden).toBe(true);

    ctrl.stop();
  });
});

describe('first-lap shared storage & stale-tab guards (#5976)', () => {
  it('reproduces #5976 and blocks idle flushes, stale writes, and post-abandon clobbering', () => {
    const storage = memoryStorage();
    let nowMs = 1_000;
    const a = createFirstLapModel({ storage, now: () => nowMs });
    const idleB = createFirstLapModel({ storage, now: () => nowMs });
    const staleBeforeLap1 = createFirstLapModel({ storage, now: () => nowMs });
    a.setRing(island);
    idleB.setRing(island);
    staleBeforeLap1.setRing(island);

    // Start in A, advance 30% and flush.
    a.onView(at(100), 0, 'walk');
    expect(a.start().ok).toBe(true);
    let t = walk(a, 100, 100 + 0.3 * C, 0);
    a.flush();
    const writesAfterA = storage.writes;
    expect(writesAfterA).toBeGreaterThan(0);

    // Idle B flushes and switches rings: zero storage writes, A reload preserves progress.
    idleB.flush();
    idleB.setRing(great);
    expect(storage.writes).toBe(writesAfterA);

    const reloaded = createFirstLapModel({ storage });
    reloaded.setRing(island);
    expect(reloaded.state.phase).toBe('active');
    if (reloaded.state.phase === 'active')
      expect(reloaded.state.progress.fraction).toBeCloseTo(0.3, 3);

    // Stale C loaded at 30%, while A advances to 60%; C's periodic save + flush must not overwrite.
    const staleC = createFirstLapModel({ storage, now: () => nowMs });
    staleC.setRing(island);
    nowMs += 10_000;
    t = walk(a, 100 + 0.3 * C, 100 + 0.6 * C, t);
    a.flush();
    const writesAt60 = storage.writes;

    nowMs += 10_000;
    staleC.onView(at(100 + 0.32 * C), 500, 'walk');
    staleC.flush();
    expect(storage.writes).toBe(writesAt60);
    expect(staleC.state.phase).toBe('active');
    if (staleC.state.phase === 'active') expect(staleC.state.progress.fraction).toBeCloseTo(0.6, 3);

    // A abandons: stale active D cannot resurrect via flush or double-abandon.
    const staleD = createFirstLapModel({ storage, now: () => nowMs });
    staleD.setRing(island);
    expect(a.abandon()).toBe(true);
    const writesAfterAbandon = storage.writes;
    staleD.onView(at(100 + 0.61 * C), 600, 'walk');
    staleD.flush();
    expect(staleD.abandon()).toBe(false);
    expect(storage.writes).toBe(writesAfterAbandon);

    const afterAbandonReload = createFirstLapModel({ storage });
    afterAbandonReload.setRing(island);
    expect(afterAbandonReload.state).toMatchObject({ phase: 'idle', lapsDone: 0 });
    expect(afterAbandonReload.lapCairn).toBeNull();

    // A completes lap #1; staleBeforeLap1 starts lap #2 and preserves lap #1 via pre-start sync.
    a.onView(at(100), t + 30, 'walk');
    expect(a.start().ok).toBe(true);
    t = walk(a, 100, 100 + C, t + 30);
    expect(a.state.phase).toBe('complete');
    a.dismiss();

    staleBeforeLap1.onView(at(200), 9000, 'walk');
    expect(staleBeforeLap1.start().ok).toBe(true);
    const resumeLap2 = createFirstLapModel({ storage });
    resumeLap2.setRing(island);
    expect(resumeLap2.state.phase).toBe('active');
    expect(resumeLap2.abandon()).toBe(true);
    expect(resumeLap2.state).toMatchObject({ phase: 'idle', lapsDone: 1 });

    // Corrupt storage entry does not block recovery, and failed setItem keeps dirty=true for flush retry.
    const storageKey = [...storage.map.keys()][0] as string;
    storage.map.set(storageKey, '{corrupt');
    const flakyStorage = {
      ...storage,
      failNext: true,
      setItem: (k: string, v: string) => {
        if (flakyStorage.failNext) throw new Error('QuotaExceededError');
        storage.setItem(k, v);
      },
    };
    const rec = createFirstLapModel({ storage: flakyStorage });
    rec.setRing(island);
    rec.onView(at(300), 10_000, 'walk');
    expect(rec.start().ok).toBe(true);
    expect(storage.getItem(storageKey)).toBe('{corrupt');
    flakyStorage.failNext = false;
    rec.flush();
    const afterRecovery = createFirstLapModel({ storage });
    afterRecovery.setRing(island);
    expect(afterRecovery.state.phase).toBe('active');
  });

  it('guards visibility, pagehide, abandonment, and visible resume across attached tabs', () => {
    const storage = memoryStorage();
    const docA = new FakeDoc();
    const winA = new EventTarget();
    const docB = new FakeDoc();
    const winB = new EventTarget();
    const viewListenersA: Array<(m: { pos: RingPos; timeS: number; mode: 'walk' }) => void> = [];
    const actionsA: Array<Record<string, unknown>> = [];
    const actionsB: Array<Record<string, unknown>> = [];
    docA.addEventListener(SIGNAL_CAIRNS_ACTION_EVENT, (ev) =>
      actionsA.push((ev as CustomEvent<Record<string, unknown>>).detail),
    );
    docB.addEventListener(SIGNAL_CAIRNS_ACTION_EVENT, (ev) =>
      actionsB.push((ev as CustomEvent<Record<string, unknown>>).detail),
    );

    const makeApp = (
      viewListeners?: Array<(m: { pos: RingPos; timeS: number; mode: 'walk' }) => void>,
    ) =>
      ({
        spec: island,
        ringRealTime: false,
        readCurrentView: () => ({
          pos: at(100),
          look: [0, 0] as [number, number],
          timeS: 0,
          mode: 'walk' as const,
        }),
        onRingChange: () => () => {},
        sim: {
          on: (type: string, fn: (m: { pos: RingPos; timeS: number; mode: 'walk' }) => void) => {
            if (type === 'view' && viewListeners) viewListeners.push(fn);
            return () => {};
          },
        },
      }) as unknown as App;

    const ctrlA = attachFirstLap(makeApp(viewListenersA), {
      doc: docA as unknown as Document,
      win: winA,
      storage,
      playChime: () => {},
    });
    const ctrlB = attachFirstLap(makeApp(), {
      doc: docB as unknown as Document,
      win: winB,
      storage,
      playChime: () => {},
    });

    // Start in A and walk 25%, then hide docA -> storage records 25%.
    docA.body
      .findButtons()
      .find((b) => b.textContent === 'Start a lap here')
      ?.dispatchEvent(new Event('click'));
    const steps = Math.ceil((0.25 * C) / 40);
    for (let i = 1; i <= steps; i++) {
      const pos = at(100 + (0.25 * C * i) / steps);
      for (const fn of viewListenersA) fn({ pos, timeS: i * 30, mode: 'walk' });
    }
    docA.visibilityState = 'hidden';
    docA.dispatchEvent(new Event('visibilitychange'));
    const writesAfterAHide = storage.writes;

    // Idle B goes through hidden visibilitychange + pagehide: 0 writes, reload preserves 25%.
    docB.visibilityState = 'hidden';
    docB.dispatchEvent(new Event('visibilitychange'));
    winB.dispatchEvent(new Event('pagehide'));
    expect(storage.writes).toBe(writesAfterAHide);

    // Switching idle B to visible resumes the 25% active lap and lights the arch lap cairn.
    actionsB.length = 0;
    docB.visibilityState = 'visible';
    docB.dispatchEvent(new Event('visibilitychange'));
    expect(ctrlB.model.state.phase).toBe('active');
    if (ctrlB.model.state.phase === 'active') {
      expect(ctrlB.model.state.progress.fraction).toBeCloseTo(0.25, 2);
    }
    expect(actionsB.some((a) => a.type === 'setLapCairn')).toBe(true);
    ctrlB.stop();
    expect(storage.writes).toBe(writesAfterAHide);

    // Re-open B2 at 25%, advance A to 45% on pagehide, then resume B2 on visibility=visible.
    const docB2 = new FakeDoc();
    docB2.visibilityState = 'hidden';
    const winB2 = new EventTarget();
    const actionsB2: Array<Record<string, unknown>> = [];
    docB2.addEventListener(SIGNAL_CAIRNS_ACTION_EVENT, (ev) =>
      actionsB2.push((ev as CustomEvent<Record<string, unknown>>).detail),
    );
    const ctrlB2 = attachFirstLap(
      {
        ...makeApp(),
        ringRealTime: true,
      } as unknown as App,
      {
        doc: docB2 as unknown as Document,
        win: winB2,
        storage,
        playChime: () => {},
      },
    );

    for (let i = 1; i <= steps; i++) {
      const pos = at(100 + 0.25 * C + (0.2 * C * i) / steps);
      for (const fn of viewListenersA) fn({ pos, timeS: (steps + i) * 30, mode: 'walk' });
    }
    winA.dispatchEvent(new Event('pagehide'));

    actionsB2.length = 0;
    docB2.visibilityState = 'visible';
    docB2.dispatchEvent(new Event('visibilitychange'));
    expect(ctrlB2.model.state.phase).toBe('active');
    if (ctrlB2.model.state.phase === 'active') {
      expect(ctrlB2.model.state.progress.fraction).toBeCloseTo(0.45, 2);
    }
    expect(actionsB2).toEqual([]);

    // Abandon in A, then stale B2 pagehide + hidden visibilitychange keep abandonment intact.
    docA.body
      .findButtons()
      .find((b) => b.textContent === 'Abandon lap')
      ?.dispatchEvent(new Event('click'));
    const writesAfterAbandon = storage.writes;

    ctrlB2.model.onView(at(100 + 0.46 * C), 5000, 'walk');
    actionsB2.length = 0;
    winB2.dispatchEvent(new Event('pagehide'));
    expect(storage.writes).toBe(writesAfterAbandon);
    expect(ctrlB2.model.state.phase).toBe('idle');
    expect(actionsB2).toContainEqual({ type: 'clearLapCairn' });

    ctrlA.stop();
    ctrlB2.stop();
  });
});

function estimateFor(spec: RingSpec) {
  return estimateLapTimes(spec.circumferenceM, spec.spinMps);
}
