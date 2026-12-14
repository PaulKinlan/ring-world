// Tests for the three-site archaeological expedition (#5985): real, reachable, distinct sites;
// true to the ring's history; the same plan from anywhere in a region; clean skips; clues that
// make sense alone and deepen together; and a bounded generation cost.
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { createWater } from '../../water/water-at.ts';
import { generateRingHistory } from '../history.ts';
import { isLoreRingPosInOneillOptionBWindow } from '../option-b.ts';
import type { LoreConceptId } from '../types.ts';
import { groundDistM, wrapAbsS } from './candidates.ts';
import { planExpedition, readExpeditionSite } from './plan.ts';
import {
  EXPEDITION_REGION_M,
  EXPEDITION_ROLES,
  type ExpeditionPlan,
  type ExpeditionResult,
} from './types.ts';

/** The playable seed in the log: a wrecked ring whose shelf seas drained. */
const PLAYABLE = { name: 'umber-reach', preset: 'orbital' } as const;
/** The sparse seed in the log: the region at the arrival point is open sea. */
const SPARSE = { name: 'amber-hollow', preset: 'bishop' } as const;
const ORIGIN = { ts0: 0, s: 0, u: 0, h: 0 };

function spec(name: string, preset: string): RingSpec {
  return ringSpecFromName(name, presets[preset]).spec;
}

function plan(name: string, preset: string, pos = ORIGIN): ExpeditionResult {
  const s = spec(name, preset);
  return planExpedition(ringContext(s), generateRingHistory(s), pos);
}

function playable(): ExpeditionPlan {
  const r = plan(PLAYABLE.name, PLAYABLE.preset);
  if (r.skipped) throw new Error(`playable seed skipped: ${r.reason}`);
  return r;
}

const FAMILY_EVENTS: Readonly<Record<string, readonly string[]>> = {
  'water-loss': ['sea-drainage', 'pump-failure'],
  'hull-breach': ['breach'],
  'light-fault': ['plate-stall', 'orbital-precession', 'rail-quench'],
  'quiet-keepers': ['last-maintenance'],
};

