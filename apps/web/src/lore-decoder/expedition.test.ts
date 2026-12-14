// Three-site Builder expedition (#5985) in the decoder: every visit order converges on one
// resolution and one reward; repeat visits, partial decoding, reloads after every site and ring
// switches change nothing; the prototype stays off (and plans nothing) without its flag.
import type { RingPos, RingSpec } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { FIELD_JOURNAL_ACTION_EVENT } from '@arcward/ui';
import {
  EXPEDITION_ROLES,
  type ExpeditionPlan,
  type ExpeditionRole,
  generateRingHistory,
  type LoreConceptId,
  planExpedition,
  type RingContext,
  readExpeditionSite,
  registerAllWorldGenerators,
  ringContext,
} from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { LORE_EXPEDITION_FLAG } from '../flags/lore-expedition.ts';
import { attachLoreDecoder } from './boot.ts';
import { createLoreExpeditionBridge } from './expedition-bridge.ts';
import {
  beginExpedition,
  type LoreExpeditionRecord,
  recordExpeditionFind,
  sanitizeExpeditionRecord,
} from './expedition-progress.ts';
import {
  createMemoryLoreStore,
  emptyLoreProgress,
  type LoreProgressRecord,
  sanitizeLoreProgress,
} from './store.ts';
import { LORE_CLUE_DISCOVERED_EVENT, LORE_EXPEDITION_EVENT } from './types.ts';

/** Same playable seed as the worldgen tests and the log. */
const RING = { name: 'umber-reach', preset: 'orbital' } as const;
const ORIGIN: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function setup(): { spec: RingSpec; ctx: RingContext; plan: ExpeditionPlan; key: string } {
  registerAllWorldGenerators();
  const spec = ringSpecFromName(RING.name, presets[RING.preset]).spec;
  const ctx = ringContext(spec);
  const r = planExpedition(ctx, generateRingHistory(spec), ORIGIN);
  if (r.skipped) throw new Error(`playable seed skipped: ${r.reason}`);
  return { spec, ctx, plan: r, key: ringKey(spec) };
}

function orders(): ExpeditionRole[][] {
  const [a, b, c] = EXPEDITION_ROLES;
  return [
    [a, b, c],
    [a, c, b],
    [b, a, c],
    [b, c, a],
    [c, a, b],
    [c, b, a],
  ];
}

/** Round-trips progress through JSON and the store sanitizer, as a page reload does. */
function reload(progress: LoreProgressRecord, key: string): LoreProgressRecord {
  return sanitizeLoreProgress(JSON.parse(JSON.stringify(progress)), key);
}

