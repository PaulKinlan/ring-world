// Unit & real-worldgen tests for connected Builder journey clues (`#5979`):
// - Reachable real-site clue resolution (never pointing into Option-B glass or visited targets)
// - Null calm fallback when no viable destination exists
// - Explicit idempotent journal logging, waypoint gating, reload persistence, Site-2-first safety
// - Ring-switch cancellation, Escape dismissal, Clean-View hiding, coarse-pointer & contrast rules
import { formatAddress } from '@arcward/address';
import { fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { cylinderPresets, presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { FIELD_JOURNAL_ACTION_EVENT } from '@arcward/ui';
import {
  heroLandmarksNear,
  isLoreRingPosInOneillOptionBWindow,
  registerAllWorldGenerators,
  ringContext,
} from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { openStartForRing } from '../integration/start-view-search.ts';
import { attachLoreDecoder } from './boot.ts';
import {
  LORE_CLUE_CSS,
  LORE_CLUE_HOST_CLASS,
  LORE_CLUE_STYLE_ID,
  mountLoreClueUi,
} from './clue-ui.ts';
import {
  journeyDistanceM,
  LORE_CLUE_ARRIVAL_RANGE_M,
  listReachableSecondSites,
  resolveReachableJourneyClue,
} from './journey-clue.ts';
import { createMemoryLoreStore } from './store.ts';
import { type StudyRequest, searchStudy } from './study-search.ts';
import {
  LORE_CLUE_DISCOVERED_EVENT,
  LORE_CLUE_RECORDED_EVENT,
  LORE_JOURNEY_CLUE_EVENT,
  LORE_OPEN_CLUE_EVENT,
  LORE_SET_WAYPOINT_EVENT,
  type LoreJourneyClueEventDetail,
} from './types.ts';

class SyntheticEl extends EventTarget {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  type = '';
  href = '';
  hidden = false;
  children: SyntheticEl[] = [];
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  parentNode: SyntheticEl | null = null;
  removed = false;

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toLowerCase();
  }

  get firstChild(): SyntheticEl | null {
    return this.children[0] ?? null;
  }

  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }

  getAttribute(k: string): string | null {
    return Object.hasOwn(this.attrs, k) ? (this.attrs[k] ?? null) : null;
  }

  appendChild(child: SyntheticEl): SyntheticEl {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: SyntheticEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  replaceChildren(...nodes: SyntheticEl[]): void {
    this.children = [];
    this.append(...nodes);
  }

  remove(): void {
    this.removed = true;
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }

  click(): void {
    this.dispatchEvent(new Event('click'));
  }

  findAll(predicate: (el: SyntheticEl) => boolean): SyntheticEl[] {
    const out: SyntheticEl[] = [];
    const walk = (node: SyntheticEl): void => {
      if (predicate(node)) out.push(node);
      for (const ch of node.children) walk(ch);
    };
    walk(this);
    return out;
  }
}

function makeJourneyDom() {
  const docTarget = new EventTarget();
  const winTarget = new EventTarget();
  const head = new SyntheticEl('head');
  const body = new SyntheticEl('body');
  const html = new SyntheticEl('html');
  const events: Array<{ type: string; detail: unknown }> = [];

  const origDocDispatch = docTarget.dispatchEvent.bind(docTarget);
  const doc = Object.assign(docTarget, {
    head,
    body,
    documentElement: html,
    createElement: (tag: string) => new SyntheticEl(tag),
    getElementById: (id: string): SyntheticEl | null =>
      head.findAll((el) => el.id === id)[0] ?? body.findAll((el) => el.id === id)[0] ?? null,
    querySelector: (sel: string): SyntheticEl | null => {
      if (sel.includes('aw-lore-whisper')) {
        return (
          body.findAll((el) => el.className.includes('aw-lore-whisper') && !el.hidden)[0] ?? null
        );
      }
      if (sel.includes('aw-clean')) {
        return html.className.includes('aw-clean') || body.className.includes('aw-clean')
          ? html
          : null;
      }
      if (sel.startsWith('style[')) {
        return head.findAll((el) => el.tagName === 'style')[0] ?? null;
      }
      return null;
    },
    dispatchEvent(ev: Event) {
      events.push({ type: ev.type, detail: (ev as CustomEvent).detail });
      return origDocDispatch(ev);
    },
  });

  const win = Object.assign(winTarget, {
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });

  return {
    doc: doc as unknown as Document,
    win: win as unknown as Window,
    head,
    body,
    events,
  };
}

function makeTestApp(
  spec: RingSpec,
  initialPos: RingPos,
  flags: readonly string[] = ['first-light', 'lore-decoder'],
) {
  let activeSpec = spec;
  let pos = initialPos;
  const ringListeners = new Set<(next: AppRingUpdate) => void>();

  const app = {
    get spec() {
      return activeSpec;
    },
    address: {
      ring: activeSpec.name,
      sector: '0+0',
      x: 0,
      y: 0,
      t: 0.38,
      look: [0, 0] as const,
      overrides: {},
      flags: [...flags],
    },
    flags: [...flags],
    sim: {
      on: () => () => {},
    },
    readLiveView: () => ({ tick: 1, pos, look: [0, 0.05] as const }),
    readCurrentView: () => ({ pos, look: [0, 0.05] as const, timeS: 0, mode: 'walk' as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
  };

  return {
    app: app as unknown as App,
    setPos(next: RingPos) {
      pos = next;
    },
    emitRingChange(nextSpec: RingSpec, spawn: RingPos) {
      activeSpec = nextSpec;
      pos = spawn;
      for (const fn of ringListeners) {
        fn({
          spec: nextSpec,
          address: {
            ring: nextSpec.name,
            sector: '0+0',
            x: 0,
            y: 0,
            t: 0.38,
            look: [0, 0],
            overrides: {},
            flags: [...flags],
          },
          spawn,
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
          fromClass: spec.ringClass,
          toClass: nextSpec.ringClass,
          keepView: false,
        });
      }
    },
  };
}

describe('lore-decoder connected discovery journey (#5979)', () => {
  it('matches the original study clue and ignores a worker reply after changing rings', async () => {
    const spec = ringSpecFromName('verdant-halo').spec;
    const ctx = ringContext(spec);
    const hero = heroLandmarksNear(ctx, fromAbsS(0, spec.circumferenceM), 8000, 16)[0];
    if (!hero) throw new Error('Expected a Builder site');
    const harness = makeTestApp(spec, hero.pos);
    let request: StudyRequest | undefined;
    let reply: ((event: { data: unknown }) => void) | undefined;
    const terminate = vi.fn();
    vi.stubGlobal(
      'Worker',
      class {
        terminate = terminate;
        onmessage?: typeof reply;
        postMessage(data: StudyRequest) {
          if (!data.spec) return;
          request = data;
          reply = this.onmessage;
        }
      },
    );
    const ctrl = attachLoreDecoder(harness.app, { intervalMs: 0, store: createMemoryLoreStore() });
    try {
      harness.setPos({ ...hero.pos, s: hero.pos.s + 12 });
      ctrl.refreshNow(false);
      expect(ctrl.getJourneyClue()).toBeNull();
      if (!request || !reply) throw new Error('Expected an off-main search');
      const result = await searchStudy(structuredClone(request));
      expect(result.clue).not.toBeNull();
      expect(result.clue).toEqual(resolveReachableJourneyClue({ ...request, ctx }));
      harness.emitRingChange(ringSpecFromName('amber-hollow').spec, hero.pos);
      expect(terminate).toHaveBeenCalled();
      reply({ data: result });
      expect(ctrl.getJourneyClue()).toBeNull();
    } finally {
      ctrl.stop();
      vi.unstubAllGlobals();
    }
  });

  it('resolves reachable real worldgen clues outside Option-B bays across seeded rings and returns null when none are viable', () => {
    registerAllWorldGenerators();

    for (const overrides of [presets.small, presets.bishop, cylinderPresets.bandedCylinder]) {
      const spec = ringSpecFromName('amber-hollow', overrides).spec;
      const ctx = ringContext(spec);
      const arrival = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0));
      const landmarks = heroLandmarksNear(ctx, arrival.pos, 16_000, 12);
      const anchor = landmarks[0]?.pos ?? arrival.pos;
      const clue = resolveReachableJourneyClue({
        spec,
        ctx,
        history: {
          cultureSeed: 42,
          events: [
            { kind: 'origin', year: 1, concept: 'signal', headline: 'Beacon array calibrated.' },
          ],
        } as never,
        anchorSiteId: landmarks[0]?.id ?? 'anchor:0',
        anchorPos: anchor,
      });

      expect(clue).not.toBeNull();
      if (clue) {
        expect(clue.ringKey).toBe(ringKey(spec));
        expect(clue.distanceM).toBeGreaterThanOrEqual(80);
        expect(clue.distanceM).toBeLessThanOrEqual(4_500);
        expect(isLoreRingPosInOneillOptionBWindow(spec, clue.targetPos)).toBe(false);
        expect(clue.returnHref.startsWith('/')).toBe(true);
        expect(clue.clueText).toContain(clue.targetLabel);

        // If all discovered candidates are already visited, Site 1 calmly returns null (no fabricated goal).
        const allCandidates = listReachableSecondSites(spec, ctx, anchor);
        const exhausted = resolveReachableJourneyClue({
          spec,
          ctx,
          history: {
            cultureSeed: 42,
            events: [
              { kind: 'origin', year: 1, concept: 'signal', headline: 'Beacon array calibrated.' },
            ],
          } as never,
          anchorSiteId: landmarks[0]?.id ?? 'anchor:0',
          anchorPos: anchor,
          visitedPositions: allCandidates.map((c) => c.pos),
        });
        expect(exhausted).toBeNull();
      }
    }

    // Empty open-ocean coordinate with zero reachable structures returns null calmly (no fabricated claims).
    const bishopSpec = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const bishopCtx = ringContext(bishopSpec);
    expect(
      resolveReachableJourneyClue({
        spec: bishopSpec,
        ctx: bishopCtx,
        history: { cultureSeed: 42, events: [] } as never,
        anchorSiteId: 'ocean:0',
        anchorPos: { ts0: 0, s: 1_200, u: 0, h: 0 },
      }),
    ).toBeNull();

    // Null context -> calm null return without synthetic claims.
    const smallSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    expect(
      resolveReachableJourneyClue({
        spec: smallSpec,
        ctx: null,
        history: { cultureSeed: 1, events: [] } as never,
        anchorSiteId: 'anchor:0',
        anchorPos: { ts0: 0, s: 0, u: 0, h: 0 },
      }),
    ).toBeNull();
  });

  it('connects inscription clue -> idempotent journal log -> waypoint gating -> reload persistence -> Site 2 arrival & Site-2-first protection', () => {
    registerAllWorldGenerators();
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = ringContext(spec);
    const store = createMemoryLoreStore();
    const dom = makeJourneyDom();

    const farPos: RingPos = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0)).pos;
    const { app, setPos } = makeTestApp(spec, farPos, [
      'first-light',
      'lore-decoder',
      'expedition-journal',
    ]);

    const ctrl = attachLoreDecoder(app, {
      doc: dom.doc,
      win: dom.win,
      store,
      intervalMs: 0,
      getRingContext: () => ctx,
    });

    // Discover Site 1 near first-light target via first-light:next -> offers calm clue card cleanly.
    const landmarks = heroLandmarksNear(ctx, farPos, 8_000, 8);
    const firstLandmark = landmarks[0];
    expect(firstLandmark).toBeDefined();
    if (!firstLandmark) throw new Error('Expected seeded hero landmark');

    setPos(firstLandmark.pos);
    dom.win.dispatchEvent(
      new CustomEvent('first-light:next', {
        detail: {
          ringName: spec.name,
          ringKey: ringKey(spec),
          pos: firstLandmark.pos,
          target: {
            kind: firstLandmark.kind,
            label: firstLandmark.kind,
            pos: firstLandmark.pos,
            source: 'hero-landmark',
          },
          discoveredName: 'Builder Landmark',
        },
      }),
    );

    const clue = ctrl.getJourneyClue();
    expect(clue).not.toBeNull();
    if (!clue) throw new Error('Expected connected journey clue');
    expect(clue.status).toBe('active');
    expect(clue.journalRecorded).toBe(false);
    expect(dom.events.some((e) => e.type === LORE_JOURNEY_CLUE_EVENT)).toBe(true);

    // Clicking "Open clue" / dispatching LORE_OPEN_CLUE_EVENT renders non-blocking card cleanly.
    dom.win.dispatchEvent(
      new CustomEvent(LORE_OPEN_CLUE_EVENT, { detail: { clueId: clue.clueId } }),
    );
    const card = dom.body.findAll((el) => el.className.includes(LORE_CLUE_HOST_CLASS))[0];
    expect(card).toBeDefined();
    expect(card?.hidden).toBe(false);
    const recordBtn = card?.findAll((el) => el.attrs['data-action'] === 'record-clue')[0];
    expect(recordBtn).toBeDefined();

    // Explicit click logs ONE Field Journal entry and emits recorded milestone.
    recordBtn?.click();
    expect(ctrl.getJourneyClue()?.journalRecorded).toBe(true);
    const journalEventsAfterFirst = dom.events.filter((e) => e.type === FIELD_JOURNAL_ACTION_EVENT);
    expect(journalEventsAfterFirst).toHaveLength(1);
    expect(dom.events.some((e) => e.type === LORE_CLUE_RECORDED_EVENT)).toBe(true);

    // Repeating record interaction is strictly idempotent (zero duplicate journal entries).
    expect(ctrl.recordCurrentClue()).toBe(true);
    expect(dom.events.filter((e) => e.type === FIELD_JOURNAL_ACTION_EVENT)).toHaveLength(1);

    // Clicking "Set waypoint" emits waypoint request event cleanly.
    const wpBtn = card?.findAll((el) => el.attrs['data-action'] === 'set-waypoint')[0];
    expect(wpBtn).toBeDefined();
    wpBtn?.click();
    expect(dom.events.some((e) => e.type === LORE_SET_WAYPOINT_EVENT)).toBe(true);

    // Dismissing via Escape hides card; dispatching LORE_OPEN_CLUE_EVENT reopens saved state.
    const esc = new Event('keydown') as unknown as { key: string };
    esc.key = 'Escape';
    card?.dispatchEvent(esc as unknown as Event);
    expect(card?.hidden).toBe(true);
    dom.doc.dispatchEvent(
      new CustomEvent(LORE_OPEN_CLUE_EVENT, { detail: { clueId: clue.clueId } }),
    );
    expect(card?.hidden).toBe(false);
    const returnLink = card?.findAll((el) => el.attrs['data-action'] === 'return-link')[0];
    expect(returnLink?.href.startsWith('/')).toBe(true);
    expect(returnLink?.href).toBe(clue.returnHref);

    ctrl.stop();

    // Reload persistence: new controller on same store restores clue without re-duplicating journal entries.
    const dom2 = makeJourneyDom();
    const journalSpy: unknown[] = [];
    dom2.doc.addEventListener(FIELD_JOURNAL_ACTION_EVENT, (ev) =>
      journalSpy.push((ev as CustomEvent).detail),
    );
    const reloadedApp = makeTestApp(spec, farPos, ['first-light', 'lore-decoder']);
    const ctrl2 = attachLoreDecoder(reloadedApp.app, {
      doc: dom2.doc,
      win: dom2.win,
      store,
      intervalMs: 0,
      getRingContext: () => ctx,
    });
    expect(ctrl2.getJourneyClue()?.clueId).toBe(clue.clueId);
    expect(ctrl2.getJourneyClue()?.journalRecorded).toBe(true);
    expect(journalSpy).toHaveLength(0);

    // Reaching Site 2 transitions clue to 'discovered', emits completion event, and records visited target.
    reloadedApp.setPos({
      ...clue.targetPos,
      s: clue.targetPos.s + Math.min(12, LORE_CLUE_ARRIVAL_RANGE_M * 0.25),
    });
    ctrl2.refreshNow(true);
    expect(ctrl2.getJourneyClue()?.status).toBe('discovered');
    expect(dom2.events.some((e) => e.type === LORE_CLUE_DISCOVERED_EVENT)).toBe(true);
    const updatedCard = dom2.body.findAll((el) => el.className.includes(LORE_CLUE_HOST_CLASS))[0];
    expect(updatedCard?.textContent).toBe('');
    expect(
      updatedCard?.findAll((el) => el.className === 'aw-lore-clue-text')[0]?.textContent,
    ).toContain(`Reached the ${clue.targetLabel}`);

    // Site-2-first arrival on a fresh clue/store never sends the player backwards to already-visited Site 2!
    const loadedProgress = store.load(ringKey(spec));
    expect(loadedProgress.visitedTargetIds).toContain(clue.targetSiteId);
    expect(
      journeyDistanceM(
        loadedProgress.visitedTargets?.[0] ?? farPos,
        clue.targetPos,
        spec.circumferenceM,
      ),
    ).toBeLessThan(1);
    const nextClueAfterArrival = resolveReachableJourneyClue({
      spec,
      ctx,
      history: {
        cultureSeed: 42,
        events: [
          { kind: 'origin', year: 1, concept: 'signal', headline: 'Beacon array calibrated.' },
        ],
      } as never,
      anchorSiteId: firstLandmark.id,
      anchorPos: firstLandmark.pos,
      visitedPositions: loadedProgress.visitedTargets,
      excludeSiteIds: new Set(loadedProgress.visitedTargetIds),
    });
    if (nextClueAfterArrival) {
      expect(nextClueAfterArrival.targetSiteId).not.toBe(clue.targetSiteId);
    }

    ctrl2.stop();
  });

  it('respects no-waypoints opt-out, suppresses stale ring events across rapid switches, and satisfies accessibility/CSS contracts', () => {
    registerAllWorldGenerators();
    const specA = ringSpecFromName('amber-hollow', presets.small).spec;
    const specB = ringSpecFromName('solace-reach', presets.small).spec;
    const ctxA = ringContext(specA);
    const arrivalPos = openStartForRing(specA, fromAbsS(0, specA.circumferenceM, 0, 0)).pos;
    const dom = makeJourneyDom();
    const { app, emitRingChange } = makeTestApp(specA, arrivalPos, [
      'first-light',
      'lore-decoder',
      'no-waypoints',
    ]);

    const ctrl = attachLoreDecoder(app, {
      doc: dom.doc,
      win: dom.win,
      store: createMemoryLoreStore(),
      intervalMs: 0,
      getRingContext: (s: RingSpec) => (s.name === specA.name ? ctxA : null),
    });

    // Stale first-light:next from another ring must be ignored!
    const beforeEvents = dom.events.length;
    dom.win.dispatchEvent(
      new CustomEvent('first-light:next', {
        detail: {
          ringName: specB.name,
          ringKey: ringKey(specB),
          pos: { ts0: 0, s: 200, u: 0, h: 10 },
          target: null,
        } satisfies Partial<LoreJourneyClueEventDetail> & Record<string, unknown>,
      }),
    );
    expect(dom.events.length).toBe(beforeEvents);

    // Valid first-light:next on ring A + open clue hides waypoint action when `no-waypoints` is set.
    dom.win.dispatchEvent(
      new CustomEvent('first-light:next', {
        detail: {
          ringName: specA.name,
          ringKey: ringKey(specA),
          pos: arrivalPos,
          target: null,
        },
      }),
    );
    dom.win.dispatchEvent(new CustomEvent(LORE_OPEN_CLUE_EVENT, { detail: {} }));
    const card = dom.body.findAll((el) => el.className.includes(LORE_CLUE_HOST_CLASS))[0];
    expect(card).toBeDefined();
    expect(card?.findAll((el) => el.attrs['data-action'] === 'set-waypoint')).toHaveLength(0);

    // Switching ring A -> ring B hides card and clears active clue on B when B has null ctx.
    emitRingChange(specB, { ts0: 0, s: 0, u: 0, h: 0 });
    expect(ctrl.getJourneyClue()).toBeNull();
    expect(card?.hidden).toBe(true);

    // Ref-counted CSS cleans up cleanly when last UI unmounts.
    ctrl.stop();
    expect(dom.head.findAll((el) => el.id === LORE_CLUE_STYLE_ID)).toHaveLength(0);

    // UI CSS & module safety contract assertions.
    expect(LORE_CLUE_CSS).toContain('width: min(560px, calc(100dvw - 24px))');
    expect(LORE_CLUE_CSS).toContain('min-height: 44px');
    expect(LORE_CLUE_CSS).toContain('@media (pointer: coarse)');
    expect(LORE_CLUE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(LORE_CLUE_CSS).toContain('@media (forced-colors: active)');
    expect(LORE_CLUE_CSS).toContain('html.aw-clean');
    expect(LORE_CLUE_CSS).toContain('body:has(.aw-lore-whisper:not([hidden]))');
    expect(LORE_CLUE_CSS).not.toContain('!important');
    expect(formatAddress).toBeDefined();

    // Standalone UI handle Escape dismissal + Clean ref-count verification.
    let dismissed = 0;
    const uiDom = makeJourneyDom();
    const u1 = mountLoreClueUi(uiDom.doc, {
      onNoteInJournal: () => {},
      onOpenJournal: () => {},
      onSetWaypoint: () => {},
      onOpenDecoder: () => {},
      onDismiss: () => {
        dismissed += 1;
        u1.hide();
      },
    });
    const u2 = mountLoreClueUi(uiDom.doc, {
      onNoteInJournal: () => {},
      onOpenJournal: () => {},
      onSetWaypoint: () => {},
      onOpenDecoder: () => {},
      onDismiss: () => {},
    });
    const sampleUiClue = {
      clueId: 'c1',
      ringKey: 'rk1',
      anchorSiteId: 'a1',
      targetSiteId: 't1',
      targetKind: 'vault',
      targetLabel: 'Builder vault',
      targetPos: { ts0: 0, s: 500, u: 0, h: 10 },
      anchorPos: { ts0: 0, s: 100, u: 0, h: 10 },
      bearing: 'spinward',
      distanceM: 400,
      clueText: 'Inscription points to a Builder vault ~400 m spinward.',
      historyFact: 'Vault sealed early.',
      returnHref: '/r/amber-hollow',
      status: 'active' as const,
      journalRecorded: false,
    };
    u1.render(sampleUiClue, true);
    u2.render(sampleUiClue, false);
    expect(u1.visible).toBe(true);
    const uiCard = uiDom.body.findAll((el) => el.className.includes(LORE_CLUE_HOST_CLASS))[0];
    const esc = new Event('keydown') as unknown as { key: string };
    esc.key = 'Escape';
    uiCard?.dispatchEvent(esc as unknown as Event);
    expect(dismissed).toBe(1);
    expect(u1.visible).toBe(false);
    u1.remove();
    // Style remains until the last mounted card (u2) unmounts (ref-counted!).
    expect(uiDom.head.findAll((el) => el.id === LORE_CLUE_STYLE_ID)).toHaveLength(1);
    u2.remove();
    expect(uiDom.head.findAll((el) => el.id === LORE_CLUE_STYLE_ID)).toHaveLength(0);
  });

  it('skips a site already visited before Site-1 clue resolution (Site-2-first ordering)', () => {
    registerAllWorldGenerators();
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = ringContext(spec);
    const arrival = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0)).pos;
    const candidates = listReachableSecondSites(spec, ctx, arrival);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    const site2 = candidates[0];
    if (!site2) throw new Error('Expected at least one reachable candidate');

    const store = createMemoryLoreStore();
    const dom = makeJourneyDom();
    const { app, setPos } = makeTestApp(spec, site2.pos, ['first-light', 'lore-decoder']);
    const ctrl = attachLoreDecoder(app, {
      doc: dom.doc,
      win: dom.win,
      store,
      intervalMs: 0,
      getRingContext: () => ctx,
    });

    // Player walks near Site 2 first before Site-1 clue resolution -> visited target is recorded.
    ctrl.refreshNow(true);
    expect((store.load(ringKey(spec)).visitedTargets ?? []).length).toBeGreaterThan(0);

    // Moving back to Site 1 and triggering first-light:next must NOT send the player backwards to Site 2.
    setPos(arrival);
    dom.win.dispatchEvent(
      new CustomEvent('first-light:next', {
        detail: {
          ringName: spec.name,
          ringKey: ringKey(spec),
          pos: arrival,
          target: null,
        },
      }),
    );
    const resolved = ctrl.getJourneyClue();
    if (resolved) {
      expect(resolved.targetSiteId).not.toBe(site2.siteId);
    }
    expect(LORE_CLUE_CSS).toContain(
      `.${LORE_CLUE_HOST_CLASS} {\n  position: fixed;\n  bottom: 64px;\n  left: 50%;\n  transform: translateX(-50%);\n  z-index: var(--aw-z-hud-popover, 50);`,
    );
    ctrl.stop();
  });

  it('lazy-mounts Field Journal and replays the recorded clue when Open journal is clicked on default / without ?flags=field-journal (#6415, #5375)', async () => {
    registerAllWorldGenerators();
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = ringContext(spec);
    const arrival = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0)).pos;
    const firstLandmark = heroLandmarksNear(ctx, arrival, 4_500, 1)[0];
    if (!firstLandmark) throw new Error('Expected hero landmark on amber-hollow');

    const dom = makeJourneyDom();
    const store = createMemoryLoreStore();
    const { app, setPos } = makeTestApp(spec, arrival, ['first-light', 'lore-decoder']);
    const ctrl = attachLoreDecoder(app, {
      doc: dom.doc,
      win: dom.win,
      store,
      intervalMs: 0,
      getRingContext: () => ctx,
    });

    // Move near the first landmark so whisper + clue card appear.
    setPos({ ...firstLandmark.pos, s: firstLandmark.pos.s + 3 });
    ctrl.refreshNow(false);

    const card = dom.body.findAll((el) => el.className.includes(LORE_CLUE_HOST_CLASS))[0];
    const recordBtn = card?.findAll((el) => el.attrs['data-action'] === 'record-clue')[0];
    expect(recordBtn).toBeDefined();
    recordBtn?.click();

    const openBtn = card?.findAll((el) => el.attrs['data-action'] === 'open-journal')[0];
    expect(openBtn).toBeDefined();
    // Wait for the dialog itself, not a polling deadline on the cold journal import.
    const opened = new Promise<void>((resolve) => {
      function onJournal(event: Event): void {
        if ((event as CustomEvent).detail?.openDialog !== true) return;
        dom.doc.removeEventListener('arcward:field-journal', onJournal);
        resolve();
      }
      dom.doc.addEventListener('arcward:field-journal', onJournal);
    });
    openBtn?.click();
    await opened;

    const journalStates = dom.events
      .filter((e) => e.type === 'arcward:field-journal')
      .map(
        (e) =>
          e.detail as {
            active?: boolean;
            showTrigger?: boolean;
            openDialog?: boolean;
            entries?: Array<{ kind?: string }>;
          },
      );
    expect(journalStates.some((s) => s.showTrigger === false && s.openDialog === true)).toBe(true);
    expect(journalStates.some((s) => (s.entries?.length ?? 0) >= 1)).toBe(true);

    ctrl.stop();
    const lastState = dom.events
      .filter((e) => e.type === 'arcward:field-journal')
      .map((e) => e.detail as { active?: boolean })
      .pop();
    expect(lastState?.active).toBe(false);
  });

  it('chains multi-hop Builder leads across discovered clues via Next lead button and distinct studied ruins (#6607)', () => {
    registerAllWorldGenerators();
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = ringContext(spec);
    const store = createMemoryLoreStore();
    const dom = makeJourneyDom();
    const startPos: RingPos = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0)).pos;
    const { app, setPos } = makeTestApp(spec, startPos, ['first-light', 'lore-decoder']);
    const ctrl = attachLoreDecoder(app, {
      doc: dom.doc,
      win: dom.win,
      store,
      intervalMs: 0,
      getRingContext: () => ctx,
    });

    // Seed Clue #1 from a nearby landmark.
    const landmarks = heroLandmarksNear(ctx, startPos, 8_000, 12);
    const first = landmarks[0];
    expect(first).toBeDefined();
    if (!first) throw new Error('expected hero landmark');

    setPos(first.pos);
    dom.win.dispatchEvent(
      new CustomEvent('first-light:next', {
        detail: {
          ringName: spec.name,
          ringKey: ringKey(spec),
          pos: first.pos,
          target: { kind: first.kind, label: first.kind, pos: first.pos, source: 'hero-landmark' },
        },
      }),
    );

    const clue1 = ctrl.getJourneyClue();
    expect(clue1?.status).toBe('active');
    if (!clue1) throw new Error('expected clue 1');

    // Arrive at Clue #1 target -> discovered card shows "Next lead" button.
    setPos(clue1.targetPos);
    ctrl.refreshNow(false);
    expect(ctrl.getJourneyClue()?.status).toBe('discovered');
    const card = dom.body.findAll((el) => el.className.includes(LORE_CLUE_HOST_CLASS))[0];
    const nextLeadBtn = card?.findAll((el) => el.attrs['data-action'] === 'next-lead')[0];
    expect(nextLeadBtn).toBeDefined();

    // Clicking "Next lead" resolves Clue #2 excluding Clue #1's visited target.
    nextLeadBtn?.click();
    const clue2 = ctrl.getJourneyClue();
    expect(clue2?.status).toBe('active');
    expect(clue2?.targetSiteId).not.toBe(clue1.targetSiteId);
    if (!clue2) throw new Error('expected clue 2');

    // Arrive at Clue #2, then travel to & study a distinct unstudied ruin (> 45 m away) -> auto-chains Clue #3!
    setPos(clue2.targetPos);
    ctrl.refreshNow(false);
    expect(ctrl.getJourneyClue()?.status).toBe('discovered');

    const farAnchor = landmarks.find(
      (lm) =>
        journeyDistanceM(lm.pos, clue1.targetPos, spec.circumferenceM) > 120 &&
        journeyDistanceM(lm.pos, clue2.targetPos, spec.circumferenceM) > 120,
    );
    if (farAnchor) {
      setPos(farAnchor.pos);
      ctrl.refreshNow(true);
      const clue3 = ctrl.getJourneyClue();
      if (clue3 && clue3.status === 'active') {
        expect(clue3.targetSiteId).not.toBe(clue1.targetSiteId);
        expect(clue3.targetSiteId).not.toBe(clue2.targetSiteId);
      }
    }

    // Also verify graceful calm fallback when "Next lead" has no remaining unvisited sister site.
    const exhaustedStore = createMemoryLoreStore();
    const tinySpec: RingSpec = { ...spec, circumferenceM: 400 };
    const tinyKey = ringKey(tinySpec);
    exhaustedStore.save({
      version: 1,
      ringKey: tinyKey,
      sightings: {},
      decoded: [],
      studiedSites: [],
      visitedTargetIds: [clue1.targetSiteId],
      visitedTargets: [clue1.targetPos],
      journeyClue: { ...clue1, ringKey: tinyKey, status: 'discovered' },
    });
    const dom3 = makeJourneyDom();
    const app3 = makeTestApp(tinySpec, clue1.targetPos, ['first-light', 'lore-decoder']);
    const ctrl3 = attachLoreDecoder(app3.app, {
      doc: dom3.doc,
      win: dom3.win,
      store: exhaustedStore,
      intervalMs: 0,
      getRingContext: () => ({ ...ctx, spec: tinySpec }),
    });
    dom3.win.dispatchEvent(
      new CustomEvent(LORE_OPEN_CLUE_EVENT, { detail: { clueId: clue1.clueId } }),
    );
    const card3 = dom3.body.findAll((el) => el.className.includes(LORE_CLUE_HOST_CLASS))[0];
    const nextBtn3 = card3?.findAll((el) => el.attrs['data-action'] === 'next-lead')[0];
    expect(nextBtn3).toBeDefined();
    nextBtn3?.click();
    expect(ctrl3.getJourneyClue()).toBeNull();
    expect(card3?.hidden).toBe(true);

    ctrl.stop();
    ctrl3.stop();
  });
});
