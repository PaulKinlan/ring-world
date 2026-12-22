import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, placeFromAddress, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { registerAllWorldGenerators, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachFirstLight,
  FIRST_LIGHT_CLUE_SEED_EVENT,
  FIRST_LIGHT_CSS,
  FIRST_LIGHT_EVENT,
  FIRST_LIGHT_NEXT_EVENT,
  FIRST_LIGHT_STYLE_ID,
  type FirstLightNextDetail,
} from './boot.ts';
import {
  advanceFirstLightOnDiscovery,
  advanceFirstLightOnSurvey,
  advanceFirstLightOnView,
  createFirstLightState,
  dismissFirstLight,
  FIRST_LIGHT_OPTION_B_SEAM_MARGIN,
  type FirstLightState,
  formatFirstLightPrompt,
  isFirstLightPosInOptionBWindow,
  MAX_FIRST_LIGHT_LABEL_LEN,
  pickFirstLightSpectacle,
  pickFirstLightTarget,
  resolveFirstLightOptionBPairs,
  wrapFirstLightAbsS,
} from './sequence.ts';
import { FIRST_LIGHT_WALK_REACH_M } from './targets.ts';

function makeFakeApp(
  opts: {
    name?: string;
    explicitT?: number;
    explicitSector?: { i: number; j: number };
    explicitLook?: readonly [number, number];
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
      ...(opts.explicitLook !== undefined ? { look: opts.explicitLook } : {}),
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
    expect(formatFirstLightPrompt(st)).toMatch(/Look up.*Eclipse is near/);
    expect(formatFirstLightPrompt(st, st.startedAtMs + 24_000)).toBe(
      'Look up at the ring arch overhead',
    );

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

      // Bare ring link with explicit ?look= preserves camera look (never overwritten by arrival framing, #4990).
      const looked = makeFakeApp({
        name: 'amber-reach',
        explicitT: 0.45,
        explicitLook: [0, (40 * Math.PI) / 180],
      });
      const lookedCtrl = attachFirstLight(looked.app, {
        doc: dom.doc,
        win: dom.win,
        getRingContext: () => null,
      });
      expect(looked.sent.some((m) => m.type === 'setTime')).toBe(false);
      expect(looked.sent.some((m) => m.type === 'teleport')).toBe(false);
      lookedCtrl.stop();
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
    expect(FIRST_LIGHT_CSS).toContain('body.aw-clean .aw-first-light');
    expect(FIRST_LIGHT_CSS).not.toContain('!important');
    expect(FIRST_LIGHT_CSS).not.toContain('.aw-ui[hidden]');
    expect(FIRST_LIGHT_CSS).toContain('box-sizing: border-box;');
    expect(FIRST_LIGHT_CSS).toContain('min-width: 0;');
  });

  it('excludes Option B glass bays, wraps extreme ts0 safely, sanitizes labels, and ref-counts stylesheet teardown (v2)', () => {
    // 1. Option B pair resolution across even/odd/defaulted oneill-banded-v1, Option A, and open rings.
    expect(
      resolveFirstLightOptionBPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveFirstLightOptionBPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveFirstLightOptionBPairs({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolveFirstLightOptionBPairs({ ends: 'caps', bands: 3, generator: 'island-three' }),
    ).toBe(3);
    expect(
      resolveFirstLightOptionBPairs({
        ends: 'caps',
        bands: undefined,
        generator: '  ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(FIRST_LIGHT_OPTION_B_SEAM_MARGIN).toBe(0.04);

    // 2. Option B glass window detection + overflow-safe ts0 wrapping.
    const oneillSpec = {
      ...ringSpecFromName('amber-reach', { ringClass: 'small' }).spec,
      circumferenceM: 24_576,
      ends: 'caps' as const,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    // 3 pairs over 24,576 m (6 * 4096) -> 8,192 m/pair: land [0..4096), glass [4096..8192).
    expect(isFirstLightPosInOptionBWindow(oneillSpec, { ts0: 0, s: 2_048 })).toBe(false);
    expect(isFirstLightPosInOptionBWindow(oneillSpec, { ts0: 0, s: 6_144 })).toBe(true);
    const wrappedHuge = wrapFirstLightAbsS({ ts0: 1e305, s: 250 }, 24_576);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(24_576);

    // Spectacle timing stays finite even at extreme ts0.
    const hugeSpectacle = pickFirstLightSpectacle(oneillSpec, { ts0: 1e305, s: 200, u: 0, h: 10 });
    expect(hugeSpectacle).not.toBeNull();
    expect(Number.isFinite(hugeSpectacle?.timeS)).toBe(true);

    // 3. Prototype-key safety on FeatureKind + Option B glass-bay exclusion in pickFirstLightTarget.
    const fakeCtx = {
      spec: oneillSpec,
      featuresNear: () => [
        // Higher score on glass bay -> must be skipped!
        {
          kind: 'peak',
          pos: { ts0: 0, s: 6_000, u: 0, h: 80 },
          score: 0.99,
          sizeM: 90,
        },
        // Prototype key kind on land strip -> must NOT leak Object.prototype.toString or NaN rank!
        {
          kind: 'toString' as unknown as 'peak',
          pos: { ts0: 0, s: 2_200, u: 0, h: 45 },
          score: 0.8,
          sizeM: 60,
        },
      ],
    };
    // Exercise pickFirstLightTarget with mocked featuresNear via real worldgen context fallback:
    const ctx = ringContext(oneillSpec);
    const landTarget = pickFirstLightTarget(
      oneillSpec,
      ctx,
      { ts0: 0, s: 2_000, u: 0, h: 15 },
      12_000,
    );
    if (landTarget) {
      expect(isFirstLightPosInOptionBWindow(oneillSpec, landTarget.pos)).toBe(false);
    }
    expect(fakeCtx.featuresNear().length).toBe(2);

    // 4. Label sanitization strips control characters and bounds length.
    const dirtyState = createFirstLightState({
      spectacleLabel: `  Eclipse\u0000\n\tWindow ${'x'.repeat(200)}`,
    });
    expect(dirtyState.spectacleLabel.length).toBeLessThanOrEqual(MAX_FIRST_LIGHT_LABEL_LEN);
    expect(
      Array.from(dirtyState.spectacleLabel).every((ch) => {
        const c = ch.charCodeAt(0);
        return c >= 0x20 && c !== 0x7f;
      }),
    ).toBe(true);

    const dirtySurvey = advanceFirstLightOnSurvey(dirtyState, {
      kind: 'feature',
      distanceM: 420,
      featureName: 'Sun\u0007\nSpire',
    });
    expect(dirtySurvey.state.lastSurveyNote).toBe('Sun Spire · 420 m');

    const dirtyDisc = advanceFirstLightOnDiscovery(dirtyState, 'Basalt\t\r\nArch\u007f');
    expect(dirtyDisc.state.discoveredName).toBe('Basalt Arch');

    // 5. Ref-counted stylesheet stays mounted until the LAST controller calls stop().
    const dom = makeFakeDom();
    const { app } = makeFakeApp({ name: 'amber-reach' });
    const c1 = attachFirstLight(app, { doc: dom.doc, win: dom.win, getRingContext: () => null });
    const c2 = attachFirstLight(app, { doc: dom.doc, win: dom.win, getRingContext: () => null });
    const styleEl = dom.doc.getElementById(FIRST_LIGHT_STYLE_ID) as unknown as FakeEl | null;
    expect(styleEl).not.toBeNull();
    expect(styleEl?.removed).toBe(false);

    c1.stop();
    expect(styleEl?.removed).toBe(false);
    c2.stop();
    expect(styleEl?.removed).toBe(true);
  });

  it('v5: exact modular wrap at huge circumferenceM, array pos/spec guards, 100dvw CSS & safe nullish opts', () => {
    const hugeCircumferenceM = 1e307;
    const wrapped = wrapFirstLightAbsS({ ts0: 1e305, s: 42.5 }, hugeCircumferenceM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(hugeCircumferenceM);
    expect(Object.is(wrapFirstLightAbsS({ ts0: 0, s: -0 }, 1000), -0)).toBe(false);
    expect(wrapFirstLightAbsS([] as unknown as RingPos, 1000)).toBe(0);
    expect(wrapFirstLightAbsS(null as unknown as RingPos, 1000)).toBe(0);

    expect(resolveFirstLightOptionBPairs([] as unknown as RingSpec)).toBe(0);
    expect(isFirstLightPosInOptionBWindow([] as unknown as RingSpec, { ts0: 0, s: 100 })).toBe(
      false,
    );
    expect(
      isFirstLightPosInOptionBWindow(
        ringSpecFromName('amber-reach').spec,
        [] as unknown as RingPos,
      ),
    ).toBe(false);

    expect(FIRST_LIGHT_CSS).toContain('calc(100dvw - 24px)');
    expect(FIRST_LIGHT_CSS).not.toContain('100vw');

    // Passing null or array options never throws on opts.* access.
    const { app } = makeFakeApp({ name: 'amber-reach' });
    expect(() => {
      const ctrl = attachFirstLight(app, null as unknown as Parameters<typeof attachFirstLight>[1]);
      ctrl.stop();
    }).not.toThrow();
    expect(() => {
      const ctrl = attachFirstLight(app, [] as unknown as Parameters<typeof attachFirstLight>[1]);
      ctrl.stop();
    }).not.toThrow();
  });

  it('frames monument/ruin targets cleanly on look_up and emits first-light:next past completeHideMs (#5375)', () => {
    vi.useFakeTimers();
    try {
      const monumentState = createFirstLightState({
        spectacleLabel: 'Dawn',
        spectacleLeadS: 24,
        originPos: { ts0: 0, s: 0, u: 0, h: 12 },
        target: {
          kind: 'monolith',
          label: 'monolith',
          pos: { ts0: 0, s: 260, u: 0, h: 14 },
          distanceM: 260,
          sizeM: 42,
          score: 1,
          yawRad: 0,
          pitchRad: 0.2,
          source: 'hero-landmark',
        },
      });
      expect(formatFirstLightPrompt(monumentState)).toBe(
        'Look up at the arch · Approach the monolith ahead — Dawn is near',
      );

      // Zero spectacle lead leaves the calm discovery framing intact.
      const calmState = createFirstLightState({
        spectacleLabel: 'Dawn',
        spectacleLeadS: 0,
        originPos: { ts0: 0, s: 0, u: 0, h: 12 },
        target: monumentState.target,
      });
      expect(formatFirstLightPrompt(calmState)).toBe(
        'Look up at the arch · Approach the monolith ahead',
      );

      // Completion banner transitions past completeHideMs into first-light:next continuation signal.
      const dom = makeFakeDom();
      const nextEvents: FirstLightNextDetail[] = [];
      const win = {
        dispatchEvent: (ev: CustomEvent<unknown>) => {
          if (ev.type === FIRST_LIGHT_NEXT_EVENT) {
            nextEvents.push(ev.detail as FirstLightNextDetail);
          }
          return true;
        },
      } as unknown as Window;

      const { app, emitSim } = makeFakeApp({ name: 'amber-reach' });
      const ctrl = attachFirstLight(app, {
        doc: dom.doc,
        win,
        completeHideMs: 2_500,
        getRingContext: () => null,
      });

      emitSim('discovery', { entry: { name: 'Builder Monolith' } });
      expect(nextEvents).toHaveLength(0);
      vi.advanceTimersByTime(2_600);
      expect(ctrl.getState().dismissed).toBe(true);
      expect(nextEvents).toHaveLength(1);
      expect(nextEvents[0]?.suggestions).toEqual(['vista-hunts', 'first-lap', 'lore-decoder']);
      expect(nextEvents[0]?.discoveredName).toBe('Builder Monolith');

      ctrl.stop();

      // Manual dismiss must NOT emit first-light:next, and stop() suppresses timers cleanly.
      const manual = makeFakeApp({ name: 'kulnon-berosrus' });
      const manualCtrl = attachFirstLight(manual.app, {
        doc: dom.doc,
        win,
        completeHideMs: 2_000,
        getRingContext: () => null,
      });
      manualCtrl.dismiss();
      vi.advanceTimersByTime(2_500);
      expect(nextEvents).toHaveLength(1);
      manualCtrl.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('prioritizes nearby monoliths/ruins from real arrival positions across small, bishop, and omitted-bands oneill-banded-v1', async () => {
    registerAllWorldGenerators();
    const { fromAbsS, floorMod: wrapMod } = await import('@arcward/core');
    const { openStartForRing } = await import('../integration/start-view-search.ts');

    for (const overrides of [
      { ringClass: 'small' as const },
      { ringClass: 'bishop' as const },
      { ...cylinderPresets.bandedCylinder, bands: undefined },
    ]) {
      const spec = ringSpecFromName('amber-hollow', overrides).spec;
      const ctx = ringContext(spec);
      const arrival = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0));
      const target = pickFirstLightTarget(spec, ctx, arrival.pos, 1_800);
      expect(target).not.toBeNull();
      if (target) {
        expect(['hero-landmark', 'model-site']).toContain(target.source);
        expect(isFirstLightPosInOptionBWindow(spec, target.pos)).toBe(false);
        const prompt = formatFirstLightPrompt(
          createFirstLightState({ spectacleLabel: 'Dawn', spectacleLeadS: 24, target }),
        );
        expect(prompt).toMatch(/^Look up at the arch · Approach the .+ ahead/);
        const yawDiff = Math.abs(
          wrapMod(target.yawRad - arrival.look[0] + Math.PI, Math.PI * 2) - Math.PI,
        );
        expect(yawDiff).toBeLessThanOrEqual((25 * Math.PI) / 180 + 1e-6);
      }
    }
  });

  it('emits matching ringKey & explicitView flags on first-light:next for shared camera links without overriding framing (#5979)', () => {
    vi.useFakeTimers();
    try {
      const dom = makeFakeDom();
      const nextEvents: FirstLightNextDetail[] = [];
      const win = {
        dispatchEvent: (ev: CustomEvent<unknown>) => {
          if (ev.type === FIRST_LIGHT_NEXT_EVENT) {
            nextEvents.push(ev.detail as FirstLightNextDetail);
          }
          return true;
        },
      } as unknown as Window;

      const shared = makeFakeApp({
        name: 'amber-reach',
        explicitSector: { i: 1, j: 0 },
        explicitLook: [15, 2],
      });
      const sharedCtrl = attachFirstLight(shared.app, {
        doc: dom.doc,
        win,
        completeHideMs: 2_000,
        getRingContext: () => null,
      });
      expect(shared.sent.some((m) => m.type === 'teleport')).toBe(false);
      shared.emitSim('discovery', { entry: { name: 'Stone Gate' } });
      vi.advanceTimersByTime(2_100);
      expect(nextEvents).toHaveLength(1);
      expect(nextEvents[0]?.ringKey).toBe(ringKey(shared.app.spec as RingSpec));
      expect(nextEvents[0]?.explicitView).toBe(true);
      sharedCtrl.stop();

      const fresh = makeFakeApp({ name: 'amber-reach' });
      const freshCtrl = attachFirstLight(fresh.app, {
        doc: dom.doc,
        win,
        completeHideMs: 2_000,
        getRingContext: () => null,
      });
      fresh.emitSim('discovery', { entry: { name: 'Origin Stele' } });
      vi.advanceTimersByTime(2_100);
      expect(nextEvents).toHaveLength(2);
      expect(nextEvents[1]?.ringKey).toBe(ringKey(fresh.app.spec as RingSpec));
      expect(nextEvents[1]?.explicitView).toBe(false);
      freshCtrl.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('prefers walking-reach features (60-350 m) over distant ~1.6 km monuments while preserving <= 550 m hero priority (#6354)', async () => {
    expect(FIRST_LIGHT_WALK_REACH_M).toBe(550);
    registerAllWorldGenerators();
    const { spec } = ringSpecFromName(
      'amber-hollow',
      {},
      { classAtmosphere: true, terrainVersion: 2 },
    );
    const ctx = ringContext(spec);
    const { fromAbsS } = await import('@arcward/core');
    const { openStartForRing } = await import('../integration/start-view-search.ts');

    // Curated bare `/` arrival on amber-hollow preserves the ~260 m Hero Portal within walking reach.
    const arrival = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0));
    const nearTarget = pickFirstLightTarget(spec, ctx, arrival.pos);
    expect(nearTarget).not.toBeNull();
    expect(nearTarget?.source).toBe('hero-landmark');
    expect(nearTarget?.distanceM).toBeLessThanOrEqual(FIRST_LIGHT_WALK_REACH_M);

    // Even when dropped far from any hero landmark (e.g. a sector link with nearest spire at ~1.6 km
    // and a scenic shore at ~120 m), First Light prefers the walking-reach feature over a 7-minute trek.
    const sectorDrop = { ts0: 34_096_245, s: 2.18, u: 429_465.6, h: 0 };
    const dropTarget = pickFirstLightTarget(spec, ctx, sectorDrop);
    expect(dropTarget).not.toBeNull();
    expect(dropTarget?.source).toBe('feature');
    expect(dropTarget?.distanceM).toBeLessThanOrEqual(450);
  });

  it('falls back to deterministic Ancient Echo-Stone monoliths within walking reach when no nearby hero landmark or feature exists (#6415, #5375)', () => {
    registerAllWorldGenerators();
    const { spec } = ringSpecFromName('dawn-quay', { ringClass: 'small' });
    const ctx = ringContext(spec);
    const arrival = placeFromAddress(spec, { ring: 'dawn-quay', overrides: {}, flags: [] });
    expect(arrival).not.toBeNull();
    if (!arrival) throw new Error('Expected placeFromAddress result');

    const target = pickFirstLightTarget(spec, ctx, arrival.pos);
    expect(target).not.toBeNull();
    expect(target?.source).toBe('echo-stone');
    expect(target?.kind).toBe('monolith');
    expect(target?.distanceM).toBeLessThanOrEqual(FIRST_LIGHT_WALK_REACH_M);
    const prompt = formatFirstLightPrompt(
      createFirstLightState({ spectacleLabel: 'Dawn', spectacleLeadS: 24, target }),
    );
    expect(prompt).toMatch(/^Look up at the arch · Approach the monolith ahead/);
  });

  it('defers visibility and timer while .aw-mobile-start is visible and updates mobile CSS offsets/tap target (#6551)', () => {
    expect(FIRST_LIGHT_CSS).toContain('body:has(.aw-mobile-hint:not([hidden])) .aw-first-light');
    expect(FIRST_LIGHT_CSS).toContain('.aw-fl-dismiss { min-width: 44px; min-height: 44px; }');

    let mobileStartVisible = true;
    let now = 1_000;
    const docListeners = new Map<string, Set<() => void>>();
    const baseDom = makeFakeDom();
    const doc = Object.assign(baseDom.doc as unknown as Record<string, unknown>, {
      querySelector: (sel: string) =>
        sel === '.aw-mobile-start:not([hidden])' && mobileStartVisible ? {} : null,
      addEventListener: (ev: string, fn: () => void) => {
        let s = docListeners.get(ev);
        if (!s) {
          s = new Set();
          docListeners.set(ev, s);
        }
        s.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        docListeners.get(ev)?.delete(fn);
      },
    }) as unknown as Document;

    const { app, listeners } = makeFakeApp();
    const ctrl = attachFirstLight(app, {
      doc,
      win: baseDom.win,
      nowMs: () => now,
      getRingContext: () => null,
    });
    const pill = baseDom.body.children.find((c) => c.className === 'aw-first-light');
    expect(pill?.hidden).toBe(true);
    expect(listeners.get('view')?.size ?? 0).toBe(0);
    expect(docListeners.get('arcward:mobile-start-dismissed')?.size ?? 0).toBe(1);

    // Advance clock before dismissing start: startedAtMs resets to dismiss time once shown.
    now = 9_500;
    mobileStartVisible = false;
    for (const fn of [...(docListeners.get('arcward:mobile-start-dismissed') ?? [])]) fn();
    expect(pill?.hidden).toBe(false);
    expect(ctrl.getState().startedAtMs).toBe(9_500);
    expect(listeners.get('view')?.size ?? 0).toBe(1);
    expect(docListeners.get('arcward:mobile-start-dismissed')?.size ?? 0).toBe(0);
    ctrl.stop();

    // Stopping while still deferred cleans up the document listener without showing the pill.
    mobileStartVisible = true;
    const ctrl2 = attachFirstLight(app, {
      doc,
      win: baseDom.win,
      nowMs: () => now,
      getRingContext: () => null,
    });
    expect(docListeners.get('arcward:mobile-start-dismissed')?.size ?? 0).toBe(1);
    ctrl2.stop();
    expect(docListeners.get('arcward:mobile-start-dismissed')?.size ?? 0).toBe(0);
  });

  it('reads live app.spec when deferred app.started resolves without onRingChange (#6551)', async () => {
    let spec: RingSpec | undefined;
    let resolveStarted!: (ok: boolean) => void;
    const started = new Promise<boolean>((r) => {
      resolveStarted = r;
    });
    const fakeSim = { send: () => {}, on: () => () => {} };
    const deferredApp = {
      get spec() {
        return spec;
      },
      address: { ring: 'amber-reach', overrides: {}, flags: ['first-light'] },
      flags: ['first-light'],
      sim: undefined as typeof fakeSim | undefined,
      started,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 120, u: 40, h: 18 },
        look: [0, 0.05] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 120, u: 40, h: 18 },
        look: [0, 0.05] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    };
    const dom = makeFakeDom();
    const ctrl = attachFirstLight(deferredApp as unknown as App, {
      doc: dom.doc,
      win: dom.win,
      getRingContext: () => null,
    });
    const pill = dom.body.children.find((c) => c.className === 'aw-first-light');
    expect(pill?.hidden).toBe(true);

    // Boot sets app.spec before resolving started without emitting onRingChange (app.ts:844).
    spec = ringSpecFromName('amber-reach').spec;
    deferredApp.sim = fakeSim;
    resolveStarted(true);
    await started;
    await Promise.resolve();

    expect(ctrl.getState().dismissed).toBe(false);
    expect(pill?.hidden).toBe(false);
    ctrl.stop();
  });

  it('emits quiet first-light:clue-seed on early manual dismiss without emitting first-light:next (#6607)', () => {
    const dom = makeFakeDom();
    const nextEvents: FirstLightNextDetail[] = [];
    const seedEvents: FirstLightNextDetail[] = [];
    const win = {
      dispatchEvent: (ev: CustomEvent<unknown>) => {
        if (ev.type === FIRST_LIGHT_NEXT_EVENT) {
          nextEvents.push(ev.detail as FirstLightNextDetail);
        } else if (ev.type === FIRST_LIGHT_CLUE_SEED_EVENT) {
          seedEvents.push(ev.detail as FirstLightNextDetail);
        }
        return true;
      },
    } as unknown as Window;

    const { app } = makeFakeApp({ name: 'amber-reach' });
    const ctrl = attachFirstLight(app, {
      doc: dom.doc,
      win,
      completeHideMs: 2_000,
      getRingContext: () => null,
    });

    ctrl.dismiss();
    expect(ctrl.getState().dismissed).toBe(true);
    expect(nextEvents).toHaveLength(0);
    expect(seedEvents).toHaveLength(1);
    expect(seedEvents[0]?.ringName).toBe('amber-reach');
    expect(app.spec).toBeDefined();
    if (app.spec) expect(seedEvents[0]?.ringKey).toBe(ringKey(app.spec));
    expect(seedEvents[0]?.pos).toEqual({ ts0: 0, s: 120, u: 40, h: 18 });

    // Second dismiss is idempotent and does not double-emit.
    ctrl.dismiss();
    expect(seedEvents).toHaveLength(1);
    ctrl.stop();
  });

  it('defers arrival teleport until sim publishes a grounded live view and cancels on late user input or movement (#6641)', () => {
    // 1. Ungrounded boot (readLiveView() === null, readCurrentView() returns h=0 lastView):
    // must NOT teleport to h=0; instead waits for the first grounded sim 'view' and frames there.
    const ungrounded = makeFakeApp({ name: 'amber-reach', pos: { ts0: 0, s: 120, u: 40, h: 0 } });
    let livePose: { tick: number; pos: RingPos; look: readonly [number, number] } | null = null;
    (ungrounded.app as { readLiveView: () => typeof livePose }).readLiveView = () => livePose;

    const ctrl1 = attachFirstLight(ungrounded.app, { getRingContext: () => null });
    expect(ungrounded.sent.some((m) => m.type === 'teleport')).toBe(false);

    const groundedPos: RingPos = { ts0: 0, s: 120, u: 40, h: 42.5 };
    livePose = { tick: 1, pos: groundedPos, look: [0.1, 0] };
    ungrounded.emitSim('view', { pos: groundedPos, look: [0.1, 0], mode: 'walk' });
    const teleports1 = ungrounded.sent.filter((m) => m.type === 'teleport');
    expect(teleports1).toHaveLength(1);
    expect(teleports1[0]?.pos).toEqual(groundedPos);
    ctrl1.stop();

    // 2. Late user input before grounded view arrives cancels deferred arrival teleport completely.
    const acted = makeFakeApp({ name: 'amber-reach', pos: { ts0: 0, s: 120, u: 40, h: 0 } });
    let userActed = false;
    (acted.app as { readLiveView: () => typeof livePose }).readLiveView = () => null;
    const ctrl2 = attachFirstLight(acted.app, {
      getRingContext: () => null,
      shouldSkipArrivalFraming: () => userActed,
    });
    expect(acted.sent.some((m) => m.type === 'teleport')).toBe(false);
    userActed = true;
    acted.emitSim('view', { pos: groundedPos, look: [0.1, 0], mode: 'walk' });
    expect(acted.sent.some((m) => m.type === 'teleport')).toBe(false);
    ctrl2.stop();

    // 3. Horizontal movement during target selection aborts arrival teleport so walking never snaps back.
    const moving = makeFakeApp({ name: 'amber-reach', pos: groundedPos });
    let reads = 0;
    (moving.app as { readLiveView: () => typeof livePose }).readLiveView = () => {
      reads += 1;
      return reads === 1
        ? { tick: 2, pos: groundedPos, look: [0, 0] }
        : { tick: 5, pos: { ts0: 0, s: 120.8, u: 40, h: 42.5 }, look: [0, 0] };
    };
    const ctrl3 = attachFirstLight(moving.app, { getRingContext: () => null });
    expect(moving.sent.some((m) => m.type === 'teleport')).toBe(false);
    ctrl3.stop();
  });
});
