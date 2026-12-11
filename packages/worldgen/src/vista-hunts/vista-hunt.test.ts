// Tests first for `worldgen-vista-hunt` (#4943, design 57): a hunt always exists, its own
// predicate holds at its place and window, and its clues never give coordinates.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { vistaFacts, vistaHolds, vistaHunt, vistaSightBlocked } from './index.ts';
import { VISTA_TEMPLATES } from './templates.ts';
import { flatLight, testLight } from './test-light.ts';
import type { VistaHunt, VistaPose } from './types.ts';

const ALL_PRESETS = { ...presets, ...cylinderPresets } as Record<string, object>;
const RING_NAMES = ['amber-hollow', 'tavu-mirel', 'ü-ring', 'saffron-deep', 'low-kettle'];
const DAY_MS = 86_400_000;
const START_MS = Date.UTC(2026, 11, 11);

const ctxCache = new Map<string, RingContext>();
function ctxFor(preset: string, name: string): RingContext {
  const key = `${preset}/${name}`;
  let ctx = ctxCache.get(key);
  if (!ctx) {
    const { spec } = ringSpecFromName(name, ALL_PRESETS[preset] as never) as { spec: RingSpec };
    ctx = ringContext(spec);
    ctxCache.set(key, ctx);
  }
  return ctx;
}

/** 200 ring and date pairs across every preset (9 presets x 5 names x 4 or 5 days). */
function* pairs(): Generator<{ preset: string; name: string; dateMs: number }> {
  let n = 0;
  const presetIds = Object.keys(ALL_PRESETS);
  for (let day = 0; n < 200; day++) {
    for (const preset of presetIds) {
      for (const name of RING_NAMES) {
        if (n++ >= 200) return;
        yield { preset, name, dateMs: START_MS + (day * 37 + n) * DAY_MS };
      }
    }
  }
}

function distanceM(spec: RingSpec, a: RingPos, b: RingPos): number {
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  return Math.sqrt(ds * ds + du * du);
}

function expectNoCoordinates(hunt: VistaHunt): void {
  expect(hunt.clue).not.toMatch(/\d/);
  expect(hunt.plainClue).not.toMatch(/-?\d+\s*[,/]\s*-?\d+/);
  expect(hunt.plainClue).not.toMatch(/\bts0\b|\bu\s*=|\bs\s*=/);
  const { pos } = hunt.place;
  if (pos.ts0 >= 1000) expect(hunt.plainClue).not.toContain(String(pos.ts0));
  expect(hunt.plainClue).not.toContain(pos.u.toFixed(1));
}

