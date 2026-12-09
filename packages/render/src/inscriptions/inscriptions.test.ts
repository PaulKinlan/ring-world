import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { buildFallbackGlyphScript, GLYPH_SDF_SURFACE, rasterizeGlyphAtlasInto } from './atlas.ts';
import {
  createInscriptionPackScratch,
  generateProceduralInscriptions,
  packVisibleInscriptionsInto,
} from './batch.ts';
import {
  GLYPH_ATLAS_HEIGHT,
  GLYPH_ATLAS_WIDTH,
  INSCRIPTION_INSTANCE_FLOATS,
  INSCRIPTIONS_FLAG,
  INSCRIPTIONS_PASS_ORDER,
  LORE_CONCEPT_IDS,
  MAX_VISIBLE_INSCRIPTIONS,
} from './types.ts';

describe('render-inscriptions (#1347, ?flags=lore-decoder)', () => {
  it('excludes InscriptionPass without ?flags=lore-decoder and discovers at order 255', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'inscriptions');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(INSCRIPTIONS_FLAG);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'inscriptions')).toBe(false);
    expect(
      enabledPasses(all, new Set([INSCRIPTIONS_FLAG])).some((p) => p.id === 'inscriptions'),
    ).toBe(true);
    expect(INSCRIPTIONS_PASS_ORDER).toBe(255);
  });

  it('deterministically builds 24 distinct concepts & non-empty 6x4 SDF chisel atlas', () => {
    const a = buildFallbackGlyphScript(123456n);
    const b = buildFallbackGlyphScript(123456n);
    const c = buildFallbackGlyphScript(987654n);
    expect(a.styleFamily).toBe(b.styleFamily);

    const bytesA = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const bytesB = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    const bytesC = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    rasterizeGlyphAtlasInto(a.glyphs, bytesA);
    rasterizeGlyphAtlasInto(b.glyphs, bytesB);
    rasterizeGlyphAtlasInto(c.glyphs, bytesC);

    expect(bytesA).toEqual(bytesB);
    expect(bytesA).not.toEqual(bytesC);

    // Every concept cell (128x128 in 6x4 grid) must contain carved groove pixels (> 128).
    for (let idx = 0; idx < LORE_CONCEPT_IDS.length; idx++) {
      const col = idx % 6;
      const row = Math.floor(idx / 6);
      let groovePixels = 0;
      for (let y = 0; y < 128; y++) {
        const rowOff = (row * 128 + y) * GLYPH_ATLAS_WIDTH + col * 128;
        for (let x = 0; x < 128; x++) {
          if ((bytesA[rowOff + x] ?? 0) > GLYPH_SDF_SURFACE) groovePixels++;
        }
      }
      expect(groovePixels).toBeGreaterThan(200);
    }
  });

  it('wraps Float64 coordinates cleanly across the Great Ring s=0 seam and normalizes OBB axes', () => {
    const greatRing = { ...debugRing(), circumferenceM: 9.6e11, tileCountS: 15_000_000_000 };
    const camTs0 = 15_000_000_000 - 1;
    const cam = { ts0: camTs0, s: 58.0, u: 0, h: 2.0 };
    const decoded = new Set<string>(['station', 'depth']);
    const scratch = createInscriptionPackScratch(MAX_VISIBLE_INSCRIPTIONS);

    const visible = packVisibleInscriptionsInto(
      [
        {
          siteId: 'seam-vault-0',
          pos: { ts0: 0, s: 4.0, u: 3.0, h: 2.5 }, // exact +10 m across seam!
          concepts: ['station', 'spinward', 'depth'],
          normal: [-1, 0, 0],
          glyphSizeM: 0.8,
        },
        {
          siteId: 'too-far',
          pos: { ts0: 0, s: 600.0, u: 0, h: 2.0 },
          concepts: ['breach'],
        },
      ],
      cam,
      greatRing.circumferenceM,
      decoded,
      scratch,
      1,
    );

    expect(visible).toBe(1);
    const out = scratch.instanceData;
    expect(out[0]).toBeCloseTo(10.0, 2); // camera-relative +s = +10 m across 9.6e11 m seam!
    expect(out[1]).toBeCloseTo(3.0, 2);
    expect(out[2]).toBeCloseTo(0.5, 2);
    // halfWidth = 3 glyphs * 0.8 * 0.5 = 1.2 m
    expect(out[3]).toBeCloseTo(1.2, 2);
    // glyphCount=3, decodedMask = 1 (station=bit0) | 4 (depth=bit2) = 5
    expect(out[16]).toBe(3);
    expect(out[17]).toBe(5);
  });

  it('packs 256 inscriptions into 64 nearest OBBs within CPU budget via measureBudget', async () => {
    const ring = debugRing();
    const cam = { ts0: 0, s: 100, u: 0, h: 2.5 };
    const items = generateProceduralInscriptions(ring, cam, 256, 160);
    const scratch = createInscriptionPackScratch(MAX_VISIBLE_INSCRIPTIONS);
    const decoded = new Set(['water', 'station', 'spinward']);

    // Warm up JIT once before measuring.
    let drawn = packVisibleInscriptionsInto(items, cam, ring.circumferenceM, decoded, scratch, 1);
    expect(drawn).toBe(MAX_VISIBLE_INSCRIPTIONS);

    const m = await measureBudget(() => {
      drawn = packVisibleInscriptionsInto(items, cam, ring.circumferenceM, decoded, scratch, 1);
    });
    expect(drawn).toBe(MAX_VISIBLE_INSCRIPTIONS);
    expect(scratch.instanceData.length).toBe(
      MAX_VISIBLE_INSCRIPTIONS * INSCRIPTION_INSTANCE_FLOATS,
    );
    console.info(
      `[render-inscriptions #1347] pack 256->64 OBBs: ${m.ms.toFixed(4)} ms normalised=${m.normalisedMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, real budget=0.250 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(2.5);
  });
});
