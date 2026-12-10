import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachFirstLight, FIRST_LIGHT_CSS, FIRST_LIGHT_EVENT } from './boot.ts';
import {
  advanceFirstLightOnDiscovery,
  advanceFirstLightOnSurvey,
  advanceFirstLightOnView,
  createFirstLightState,
  dismissFirstLight,
  type FirstLightState,
  formatFirstLightPrompt,
  pickFirstLightSpectacle,
  pickFirstLightTarget,
} from './sequence.ts';

function makeFakeApp(
  opts: {
    name?: string;
    explicitT?: number;
    explicitSector?: { i: number; j: number };
    pos?: RingPos;
  } = {},
) {
  let spec = ringSpecFromName(opts.name ?? 'amber-reach').spec;
  const pos: RingPos = opts.pos ?? { ts0: 0, s: 120, u: 40, h: 18 };
  const sent: Array<Record<string, unknown>> = [];
  const listeners = new Map<string, Set<(msg: unknown) => void>>();
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const sim = {
    send(msg: Record<string, unknown>) {
      sent.push(msg);
    },
    on(type: string, fn: (msg: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
      return () => {
        set?.delete(fn);
      };
    },
  };

  const app = {
    get spec() {
      return spec;
    },
    address: {
      ring: opts.name ?? 'amber-reach',
      overrides: {},
      flags: ['first-light'],
      ...(opts.explicitT !== undefined ? { t: opts.explicitT } : {}),
      ...(opts.explicitSector !== undefined ? { sector: opts.explicitSector } : {}),
    },
    flags: ['first-light'],
    sim,
    readLiveView: () => ({
      tick: 1,
      pos,
      look: [0, 0.05] as const,
    }),
    readCurrentView: () => ({
      pos,
      look: [0, 0.05] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    sent,
    listeners,
    emitSim(type: string, msg: unknown) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(msg);
    },
    swapRing(name: string) {
      spec = ringSpecFromName(name).spec;
      ringListener?.({
        spec,
        address: {
          ring: name,
          overrides: {},
          flags: ['first-light'],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 12 },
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

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type: string;
  children: FakeEl[];
  readonly removed: boolean;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  addEventListener(ev: string, fn: () => void): void;
  click(): void;
  append(...nodes: FakeEl[]): void;
  remove(): void;
}

function makeFakeDom() {
  const makeEl = (tag: string): FakeEl => {
    const attrs = new Map<string, string>();
    const children: FakeEl[] = [];
    const handlers = new Map<string, Set<() => void>>();
    let removed = false;
    const el: FakeEl = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      hidden: false,
      type: '',
      children,
      get removed() {
        return removed;
      },
      setAttribute: (k: string, v: string) => {
        attrs.set(k, v);
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener: (ev: string, fn: () => void) => {
        let s = handlers.get(ev);
        if (!s) {
          s = new Set();
          handlers.set(ev, s);
        }
        s.add(fn);
      },
      click: () => {
        for (const fn of [...(handlers.get('click') ?? [])]) fn();
      },
      append: (...nodes: FakeEl[]) => {
        children.push(...nodes);
      },
      remove: () => {
        removed = true;
      },
    };
    return el;
  };

  const head = makeEl('head');
  const body = makeEl('body');
  const doc = {
    head,
    body,
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
  } as unknown as Document;

  const events: FirstLightState[] = [];
  const win = {
    dispatchEvent: (ev: CustomEvent<FirstLightState>) => {
      if (ev.type === FIRST_LIGHT_EVENT) events.push(ev.detail);
      return true;
    },
  } as unknown as Window;

  return { doc, win, body, events };
}

describe('first-light reactive arrival (docs/design/31-onboarding.md)', () => {
  it('picks shadow-square eclipse on squares rings and dawn on orbital/artificial rings', () => {
    const pos: RingPos = { ts0: 0, s: 50, u: 0, h: 10 };
    const squaresSpec = ringSpecFromName('amber-reach', { ringClass: 'great' }).spec;
    const orbitalSpec = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    const artificialSpec = ringSpecFromName('lapis-reef', { ringClass: 'ringlet' }).spec;

    const sq = pickFirstLightSpectacle(squaresSpec, pos, 24);
    expect(sq).not.toBeNull();
    expect(sq?.spectacle.kind).toBe(squaresSpec.light.kind === 'squares' ? 'eclipse' : 'dawn');
    expect(Number.isFinite(sq?.timeS)).toBe(true);

    const orb = pickFirstLightSpectacle(orbitalSpec, pos, 24);
    expect(orb).not.toBeNull();
    expect(orb?.spectacle.kind).toBe(orbitalSpec.light.kind === 'squares' ? 'eclipse' : 'dawn');
    expect(Number.isFinite(orb?.timeS)).toBe(true);

    const art = pickFirstLightSpectacle(artificialSpec, pos, 24);
    expect(art).not.toBeNull();
    expect(Number.isFinite(art?.timeS)).toBe(true);

    expect(pickFirstLightSpectacle(null as unknown as RingSpec, pos)).toBeNull();
  });

  it('finds a nearby notable landmark with finite wrap-safe bearing and arch-framing pitch', () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const ctx = ringContext(spec);
    const pos: RingPos = { ts0: 0, s: 100, u: 0, h: 15 };
    const target = pickFirstLightTarget(spec, ctx, pos, 5_000);
    if (target) {
      expect(target.distanceM).toBeGreaterThanOrEqual(45);
      expect(target.distanceM).toBeLessThanOrEqual(5_000);
      expect(Number.isFinite(target.yawRad)).toBe(true);
      expect(target.pitchRad).toBeGreaterThan(0);
      expect(target.label.length).toBeGreaterThan(0);
    }
    expect(pickFirstLightTarget(spec, null, pos)).toBeNull();
  });

  it('auto-completes look_up -> survey -> move_toward -> discover purely from player behavior and supports skip-ahead', () => {
    const origin: RingPos = { ts0: 0, s: 0, u: 0, h: 10 };
    const targetPos: RingPos = { ts0: 0, s: 220, u: 0, h: 45 };
    const circ = 10_000_000;

    let st = createFirstLightState({
      spectacleLabel: 'Eclipse',
      spectacleLeadS: 24,
      originPos: origin,
      initialYawRad: 0,
      target: {
        kind: 'ridge',
        label: 'scenic ridge',
        pos: targetPos,
        distanceM: 220,
        sizeM: 55,
        score: 0.9,
        yawRad: 0,
        pitchRad: 0.2,
      },
    });
    expect(st.step).toBe('look_up');
    expect(formatFirstLightPrompt(st)).toMatch(/Look up.*Eclipse.*24 s/);

    // Small flat look does not complete look_up.
    let tr = advanceFirstLightOnView(st, { pos: origin, look: [0.05, 0.05], mode: 'walk' }, circ);
    expect(tr.changed).toBe(false);
    st = tr.state;

    // Looking up at the arch completes look_up -> survey.
    tr = advanceFirstLightOnView(st, { pos: origin, look: [0.1, 0.35], mode: 'walk' }, circ);
    expect(tr.changed).toBe(true);
    expect(tr.newlyCompleted).toEqual(['look_up']);
    st = tr.state;
    expect(st.step).toBe('survey');
    expect(formatFirstLightPrompt(st)).toMatch(/press E to survey/);

    // Surveying the arch advances survey -> move_toward with accurate scale units (m -> km -> M km).
    const greatArch = advanceFirstLightOnSurvey(st, { kind: 'arch', distanceM: 300_000_000_000 });
    expect(greatArch.state.lastSurveyNote).toBe('Ring arch · 300.0M km across');
    const smallArch = advanceFirstLightOnSurvey(st, { kind: 'arch', distanceM: 2_000_000 });
    expect(smallArch.state.lastSurveyNote).toBe('Ring arch · 2,000 km across');

    tr = advanceFirstLightOnSurvey(st, { kind: 'arch', distanceM: 15_860_000 });
    expect(tr.changed).toBe(true);
    expect(tr.newlyCompleted).toEqual(['survey']);
    st = tr.state;
    expect(st.step).toBe('move_toward');
    expect(st.lastSurveyNote).toBe('Ring arch · 15,860 km across');
    expect(formatFirstLightPrompt(st)).toMatch(/Ring arch · 15,860 km across.*scenic ridge/);

    // Striding 40 m advances move_toward -> discover.
    tr = advanceFirstLightOnView(
      st,
      { pos: { ts0: 0, s: 45, u: 0, h: 12 }, look: [0, 0.1], mode: 'walk' },
      circ,
    );
    expect(tr.changed).toBe(true);
    expect(tr.newlyCompleted).toEqual(['move_toward']);
    st = tr.state;
    expect(st.step).toBe('discover');

    // Reaching the landmark completes the sequence.
    tr = advanceFirstLightOnView(
      st,
      { pos: { ts0: 0, s: 200, u: 0, h: 42 }, look: [0, 0.1], mode: 'walk' },
      circ,
    );
    expect(tr.changed).toBe(true);
    expect(tr.newlyCompleted).toEqual(['discover']);
    st = tr.state;
    expect(st.step).toBe('complete');
    expect(formatFirstLightPrompt(st)).toMatch(/First Light complete/);
    expect(formatFirstLightPrompt(st)).toContain('Alt+Shift+,');
    expect(formatFirstLightPrompt(st)).toContain('Options');
    expect(formatFirstLightPrompt(st)).toContain('Sound & Captions');

    // Veteran skip-ahead: firing discovery on step 1 completes all 4 steps at once.
    const fresh = createFirstLightState({ spectacleLabel: 'Dawn', originPos: origin });
    const skipped = advanceFirstLightOnDiscovery(fresh, 'Velvet Spire');
    expect(skipped.state.step).toBe('complete');
    expect(skipped.newlyCompleted).toEqual(['look_up', 'survey', 'move_toward', 'discover']);
    expect(skipped.state.discoveredName).toBe('Velvet Spire');

    // Dismiss freezes further transitions.
    const dismissed = dismissFirstLight(fresh);
    expect(dismissed.dismissed).toBe(true);
    expect(advanceFirstLightOnSurvey(dismissed, { kind: 'arch' }).changed).toBe(false);
  });

  it('frames fresh starts with setTime/teleport, preserves shared-link ?t=/sector, handles dismiss, auto-hide, ring swap & stop()', () => {
    vi.useFakeTimers();
    try {
      const dom = makeFakeDom();
      const { app, sent, emitSim, listeners, swapRing } = makeFakeApp({ name: 'amber-reach' });

      const ctrl = attachFirstLight(app, {
        doc: dom.doc,
        win: dom.win,
        completeHideMs: 2_000,
        getRingContext: () => null,
      });

      // Fresh start applies spectacle timing and initial arch-framing look.
      expect(sent.some((m) => m.type === 'setTime')).toBe(true);
      expect(sent.some((m) => m.type === 'teleport')).toBe(true);
      const pill = dom.body.children.find((c) => c.className === 'aw-first-light');
      expect(pill).toBeDefined();
      expect(pill?.hidden).toBe(false);

      // Driving discovery completes and auto-hides after completeHideMs.
      emitSim('discovery', { entry: { name: 'Sunlit Crest' } });
      expect(ctrl.getState().step).toBe('complete');
      expect(pill?.getAttribute('data-step')).toBe('complete');

      vi.advanceTimersByTime(2_100);
      expect(ctrl.getState().dismissed).toBe(true);
      expect(pill?.hidden).toBe(true);

      // Ring swap resets cleanly without overriding time/position again.
      const preSwapSent = sent.length;
      swapRing('kulnon-berosrus');
      expect(sent.length).toBe(preSwapSent);
      expect(ctrl.getState().step).toBe('look_up');
      expect(ctrl.getState().dismissed).toBe(false);

      // Clicking dismiss button hides immediately.
      const closeBtn = pill?.children.find((c) => c.className === 'aw-fl-dismiss');
      closeBtn?.click();
      expect(ctrl.getState().dismissed).toBe(true);
      expect(pill?.hidden).toBe(true);

      // Stop removes DOM and unsubscribes all sim listeners cleanly.
      ctrl.stop();
      ctrl.stop();
      expect(pill?.removed).toBe(true);
      expect(listeners.get('view')?.size ?? 0).toBe(0);
      expect(listeners.get('survey')?.size ?? 0).toBe(0);
      expect(listeners.get('discovery')?.size ?? 0).toBe(0);

      // Shared links carrying explicit ?t= and sector must NOT overwrite time or camera look.
      const shared = makeFakeApp({
        name: 'amber-reach',
        explicitT: 0.42,
        explicitSector: { i: 5, j: 1 },
      });
      const sharedCtrl = attachFirstLight(shared.app, {
        getRingContext: () => null,
      });
      expect(shared.sent.some((m) => m.type === 'setTime')).toBe(false);
      expect(shared.sent.some((m) => m.type === 'teleport')).toBe(false);
      sharedCtrl.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays well inside its 0.10 ms per-view CPU budget', async () => {
    const origin: RingPos = { ts0: 0, s: 0, u: 0, h: 10 };
    const st = createFirstLightState({
      spectacleLabel: 'Dawn',
      originPos: origin,
      initialYawRad: 0,
    });
    const steps = 1_000;
    const m = await measureBudget(
      () => {
        let cur = st;
        for (let i = 0; i < steps; i++) {
          cur = advanceFirstLightOnView(
            cur,
            { pos: { ts0: 0, s: i * 0.01, u: 0, h: 10 }, look: [0.02, 0.05], mode: 'walk' },
            10_000_000,
          ).state;
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const perViewMs = m.normalisedMs / steps;
    console.info(
      `[web-first-light] advanceView=${(perViewMs * 1000).toFixed(2)} us/view (budget 100 us, factor=${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.10 ms/view; Rule-9 10x CI cap = 1.0 ms.
    expect(perViewMs).toBeLessThan(1.0);
  });

  it('yields .aw-first-light below visible .aw-oneill-pill via #5106-clean CSS (#3088)', () => {
    expect(FIRST_LIGHT_CSS).toContain('top: 64px;');
    expect(FIRST_LIGHT_CSS).toContain(
      'body:has(.aw-oneill-pill:not([hidden])) .aw-first-light { top: 108px; }',
    );
    expect(FIRST_LIGHT_CSS).toContain('html.aw-clean .aw-first-light');
  });
});