describe('vistaHunt', () => {
  it('has six templates, each with places to look for and a light to wait for', () => {
    expect(VISTA_TEMPLATES).toHaveLength(6);
    expect(new Set(VISTA_TEMPLATES.map((t) => t.id)).size).toBe(6);
    for (const t of VISTA_TEMPLATES) {
      expect(t.search.kinds.length).toBeGreaterThan(0);
      expect(['rising', 'falling', 'noon', 'dark']).toContain(t.phase);
      expect(['star', 'arch']).toContain(t.subject);
    }
  });

  it('always finds a hunt whose own predicate holds, for 200 ring and date pairs', () => {
    const templatesSeen = new Set<string>();
    const kindsSeen = new Set<string>();
    let count = 0;
    const blocked: string[] = [];
    for (const { preset, name, dateMs } of pairs()) {
      const ctx = ctxFor(preset, name);
      const hunt = vistaHunt(ctx, dateMs, testLight);
      count++;
      templatesSeen.add(hunt.template);
      kindsSeen.add(hunt.place.kind);
      const where = `${preset}/${name}/${hunt.date}/${hunt.template}`;

      // The generator's own solution satisfies every part of the predicate.
      const facts = vistaFacts(ctx.spec, hunt, hunt.solution.pose, hunt.solution.timeS, testLight);
      expect(facts, where).toMatchObject({ place: true, time: true, framed: true });
      expect(vistaHolds(ctx.spec, hunt, hunt.solution.pose, hunt.solution.timeS, testLight)).toBe(
        true,
      );

      // The land does not hide the subject from where the solution stands.
      const look = hunt.solution.pose.look;
      const lookDir = [
        Math.cos(look.pitch) * Math.cos(look.yaw),
        Math.cos(look.pitch) * Math.sin(look.yaw),
        Math.sin(look.pitch),
      ] as const;
      if (
        vistaSightBlocked(
          ctx.spec,
          (t, s, u) => heightAt(ctx, t, s, u),
          hunt.solution.pose.pos,
          lookDir,
        )
      ) {
        blocked.push(where);
      }

      // It holds across the whole window, a day later too, and not half a day away.
      const dayS = testLight.dayLengthS(ctx.spec);
      expect(hunt.window.dayLengthS).toBe(dayS);
      expect(hunt.window.endTimeS).toBeGreaterThan(hunt.window.startTimeS);
      const inside = [0.02, 0.5, 0.98].map(
        (k) => hunt.window.startTimeS + k * (hunt.window.endTimeS - hunt.window.startTimeS),
      );
      for (const t of [...inside, hunt.solution.timeS + dayS]) {
        expect(vistaFacts(ctx.spec, hunt, hunt.solution.pose, t, testLight).time, where).toBe(true);
      }
      expect(
        vistaFacts(ctx.spec, hunt, hunt.solution.pose, hunt.solution.timeS + dayS / 2, testLight)
          .time,
        where,
      ).toBe(false);

      // The light really does what the template says at that place.
      const absS = hunt.place.pos.ts0 * 64 + hunt.place.pos.s;
      const v = (t: number) => testLight.lightAt(ctx.spec, absS, hunt.place.pos.u, t).sunVisible;
      const template = VISTA_TEMPLATES.find((t) => t.id === hunt.template);
      expect(template, where).toBeDefined();
      expect(hunt.window.phase).toBe(template?.phase);
      if (hunt.window.phase === 'rising') {
        expect(v(hunt.window.endTimeS), where).toBeGreaterThan(v(hunt.window.startTimeS));
      } else if (hunt.window.phase === 'falling') {
        expect(v(hunt.window.endTimeS), where).toBeLessThan(v(hunt.window.startTimeS));
      } else if (hunt.window.phase === 'noon') {
        expect(v(hunt.solution.timeS), where).toBeGreaterThan(0.9);
      } else {
        expect(v(hunt.solution.timeS), where).toBeLessThan(0.1);
      }

      // The place is a real feature (or the landing ground), inside the ring, with its tolerance.
      expect(Math.abs(hunt.place.pos.u)).toBeLessThanOrEqual(ctx.halfWidthM);
      expect(hunt.tolerance.distanceM).toBeGreaterThanOrEqual(40);
      expect(hunt.tolerance.aimRad).toBeGreaterThan(0);
      if (hunt.place.kind !== 'landing') {
        expect(hunt.place.feature, where).toBeDefined();
        expect(Number.isInteger(hunt.place.nameSeed)).toBe(true);
      }
      expect(hunt.place.province.length).toBeGreaterThan(0);

      expect(hunt.clue).toContain(hunt.place.province);
      expect(hunt.clue).not.toBe(hunt.plainClue);
      expectNoCoordinates(hunt);
      // A hunt crosses to another thread as a message: plain data only.
      expect(structuredClone(hunt)).toEqual(hunt);
    }
    expect(count).toBe(200);
    expect(blocked).toEqual([]);
    expect(templatesSeen.size).toBe(6);
    expect(kindsSeen.size).toBeGreaterThanOrEqual(4);
  });

  it('is the same for everyone on a ring that day, and changes from day to day', () => {
    const ctx = ctxFor('small', 'tavu-mirel');
    const a = vistaHunt(ctx, '2026-12-11', testLight);
    const b = vistaHunt(ringContext(ctx.spec), Date.UTC(2026, 11, 11, 17, 30), testLight);
    const c = vistaHunt(ctx, { getTime: () => Date.UTC(2026, 11, 11, 23, 59, 59) }, testLight);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(a.date).toBe('2026-12-11');
    // Sixty days running: no two neighbours share a template, and all six turn up every week.
    let previous = '';
    const recent: string[] = [];
    for (let d = 0; d < 60; d++) {
      const h = vistaHunt(ctx, START_MS + d * DAY_MS, testLight);
      expect(h.template, h.date).not.toBe(previous);
      previous = h.template;
      recent.push(h.template);
      if (recent.length >= 11) expect(new Set(recent.slice(-11)).size).toBe(6);
    }
    expect(() => vistaHunt(ctx, 'tomorrow', testLight)).toThrow(RangeError);
    expect(() => vistaHunt(ctx, Number.NaN, testLight)).toThrow(RangeError);
  });

  it('still sets a hunt where the light never changes or the land has no features', () => {
    const ctx = ctxFor('small', 'tavu-mirel');
    for (let d = 0; d < 10; d++) {
      const hunt = vistaHunt(ctx, START_MS + d * DAY_MS, flatLight);
      expect(hunt.template).toBe('noon-summit');
      expect(vistaHolds(ctx.spec, hunt, hunt.solution.pose, hunt.solution.timeS, flatLight)).toBe(
        true,
      );
    }
    // `tuned/amber-hollow` is open water for sectors around its landing ground.
    const sea = vistaHunt(ctxFor('tuned', 'amber-hollow'), START_MS, testLight);
    expect(
      vistaHolds(
        ctxFor('tuned', 'amber-hollow').spec,
        sea,
        sea.solution.pose,
        sea.solution.timeS,
        testLight,
      ),
    ).toBe(true);
  });

  it('widens the near search in steps (3 km -> 10 km -> 30 km) so sparse-origin rings still get near hunts (#5018)', () => {
    // Reproduces #5018: `/r/tavu-mirel?class=small` has open sea within 3 km of (0, 0).
    // Before #5018 all seven days of 2026-12-05..2026-12-11 fell back to 269..465 km landmarks.
    const { spec: tavuUrlSpec } = ringSpecFromName('tavu-mirel', { ringClass: 'small' });
    const tavu = ringContext(tavuUrlSpec);
    const tavuWeek: VistaHunt[] = [];
    for (let day = 5; day <= 11; day++) {
      const date = `2026-12-${String(day).padStart(2, '0')}`;
      const hunt = vistaHunt(tavu, date, testLight);
      expect(vistaHolds(tavu.spec, hunt, hunt.solution.pose, hunt.solution.timeS, testLight)).toBe(
        true,
      );
      tavuWeek.push(hunt);
    }
    const tavuNear = tavuWeek.filter((h) => h.place.distanceFromStartM <= 30_000);
    const tavuFar = tavuWeek.filter((h) => h.place.distanceFromStartM > 30_000);
    expect(tavuNear.length).toBeGreaterThanOrEqual(3);
    expect(tavuFar.length).toBeGreaterThanOrEqual(1);
    // VH1 determinism: fresh RingContext reproduces the exact widened hunt.
    expect(vistaHunt(ringContext(tavuUrlSpec), '2026-12-05', testLight)).toEqual(tavuWeek[0]);

    // Step-order check: moving the origin ~6 km off the 29 km ridge lands inside the 10 km step.
    const nearPlace = tavuNear[0]?.place.pos as RingPos;
    const shiftedStart: RingPos = {
      ...nearPlace,
      u: nearPlace.u - 6_000,
    };
    const within10km = vistaHunt(tavu, '2026-12-05', testLight, { start: shiftedStart });
    expect(within10km.place.distanceFromStartM).toBeLessThanOrEqual(10_000);
    expect(
      vistaHolds(
        tavu.spec,
        within10km,
        within10km.solution.pose,
        within10km.solution.timeS,
        testLight,
      ),
    ).toBe(true);

    // Parity check: rings that already have walking features within 3 km stay within 3 km for
    // every `first: 'walk'` template without widening past 3 km.
    const amber = ctxFor('great', 'amber-hollow');
    const walkTemplateIds = new Set(
      VISTA_TEMPLATES.filter((t) => t.search.first === 'walk').map((t) => t.id),
    );
    let amberWalkDays = 0;
    for (let day = 5; day <= 11; day++) {
      const date = `2026-12-${String(day).padStart(2, '0')}`;
      const hunt = vistaHunt(amber, date, testLight);
      if (walkTemplateIds.has(hunt.template)) {
        amberWalkDays++;
        expect(hunt.place.distanceFromStartM, date).toBeLessThanOrEqual(3_000);
      }
    }
    expect(amberWalkDays).toBeGreaterThanOrEqual(3);
  });

  it('says which part of a photo is wrong', () => {
    const ctx = ctxFor('bishop', 'tavu-mirel');
    const hunt = vistaHunt(ctx, START_MS, testLight);
    const { pose, timeS } = hunt.solution;
    const away: VistaPose = {
      pos: { ...pose.pos, u: hunt.place.pos.u + hunt.tolerance.distanceM * 1.5 },
      look: pose.look,
    };
    expect(vistaFacts(ctx.spec, hunt, away, timeS, testLight)).toMatchObject({
      place: false,
      time: true,
    });
    expect(distanceM(ctx.spec, hunt.place.pos, away.pos)).toBeGreaterThan(hunt.tolerance.distanceM);
    const down: VistaPose = { pos: pose.pos, look: { yaw: pose.look.yaw, pitch: -1.4 } };
    const facts = vistaFacts(ctx.spec, hunt, down, timeS, testLight);
    expect(facts).toMatchObject({ place: true, time: true, framed: false });
    expect(facts.aimErrorRad).toBeGreaterThan(hunt.tolerance.aimRad);
    expect(vistaHolds(ctx.spec, hunt, down, timeS, testLight)).toBe(false);
    const bad: VistaPose = { pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 }, look: pose.look };
    expect(vistaHolds(ctx.spec, hunt, bad, timeS, testLight)).toBe(false);
    expect(vistaHolds(ctx.spec, hunt, pose, Number.NaN, testLight)).toBe(false);
  });

  it('takes under 200 ms once a day', async () => {
    // Budget: 200 ms on the worldgen worker (task file). Fails only at ten times that (AGENTS.md
    // rule 9); the measured number is printed and recorded in the log.
    const BUDGET_MS = 200;
    const ctx = ctxFor('great', 'amber-hollow');
    let day = 0;
    const m = await measureBudget(
      () => {
        // A fresh ring context each time: nothing cached from the day before.
        vistaHunt(ringContext(ctx.spec), START_MS + day++ * DAY_MS, testLight);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    console.log(
      `vistaHunt: ${m.normalisedMs.toFixed(1)} ms (raw ${m.ms.toFixed(1)} ms; budget ${BUDGET_MS} ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(BUDGET_MS * 10);
  });
});