describe('lore-decoder three-site expedition (#5985)', () => {
  it('converges in all six visit orders, with reloads and repeat visits, to one resolution and one reward', () => {
    const { plan, key } = setup();
    for (const order of orders()) {
      let progress: LoreProgressRecord = {
        ...emptyLoreProgress(key),
        expedition: beginExpedition(null, plan, ORIGIN),
      };
      let rewards = 0;
      let lastReading = '';
      for (const role of order) {
        for (let visit = 0; visit < 2; visit++) {
          const rec = progress.expedition as LoreExpeditionRecord;
          const out = recordExpeditionFind(rec, role);
          expect(out.added).toBe(visit === 0); // a repeat visit adds nothing
          if (out.resolvedNow) rewards++;
          progress = reload({ ...progress, expedition: out.record }, key); // reload after each site
        }
        const rec = progress.expedition as LoreExpeditionRecord;
        // Partial decoding: no glyphs read, yet each clue still reads and leads somewhere.
        const reading = readExpeditionSite(plan, role, rec.found, new Set<LoreConceptId>());
        expect(reading.evidence.length).toBeGreaterThan(0);
        expect(reading.leadText).toMatch(/about \d/);
        lastReading = reading.resolution ?? '';
      }
      const final = progress.expedition as LoreExpeditionRecord;
      expect(new Set(final.found)).toEqual(new Set(EXPEDITION_ROLES));
      expect(final.resolved).toBe(true);
      expect(final.completed).toEqual([plan.incidentId]);
      expect(rewards, order.join('>')).toBe(1);
      expect(lastReading).toBe(plan.resolution);
    }
  });

  it('keeps each ring’s expedition across ring switches and never pays out twice', () => {
    const { plan, key } = setup();
    const store = createMemoryLoreStore();
    const otherKey = `${key}:other`;
    let rec = beginExpedition(null, plan, ORIGIN);
    rec = recordExpeditionFind(rec, 'consequence').record;
    store.save({ ...emptyLoreProgress(key), expedition: rec });
    // Switch away: the other ring starts clean and its saves do not touch this ring.
    expect(store.load(otherKey).expedition).toBeUndefined();
    store.save({ ...emptyLoreProgress(otherKey), studiedSites: ['x'] });
    // Switch back: progress is intact; finishing it rewards once.
    const back = store.load(key).expedition as LoreExpeditionRecord;
    expect(back.found).toEqual(['consequence']);
    let out = recordExpeditionFind(back, 'witness');
    out = recordExpeditionFind(out.record, 'explanation');
    expect(out.resolvedNow).toBe(true);
    // Starting the same incident again (or after another one) comes back already resolved.
    const again = beginExpedition(out.record, plan, ORIGIN);
    expect(again).toBe(out.record);
    const viaOther = beginExpedition(
      {
        ...out.record,
        incidentId: 'exp:9:9:quiet-keepers:ev-last-cycle',
        found: [],
        resolved: false,
      },
      plan,
      ORIGIN,
    );
    expect(viaOther.resolved).toBe(true);
    expect(recordExpeditionFind(viaOther, 'witness').resolvedNow).toBe(false);
    // Malformed stored records are dropped, not trusted.
    expect(sanitizeExpeditionRecord({ incidentId: 'bogus', anchor: ORIGIN })).toBeNull();
    expect(
      sanitizeExpeditionRecord({ incidentId: plan.incidentId, anchor: { ts0: 'x' } }),
    ).toBeNull();
    expect(
      sanitizeExpeditionRecord({
        incidentId: plan.incidentId,
        anchor: ORIGIN,
        found: ['witness', 'witness', 'nope'],
      })?.found,
    ).toEqual(['witness']);
  });

  it('plans nothing without the flag, and only on engagement with it', () => {
    const { spec, ctx, plan, key } = setup();
    const history = generateRingHistory(spec);
    for (const flags of [[], [LORE_EXPEDITION_FLAG]]) {
      let progress: LoreProgressRecord = emptyLoreProgress(key);
      const decoded = new Set<LoreConceptId>();
      const events: string[] = [];
      let learned = 0;
      const bridge = createLoreExpeditionBridge({
        app: { flags, address: { flags: [] } } as unknown as App,
        doc: undefined,
        win: undefined,
        getSpec: () => spec,
        getCtx: () => ctx,
        getHistory: () => history,
        getCurrentKey: () => key,
        getDecodedSet: () => decoded,
        getProgress: () => progress,
        setProgress: (next) => {
          progress = next;
        },
        persistProgress: () => {
          progress = reload(progress, key);
        },
        learnConcepts: (cs) => {
          learned++;
          for (const c of cs) decoded.add(c);
        },
        isCleanView: () => true,
        showWhisper: () => {},
        hideOtherCards: () => {},
        openDecoderDialog: () => {},
        dispatchDocEvent: (type) => events.push(type),
      });
      // Arriving somewhere before any engagement never plans (nothing stored, nothing scanned).
      bridge.checkArrival(plan.sites[0].pos);
      expect(progress.expedition).toBeUndefined();
      expect(bridge.getPlan()).toBeNull();
      bridge.onLoreEngaged(ORIGIN);
      if (flags.length === 0) {
        expect(progress.expedition).toBeUndefined();
        expect(events).toEqual([]);
        continue;
      }
      expect(progress.expedition?.incidentId).toBe(plan.incidentId);
      for (const site of [...plan.sites].reverse()) {
        bridge.checkArrival(site.pos);
        bridge.checkArrival(site.pos); // standing still does not re-trigger
      }
      expect(progress.expedition?.resolved).toBe(true);
      expect(learned).toBe(1);
      for (const c of plan.rewardConcepts) expect(decoded.has(c)).toBe(true);
      expect(events.filter((t) => t === LORE_CLUE_DISCOVERED_EVENT)).toHaveLength(1);
      expect(events.filter((t) => t === LORE_EXPEDITION_EVENT)).toHaveLength(4); // begin + 3 finds
      // A reload, then visiting again: no second reward.
      bridge.onHydrate();
      bridge.onLoreEngaged(plan.sites[1].pos);
      for (const site of plan.sites) bridge.checkArrival(site.pos);
      expect(learned).toBe(1);
      expect(events.filter((t) => t === LORE_CLUE_DISCOVERED_EVENT)).toHaveLength(1);
      bridge.stop();
    }
  });

  it('wires through the decoder boot: arrival, reward, journal entry and saved progress', () => {
    const { spec, ctx, plan, key } = setup();
    const store = createMemoryLoreStore();
    // A reloaded save with two of the three sites found.
    store.save({
      ...emptyLoreProgress(key),
      expedition: {
        ...beginExpedition(null, plan, ORIGIN),
        found: ['witness', 'explanation'],
      },
    });
    let pos = plan.sites[2].pos;
    const docEvents: Array<{ type: string; detail: unknown }> = [];
    const doc = Object.assign(new EventTarget(), {
      dispatchEvent(ev: Event) {
        docEvents.push({ type: ev.type, detail: (ev as CustomEvent).detail });
        return true;
      },
    }) as unknown as Document;
    const flags = ['lore-decoder', LORE_EXPEDITION_FLAG];
    const app = {
      spec,
      address: { ring: spec.name, sector: '0+0', x: 0, y: 0, overrides: {}, flags },
      flags,
      sim: { on: () => () => {} },
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'walk' as const }),
      onRingChange: () => () => {},
    } as unknown as App;
    const ctrl = attachLoreDecoder(app, {
      doc,
      win: undefined,
      store,
      intervalMs: 0,
      getRingContext: () => ctx,
    });
    ctrl.refreshNow(true);
    const saved = store.load(key);
    expect(saved.expedition?.resolved).toBe(true);
    for (const c of plan.rewardConcepts) expect(saved.decoded).toContain(c);
    expect(docEvents.filter((e) => e.type === FIELD_JOURNAL_ACTION_EVENT)).toHaveLength(1);
    expect(docEvents.filter((e) => e.type === LORE_CLUE_DISCOVERED_EVENT)).toHaveLength(1);
    // Walking the whole loop again pays nothing more.
    for (const site of plan.sites) {
      pos = site.pos;
      ctrl.refreshNow(true);
    }
    expect(docEvents.filter((e) => e.type === LORE_CLUE_DISCOVERED_EVENT)).toHaveLength(1);
    ctrl.stop();
  });
});
