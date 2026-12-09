// Deterministic unit, coherence, decoding, and measureBudget tests for `worldgen-lore`
// (docs/tasks/worldgen-lore.md, #1266).
import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import {
  decodeInscription,
  generateCultureGlyphs,
  generateRingHistory,
  generateSiteInscription,
  LORE_CONCEPT_IDS,
  type LoreConceptId,
  RING_LORE_FLAG,
} from './index.ts';

function cloneSpec(spec: RingSpec): RingSpec {
  return structuredClone(spec);
}

describe('worldgen-lore — deterministic history & calligraphic glyphs (#1266)', () => {
  it('generates distinct normalized [0, 1]^2 non-degenerate glyphs for all 24 concepts across all 5 presets and custom classes', () => {
    expect(RING_LORE_FLAG).toBe('ring-lore');
    expect(LORE_CONCEPT_IDS).toHaveLength(24);
    expect(new Set(LORE_CONCEPT_IDS).size).toBe(24);

    for (const presetName of Object.keys(presets).sort()) {
      const spec = ringSpecFromName(`lore-${presetName}`, presets[presetName]).spec;
      const history = generateRingHistory(spec);
      expect(history).toEqual(generateRingHistory(spec));

      expect(['monolith', 'lattice', 'terraced', 'radial']).toContain(history.styleFamily);
      expect(Number.isFinite(history.ageBillionsY)).toBe(true);
      expect(history.ageBillionsY).toBeGreaterThan(0);
      expect(history.events.length).toBeGreaterThanOrEqual(3);
      expect(history.events.length).toBeLessThanOrEqual(6);

      // Events are ordered monotonically from oldest to most recent.
      for (let i = 1; i < history.events.length; i++) {
        expect(history.events[i]?.yearsAgoB ?? 0).toBeLessThanOrEqual(
          history.events[i - 1]?.yearsAgoB ?? 0,
        );
      }

      const signatures = new Set<string>();
      for (const concept of LORE_CONCEPT_IDS) {
        const glyph = history.glyphs[concept];
        expect(glyph.concept).toBe(concept);
        expect(glyph.strokes.length).toBeGreaterThanOrEqual(2);
        expect(glyph.strokes.length).toBeLessThanOrEqual(5);
        expect(signatures.has(glyph.signature)).toBe(false);
        signatures.add(glyph.signature);

        for (const stroke of glyph.strokes) {
          if (stroke.kind === 'line') {
            expect(Number.isFinite(stroke.x1)).toBe(true);
            expect(Number.isFinite(stroke.y1)).toBe(true);
            expect(Number.isFinite(stroke.x2)).toBe(true);
            expect(Number.isFinite(stroke.y2)).toBe(true);
            expect(stroke.x1).toBeGreaterThanOrEqual(0);
            expect(stroke.x1).toBeLessThanOrEqual(1);
            expect(stroke.y1).toBeGreaterThanOrEqual(0);
            expect(stroke.y1).toBeLessThanOrEqual(1);
            expect(stroke.x2).toBeGreaterThanOrEqual(0);
            expect(stroke.x2).toBeLessThanOrEqual(1);
            expect(stroke.y2).toBeGreaterThanOrEqual(0);
            expect(stroke.y2).toBeLessThanOrEqual(1);
            const len = Math.hypot(stroke.x2 - stroke.x1, stroke.y2 - stroke.y1);
            expect(len).toBeGreaterThanOrEqual(0.08);
          } else if (stroke.kind === 'arc') {
            expect(Number.isFinite(stroke.cx)).toBe(true);
            expect(Number.isFinite(stroke.cy)).toBe(true);
            expect(Number.isFinite(stroke.r)).toBe(true);
            expect(stroke.r).toBeGreaterThanOrEqual(0.05);
            expect(stroke.cx - stroke.r).toBeGreaterThanOrEqual(0);
            expect(stroke.cx + stroke.r).toBeLessThanOrEqual(1);
            expect(stroke.cy - stroke.r).toBeGreaterThanOrEqual(0);
            expect(stroke.cy + stroke.r).toBeLessThanOrEqual(1);
            expect(Math.abs(stroke.endRad - stroke.startRad)).toBeGreaterThanOrEqual(0.35);
          } else {
            expect(Number.isFinite(stroke.cx)).toBe(true);
            expect(Number.isFinite(stroke.cy)).toBe(true);
            expect(Number.isFinite(stroke.r)).toBe(true);
            expect(stroke.r).toBeGreaterThanOrEqual(0.02);
            expect(stroke.cx - stroke.r).toBeGreaterThanOrEqual(0);
            expect(stroke.cx + stroke.r).toBeLessThanOrEqual(1);
            expect(stroke.cy - stroke.r).toBeGreaterThanOrEqual(0);
            expect(stroke.cy + stroke.r).toBeLessThanOrEqual(1);
          }
        }
      }
      expect(signatures.size).toBe(24);
    }

    // Custom non-preset geometry works without `ringClass` branching.
    const customSpec = cloneSpec(ringSpecFromName('amber-reach', { ringClass: 'small' }).spec);
    customSpec.radiusM = 4_200_000;
    customSpec.circumferenceM = 2 * Math.PI * customSpec.radiusM;
    const customHist = generateRingHistory(customSpec);
    expect(customHist.events.length).toBeGreaterThanOrEqual(3);
  });

  it('enforces condition and light-scheme coherence and forbids borrowed Niven terms', () => {
    const base = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;

    // 1. Pristine rings never suffer catastrophic breach/collapse events.
    for (const lightKind of ['squares', 'orbital', 'artificial'] as const) {
      const pristine = cloneSpec(base);
      pristine.condition = 'pristine';
      if (lightKind === 'orbital') {
        pristine.light = {
          kind: 'orbital',
          orbit: { dayLengthS: 3600, tiltRad: 0.25, phase: 0 },
        };
      } else if (lightKind === 'artificial') {
        pristine.light = {
          kind: 'artificial',
          artificial: { kind: 'track-sun', dayLengthS: 3600, phase: 0, condition: 1 },
        };
      }
      const h = generateRingHistory(pristine);
      expect(
        h.events.some(
          (e) =>
            e.kind === 'breach' ||
            e.kind === 'plate-stall' ||
            e.kind === 'pump-failure' ||
            e.kind === 'sea-drainage',
        ),
      ).toBe(false);
    }

    // 2. Failing/wrecked squares ring has shadow-plate stall; orbital/artificial rings never emit `plate-stall`.
    const wreckedSquares = cloneSpec(
      ringSpecFromName('amber-reach', { ringClass: 'great', light: 'squares' }).spec,
    );
    wreckedSquares.condition = 'wrecked';
    const wsHist = generateRingHistory(wreckedSquares);
    expect(wsHist.events.some((e) => e.kind === 'plate-stall')).toBe(true);
    expect(wsHist.events.some((e) => e.kind === 'breach')).toBe(true);

    const failingOrbital = cloneSpec(base);
    failingOrbital.condition = 'failing';
    failingOrbital.light = {
      kind: 'orbital',
      orbit: { dayLengthS: 7200, tiltRad: 0.3, phase: 0 },
    };
    const foHist = generateRingHistory(failingOrbital);
    expect(foHist.events.some((e) => e.kind === 'plate-stall')).toBe(false);
    expect(
      foHist.events.some(
        (e) =>
          e.kind === 'orbital-precession' ||
          e.kind === 'pump-failure' ||
          e.kind === 'sea-drainage' ||
          e.kind === 'breach',
      ),
    ).toBe(true);

    const failingArt = cloneSpec(base);
    failingArt.condition = 'failing';
    failingArt.light = {
      kind: 'artificial',
      artificial: { kind: 'axis-line', dayLengthS: 3600, phase: 0, condition: 0.35 },
    };
    const faHist = generateRingHistory(failingArt);
    expect(faHist.events.some((e) => e.kind === 'plate-stall')).toBe(false);
    expect(faHist.events.some((e) => e.kind === 'rail-quench')).toBe(true);

    // Zero borrowed names across generated histories.
    const serialized = JSON.stringify([wsHist, foHist, faHist]).toLowerCase();
    for (const forbidden of ['niven', 'pak', 'kzin', 'pierson', 'puppeteer', 'wu', 'teela']) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});

describe('worldgen-lore — site inscriptions, progressive decoding & measureBudget (#1266)', () => {
  it('produces deterministic seam-safe inscriptions, decodes monotonically, and meets CPU budgets', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const ctx = ringContext(spec);
    const history = generateRingHistory(spec);

    const pos: RingPos = { ts0: 2, s: 15, u: 120, h: 10 };
    const ins = generateSiteInscription(ctx, history, 'vault-alpha-1', pos);
    expect(ins).toEqual(generateSiteInscription(ctx, history, 'vault-alpha-1', pos));
    expect(ins.concepts.length).toBeGreaterThanOrEqual(2);
    expect(ins.concepts.length).toBeLessThanOrEqual(5);
    expect(ins.glyphs.length).toBe(ins.concepts.length);
    for (let i = 0; i < ins.concepts.length; i++) {
      const c = ins.concepts[i];
      if (c) expect(ins.glyphs[i]).toEqual(history.glyphs[c]);
    }
    expect(Number.isFinite(ins.distanceKm)).toBe(true);
    expect(ins.distanceKm).toBeGreaterThanOrEqual(0);

    // Progressive decoding reveals tokens monotonically as decodedSet expands.
    const emptyDecoded = decodeInscription(ins, new Set<LoreConceptId>());
    expect(emptyDecoded.decodedCount).toBe(0);
    expect(emptyDecoded.totalCount).toBe(ins.concepts.length);
    expect(emptyDecoded.ratio).toBe(0);
    for (const tok of emptyDecoded.tokens) {
      expect(tok.decoded).toBe(false);
      expect(tok.label).toBe('?');
    }
    expect(emptyDecoded.text).toContain('?');

    const firstConcept = ins.concepts[0] ?? 'vault';
    const partialSet = new Set<LoreConceptId>([firstConcept]);
    const partialDecoded = decodeInscription(ins, partialSet);
    expect(partialDecoded.decodedCount).toBe(1);
    expect(partialDecoded.tokens[0]?.decoded).toBe(true);
    expect(partialDecoded.tokens[0]?.label).not.toBe('?');
    expect(partialDecoded.ratio).toBeGreaterThan(0);

    const fullSet = new Set<LoreConceptId>(ins.concepts);
    const fullDecoded = decodeInscription(ins, fullSet);
    expect(fullDecoded.decodedCount).toBe(ins.concepts.length);
    expect(fullDecoded.ratio).toBe(1);
    expect(fullDecoded.text).not.toContain('?');

    // CPU budgets via `@arcward/perfkit` `measureBudget` (`10x` Rule 9 CI cap).
    const histBudget = await measureBudget(
      () => {
        for (let i = 0; i < 20; i++) {
          generateRingHistory(spec);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const histMs = histBudget.normalisedMs / 20;
    console.log(
      `[worldgen-lore] generateRingHistory: ${(histMs * 1000).toFixed(2)} us/call (factor ${histBudget.runnerFactor.toFixed(2)}, budget 250 us)`,
    );
    expect(histMs).toBeLessThan(2.5); // real budget 0.25 ms (10x Rule 9 CI cap)

    const siteBudget = await measureBudget(
      () => {
        for (let i = 0; i < 200; i++) {
          generateSiteInscription(ctx, history, 'site-bench', {
            ts0: i & 15,
            s: 12,
            u: (i % 5) * 100,
            h: 10,
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const siteMs = siteBudget.normalisedMs / 200;
    console.log(
      `[worldgen-lore] generateSiteInscription: ${(siteMs * 1000).toFixed(2)} us/call (factor ${siteBudget.runnerFactor.toFixed(2)}, budget 50 us)`,
    );
    expect(siteMs).toBeLessThan(0.5); // real budget 0.05 ms (10x Rule 9 CI cap)
  });

  it('guards extreme ts0 overflow, invalid landmarks, unknown concept/light/style inputs (#1836)', () => {
    const spec = ringSpecFromName('lore-guard-1836', presets.small).spec;
    const ctx = ringContext(spec);
    const history = generateRingHistory(spec);

    // 1. Extreme ts0 (1e308) stays finite and generates valid glyphs without NaN absS.
    const ext = generateSiteInscription(ctx, history, 'site-extreme', {
      ts0: 1e308,
      s: 1e308,
      u: 1e308,
      h: 10,
    });
    expect(ext.concepts.length).toBeGreaterThanOrEqual(2);
    expect(ext.glyphs.every((g) => g !== undefined)).toBe(true);
    expect(Number.isFinite(ext.distanceKm)).toBe(true);

    // 2. Malformed/non-finite landmarks list falls back cleanly instead of returning NaN or bogus bearing.
    const badLandmarks = [
      null as unknown as Feature,
      {
        id: 'bad-1',
        kind: 'unknown-kind' as unknown as Feature['kind'],
        pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      } as unknown as Feature,
    ];
    const fallbackIns = generateSiteInscription(
      ctx,
      history,
      null as unknown as string,
      { ts0: 1, s: 10, u: 0, h: 5 },
      { landmarks: badLandmarks },
    );
    expect(fallbackIns.siteId).toBe('');
    expect(fallbackIns.glyphs.every((g) => g !== undefined)).toBe(true);
    expect(Number.isFinite(fallbackIns.distanceKm)).toBe(true);

    // 3. Unknown feature kind in valid landmark maps safely to fallback concept without undefined glyph.
    const unknownKindRes = generateSiteInscription(
      ctx,
      history,
      'site-unknown-kind',
      { ts0: 1, s: 10, u: 0, h: 5 },
      {
        landmarks: [
          {
            id: 'lm-unknown',
            kind: 'mystery' as unknown as Feature['kind'],
            pos: { ts0: 1, s: 20, u: 1000, h: 5 },
          } as unknown as Feature,
        ],
      },
    );
    expect(unknownKindRes.glyphs.every((g) => g !== undefined)).toBe(true);

    // 4. decodeInscription guards against prototype/unknown concept keys.
    const decoded = decodeInscription(
      { ...unknownKindRes, concepts: ['toString' as unknown as LoreConceptId, 'vault'] },
      new Set(['toString' as unknown as LoreConceptId, 'vault']),
    );
    expect(decoded.tokens[0]?.decoded).toBe(false);
    expect(decoded.tokens[0]?.label).toBe('?');
    expect(decoded.tokens[1]?.decoded).toBe(true);
    expect(decoded.tokens[1]?.label).toBe('Vault');

    // 5. generateRingHistory handles missing/unknown spec.light.kind on failing rings, and generateCultureGlyphs handles unknown styleFamily.
    const weirdSpec = {
      ...spec,
      condition: 'failing' as const,
      light: { kind: 'unknown' } as unknown as typeof spec.light,
    };
    const weirdHistory = generateRingHistory(weirdSpec);
    expect(weirdHistory.events.every((e) => e !== undefined && typeof e.kind === 'string')).toBe(
      true,
    );
    const weirdGlyphs = generateCultureGlyphs(
      weirdHistory.cultureSeed,
      'unknown-family' as unknown as typeof weirdHistory.styleFamily,
    );
    expect(weirdGlyphs.vault.strokes.length).toBeGreaterThanOrEqual(2);
  });

  it('guards nullish spec/ctx/history/inscription/decodedSet and non-bigint seed cleanly', () => {
    const fallbackHistory = generateRingHistory(
      null as unknown as Parameters<typeof generateRingHistory>[0],
    );
    expect(fallbackHistory.events.length).toBeGreaterThanOrEqual(3);
    expect(fallbackHistory.glyphs.vault.strokes.length).toBeGreaterThanOrEqual(2);

    const spec = ringSpecFromName('lore-nullish-guards', presets.small).spec;
    const ctx = ringContext(spec);
    const history = generateRingHistory(spec);

    expect(() =>
      generateSiteInscription(null as unknown as typeof ctx, history, 'site', {
        ts0: 0,
        s: 0,
        u: 0,
        h: 0,
      }),
    ).toThrow(RangeError);
    expect(() =>
      generateSiteInscription(ctx, null as unknown as typeof history, 'site', {
        ts0: 0,
        s: 0,
        u: 0,
        h: 0,
      }),
    ).toThrow(RangeError);

    // Non-bigint spec.seed and missing history.events/glyphs degrade cleanly without crashing.
    const degradedCtx = { ...ctx, spec: { ...ctx.spec, seed: 42 as unknown as bigint } };
    const degradedHistory = {
      ...history,
      events: null as unknown as typeof history.events,
      glyphs: {} as unknown as typeof history.glyphs,
    };
    const degradedIns = generateSiteInscription(degradedCtx, degradedHistory, 'site-deg', {
      ts0: 0,
      s: 0,
      u: 0,
      h: 0,
    });
    expect(degradedIns.concepts.length).toBeGreaterThanOrEqual(2);
    expect(degradedIns.glyphs).toEqual([]);

    // decodeInscription guards nullish inscription, nullish decodedSet, non-array concepts, and NaN distanceKm.
    expect(() => decodeInscription(null as unknown as typeof degradedIns, new Set())).toThrow(
      RangeError,
    );
    const decodedNullSet = decodeInscription(
      {
        ...degradedIns,
        distanceKm: Number.NaN,
        concepts: null as unknown as typeof degradedIns.concepts,
      },
      null as unknown as ReadonlySet<LoreConceptId>,
    );
    expect(decodedNullSet.totalCount).toBe(0);
    expect(decodedNullSet.ratio).toBe(1);
    expect(decodedNullSet.text).toBe('');
  });
});