describe('worldgen lore expedition', () => {
  it('picks three distinct, dry, reachable real sites on the playable seed', () => {
    const s = spec(PLAYABLE.name, PLAYABLE.preset);
    const ctx = ringContext(s);
    const p = playable();
    expect(p.family).toBe('water-loss');
    expect(p.sites.map((x) => x.role)).toEqual([...EXPEDITION_ROLES]);
    expect(new Set(p.sites.map((x) => x.siteId)).size).toBe(3);
    const water = createWater(ctx);
    const C = s.circumferenceM;
    for (const site of p.sites) {
      expect(site.siteId).toMatch(/^(hero|model|feature):/);
      expect(['none', 'groundwater']).toContain(
        water.waterAt(site.pos.ts0, site.pos.s, site.pos.u).kind,
      );
      expect(isLoreRingPosInOneillOptionBWindow(s, site.pos)).toBe(false);
      expect(Math.abs(site.pos.u)).toBeLessThanOrEqual(ctx.halfWidthM * 0.92);
    }
    for (let i = 0; i < 3; i++) {
      const a = p.sites[i];
      const b = p.sites[(i + 1) % 3];
      if (!a || !b) throw new Error('missing site');
      expect(a.leadTo).toBe(b.role); // the leads form one loop
      const d = groundDistM(wrapAbsS(a.pos, C), a.pos.u, wrapAbsS(b.pos, C), b.pos.u, C);
      expect(d).toBeGreaterThanOrEqual(250);
      expect(d).toBeLessThanOrEqual(4_500);
    }
    // The water drained downhill: the Witness's waterline stands above the Consequence.
    const [w, , c] = p.sites;
    expect((w?.pos.h ?? 0) - (c?.pos.h ?? 0)).toBeGreaterThanOrEqual(8);
    expect(p.record.concepts).toContain(
      generateRingHistory(s).events.find((e) => e.id === p.eventId)?.concept,
    );
  });

  it('gives the same plan from anywhere in the region and from a rebuilt ring', () => {
    const a = playable();
    const s = spec(PLAYABLE.name, PLAYABLE.preset);
    // Another point of the same level-6 region, and a fresh spec, context and history.
    const inside = { ts0: 40, s: 12.5, u: 3_000, h: 0 };
    const b = planExpedition(ringContext(s), generateRingHistory(s), inside);
    expect(b).toEqual(a);
    const c = plan(PLAYABLE.name, PLAYABLE.preset, { ts0: 63, s: 63, u: 4_000, h: 0 });
    expect(c).toEqual(a);
    // A neighbouring region is a different incident (or a skip), never the same id.
    const next = plan(PLAYABLE.name, PLAYABLE.preset, {
      ts0: EXPEDITION_REGION_M / 64,
      s: 0,
      u: 0,
      h: 0,
    });
    if (!next.skipped) expect(next.incidentId).not.toBe(a.incidentId);
  });

  it('skips cleanly on the sparse seed', () => {
    const r = plan(SPARSE.name, SPARSE.preset);
    expect(r.skipped).toBe(true);
    if (r.skipped) {
      expect(r.reason).toBe('no-trio');
      expect(r.tried.length).toBeGreaterThan(0);
    }
    const bad = planExpedition(
      ringContext(spec(SPARSE.name, SPARSE.preset)),
      generateRingHistory(spec(SPARSE.name, SPARSE.preset)),
      {
        ts0: Number.NaN,
        s: 0,
        u: 0,
        h: 0,
      },
    );
    expect(bad).toMatchObject({ skipped: true, reason: 'invalid-input' });
  });

  it('only tells stories the ring actually has', () => {
    let plans = 0;
    for (const preset of ['great', 'orbital', 'tuned']) {
      for (const name of ['glass-veil', 'cold-meridian', 'ninefold', 'umber-reach']) {
        const s = spec(name, preset);
        const history = generateRingHistory(s);
        for (const pos of [ORIGIN, { ts0: 200, s: 0, u: -3_000, h: 0 }]) {
          const r = planExpedition(ringContext(s), history, pos);
          if (r.skipped) continue;
          plans++;
          const ev = history.events.find((e) => e.id === r.eventId);
          expect(ev, `${name}/${preset} event`).toBeDefined();
          expect(FAMILY_EVENTS[r.family]).toContain(ev?.kind);
          if (s.condition === 'pristine' || s.condition === 'weathered') {
            expect(r.family).toBe('quiet-keepers');
          }
        }
      }
    }
    expect(plans).toBeGreaterThan(4);
  });

  it('reads each clue alone, deepens it with each other site, and resolves in any order', () => {
    const p = playable();
    const all = new Set<LoreConceptId>(p.record.concepts);
    for (const role of EXPEDITION_ROLES) {
      const alone = readExpeditionSite(p, role, []);
      expect(alone.evidence.length).toBeGreaterThan(20);
      expect(alone.leadText).toMatch(/(spinward|antispinward|portward|starboard)/);
      expect(alone.leadText).toMatch(/about \d/);
      expect(alone.connections).toEqual([]);
      expect(alone.resolution).toBeNull();
      const others = EXPEDITION_ROLES.filter((r) => r !== role);
      expect(readExpeditionSite(p, role, [others[0] ?? role]).connections).toHaveLength(1);
      const full = readExpeditionSite(p, role, others, all);
      expect(full.connections).toHaveLength(2);
      expect(full.resolution).toBe(p.resolution);
    }
    // Partial decoding: the record is readable as far as the glyphs go, and the lead still works.
    const none = readExpeditionSite(p, 'explanation', []);
    expect(none.recordText).toContain('?');
    expect(readExpeditionSite(p, 'explanation', [], all).recordText).not.toContain('?');
    const some = readExpeditionSite(p, 'explanation', [], new Set(p.record.concepts.slice(0, 1)));
    expect(some.recordText).toContain('?');
    expect(some.recordText).not.toBe(none.recordText);
    // The Witness's glyph is named only once it can be read.
    const glyph = p.sites[0].leadGlyph;
    expect(glyph).not.toBeNull();
    const unread = readExpeditionSite(p, 'witness', []).leadText;
    const read = readExpeditionSite(p, 'witness', [], new Set(glyph ? [glyph] : [])).leadText;
    expect(read.length).toBeGreaterThan(unread.length);
    expect(unread).toMatch(/^A carved glyph beside it repeats/);
  });

  it('never asks for sound, colour alone, debug coordinates or swimming', () => {
    const p = playable();
    const texts = [
      p.title,
      p.resolution,
      ...p.sites.flatMap((s) => [s.evidence, s.leadText, ...Object.values(s.connections)]),
    ];
    for (const t of texts) {
      expect(t).not.toMatch(
        /\b(hear|sound|listen|noise|colou?r|red|blue|green|yellow|swim|dive|underwater)\b/i,
      );
      expect(t).not.toMatch(/\bts0\b|\(\s*-?\d+(\.\d+)?\s*,\s*-?\d+/);
    }
  });

  it('chooses a plan within budget (warm, distinct regions each call)', async () => {
    // Real budget: 25 ms per region, one-off and lazy (never on default boot). Rule 9: under 10x.
    const BUDGET_MS = 25;
    const s = spec(PLAYABLE.name, PLAYABLE.preset);
    const ctx = ringContext(s);
    const history = generateRingHistory(s);
    planExpedition(ctx, history, ORIGIN); // warm the ring's terrain caches
    let k = 1;
    const m = await measureBudget(
      () => {
        planExpedition(ctx, history, { ts0: (k++ * EXPEDITION_REGION_M) / 64, s: 0, u: 0, h: 0 });
      },
      { rounds: 6, warmups: 1, pauseMs: 2 },
    );
    console.log(
      `planExpedition (fresh region): ${m.normalisedMs.toFixed(2)} ms (budget ${BUDGET_MS} ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(BUDGET_MS * 10);
  });
});
