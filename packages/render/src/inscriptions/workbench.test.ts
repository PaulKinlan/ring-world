// Pure Node Vitest tests for InscriptionPass workbench presets, all 4 style families, 24-concept
// atlas coverage, Great-Ring s=0 seam wrap, weathering/lighting controls, and reducedMotion.
import { LOOK_PITCH_LIMIT_RAD, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { GLYPH_SDF_SURFACE, rasterizeGlyphAtlasInto } from './atlas.ts';
import { InscriptionPass } from './pass.ts';
import {
  BUILDER_STYLE_FAMILIES,
  GLYPH_ATLAS_HEIGHT,
  GLYPH_ATLAS_WIDTH,
  INSCRIPTION_INSTANCE_FLOATS,
  type InscriptionPassStats,
  type InscriptionRenderItem,
  LORE_CONCEPT_IDS,
  type RingHistoryRenderSpec,
} from './types.ts';
import {
  buildBuilderScriptForStyle,
  createInscriptionsWorkbenchController,
  INSCRIPTIONS_WORKBENCH_PRESETS,
  type InscriptionPassTarget,
  inscriptionsWorkbenchPresetById,
  listInscriptionsWorkbenchPresets,
  mountInscriptionsWorkbench,
  parseInscriptionsWorkbenchQuery,
} from './workbench.ts';

function makeMockInscriptionPass(): InscriptionPassTarget & {
  rings: RingSpec[];
  histories: Array<RingHistoryRenderSpec | null>;
  itemBatches: Array<readonly InscriptionRenderItem[]>;
  decodedBatches: string[][];
  reducedCalls: boolean[];
} {
  const rings: RingSpec[] = [];
  const histories: Array<RingHistoryRenderSpec | null> = [];
  const itemBatches: Array<readonly InscriptionRenderItem[]> = [];
  const decodedBatches: string[][] = [];
  const reducedCalls: boolean[] = [];
  return {
    rings,
    histories,
    itemBatches,
    decodedBatches,
    reducedCalls,
    stats: {
      lastVisibleCount: 0,
      lastDrawCalls: 0,
      lastAtlasBakes: 0,
      lastBindGroupRebuilds: 0,
    } satisfies InscriptionPassStats,
    setRing(ring) {
      rings.push(ring);
    },
    setRingHistory(history) {
      histories.push(history);
    },
    setInscriptions(items) {
      itemBatches.push(items);
    },
    setDecodedConcepts(concepts) {
      decodedBatches.push([...concepts]);
    },
    setReducedMotion(reduced) {
      reducedCalls.push(reduced);
    },
  };
}

describe('packages/render/inscriptions/workbench', () => {
  it('exposes complete builder style, decoded/undecoded, 24-lexicon, and seam-wrap presets', () => {
    const all = listInscriptionsWorkbenchPresets();
    expect(all).toBe(INSCRIPTIONS_WORKBENCH_PRESETS);
    expect(all.map((p) => p.id)).toEqual([
      'monolith-undecoded',
      'monolith-decoded',
      'lattice-gallery',
      'terraced-slabs',
      'radial-all-24',
      'seam-wrap-oblique',
    ]);
    expect(inscriptionsWorkbenchPresetById('radial-all-24').decodedConcepts).toHaveLength(24);
  });

  it('rasterizes non-empty 24-cell SDF atlases for every BuilderStyleFamily', () => {
    const bytes = new Uint8Array(GLYPH_ATLAS_WIDTH * GLYPH_ATLAS_HEIGHT);
    for (const style of BUILDER_STYLE_FAMILIES) {
      const spec = buildBuilderScriptForStyle(0x4152435741524401n, style);
      expect(spec.styleFamily).toBe(style);
      rasterizeGlyphAtlasInto(spec.glyphs, bytes);

      for (let idx = 0; idx < LORE_CONCEPT_IDS.length; idx++) {
        const col = idx % 6;
        const row = Math.floor(idx / 6);
        let carved = 0;
        for (let y = 0; y < 128; y++) {
          const rowOff = (row * 128 + y) * GLYPH_ATLAS_WIDTH + col * 128;
          for (let x = 0; x < 128; x++) {
            if ((bytes[rowOff + x] ?? 0) > GLYPH_SDF_SURFACE) carved++;
          }
        }
        expect(carved).toBeGreaterThan(150);
      }
    }
  });

  it('drives InscriptionPass across style switching, decoding, weathering, lighting, seam-wrap, and reducedMotion', () => {
    const pass = makeMockInscriptionPass();
    const ctrl = createInscriptionsWorkbenchController(pass, {
      preset: 'monolith-undecoded',
    });

    // Undecoded starts with 0 decoded concepts & full motion scale.
    expect(ctrl.snapshot().decodedConcepts).toHaveLength(0);
    const initPacked = ctrl.packPreviewInstances();
    expect(initPacked.visibleCount).toBeGreaterThanOrEqual(2);
    expect(initPacked.motionScale).toBe(1);
    expect(initPacked.instanceData[17]).toBe(0); // decodedMask == 0

    // Radial-all-24 displays all 24 concepts across 6 plaques with full 4-bit decodedMask (15).
    const all24 = ctrl.applyPreset('radial-all-24');
    expect(all24.styleFamily).toBe('radial');
    expect(all24.decodedConcepts).toHaveLength(24);
    const p24 = ctrl.packPreviewInstances();
    expect(p24.visibleCount).toBe(6);
    for (let k = 0; k < 6; k++) {
      expect(p24.instanceData[k * INSCRIPTION_INSTANCE_FLOATS + 17]).toBe(15);
    }

    // Switching style family & weathering updates pass cleanly.
    const nextStyle = ctrl.setStyleFamily('lattice');
    expect(nextStyle.styleFamily).toBe('lattice');
    expect(pass.histories[pass.histories.length - 1]?.styleFamily).toBe('lattice');

    ctrl.setWeatheringOverride(0.85);
    const weathered = ctrl.packPreviewInstances();
    expect(weathered.instanceData[18]).toBeCloseTo(0.85, 5);

    // Toggle individual concept drops into custom mode & updates decoded mask.
    ctrl.setDecodedMode('none');
    expect(ctrl.snapshot().decodedConcepts).toHaveLength(0);
    ctrl.toggleConcept('station');
    expect(ctrl.snapshot().decodedMode).toBe('custom');
    expect(ctrl.snapshot().decodedConcepts).toEqual(['station']);

    // Reduced-motion zeroes shimmer motionScale in packed OBB attributes.
    ctrl.setReducedMotion(true);
    expect(pass.reducedCalls[pass.reducedCalls.length - 1]).toBe(true);
    expect(ctrl.packPreviewInstances().motionScale).toBe(0);

    // Seam-wrap preset packs plaque across Great-Ring s=0 boundary cleanly at +10m!
    const seam = ctrl.applyPreset('seam-wrap-oblique');
    expect(seam.visibleCount).toBe(2);
    const seamPacked = ctrl.packPreviewInstances();
    expect(seamPacked.instanceData[0]).toBeCloseTo(10, 3); // deltaS from s=58 last tile -> s=4 tile 0!

    // Camera clamp & orbit sanity + lighting scheme switch.
    ctrl.setCamera({ pitch: 5, fovRad: 10 });
    expect(ctrl.snapshot().camera.pitch).toBeCloseTo(LOOK_PITCH_LIMIT_RAD, 6);
    ctrl.orbitCamera(-0.4, 0.2);
    ctrl.setLighting({ kind: 'artificial', timeFrac: 0.8 });
    expect(ctrl.snapshot().lightKind).toBe('artificial');
    expect(ctrl.formatStats({ frames: 42 })).toContain('style=');

    const realPass = new InscriptionPass();
    const realCtrl = createInscriptionsWorkbenchController(realPass, {
      preset: 'radial-all-24',
    });
    expect(realCtrl.snapshot().visibleCount).toBe(6);
    realCtrl.dispose();
    expect(typeof mountInscriptionsWorkbench).toBe('function');

    ctrl.dispose();
    expect(pass.itemBatches[pass.itemBatches.length - 1]).toEqual([]);
  });

  it('parses workbench URL query strings cleanly', () => {
    const q = parseInscriptionsWorkbenchQuery(
      '?preset=terraced-slabs&style=radial&decoded=all&weather=0.62&light=orbital&timeFrac=0.7&reducedMotion=1&tier=hero&ring=great&hud=0',
    );
    expect(q).toEqual({
      preset: 'terraced-slabs',
      styleFamily: 'radial',
      decodedMode: 'all',
      weathering: 0.62,
      lightKind: 'orbital',
      timeFrac: 0.7,
      reducedMotion: true,
      quality: 'high',
      ringPreset: 'great',
      hud: false,
    });
  });

  it('keeps packPreviewInstances well under CPU budget', async () => {
    const pass = makeMockInscriptionPass();
    const ctrl = createInscriptionsWorkbenchController(pass, {
      ring: ringSpecFromName('inscription-bench', presets.tuned).spec,
      preset: 'lattice-gallery',
    });
    // Real packing budget < 0.05 ms/call (5 ms / 100 calls); 10x CI limit = 50 ms.
    const measurement = await measureBudget(
      () => {
        for (let i = 0; i < 100; i++) ctrl.packPreviewInstances();
      },
      { rounds: 5, warmups: 1 },
    );
    expect(measurement.normalisedMs).toBeLessThan(50);
  });
});
