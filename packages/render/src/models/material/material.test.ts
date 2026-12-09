// Node unit tests for `render-model-weathering` (colour-free model material: culture palette,
// ring condition weathering, province accumulation, GPU uniform packing, and WGSL checks).
import type { Condition, Rgb } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { MODEL_MAX_MATERIALS, packModelMaskWord, unpackModelMaskWord } from './_contract-mirror.ts';
import { MODEL_MATERIAL_WGSL, modelMaterialWgsl } from './material.wgsl.ts';
import {
  MODEL_MATERIAL_UNIFORMS_BYTES,
  MODEL_MATERIAL_UNIFORMS_WORDS,
  writeModelMaterialUniforms,
} from './uniforms.ts';
import {
  accumulation,
  culturePalette,
  evaluateModelSurfaceCpu,
  weatherAmount,
} from './weathering.ts';

function rgbDist(a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

describe('culturePalette', () => {
  it('returns 8 deterministic, physically bounded linear RGB entries per seed', () => {
    const a = culturePalette(0x123456789abcdef0n);
    const b = culturePalette(0x123456789abcdef0n);
    expect(a).toHaveLength(MODEL_MAX_MATERIALS);
    expect(a).toEqual(b);

    for (const rgb of a) {
      expect(rgb).toHaveLength(3);
      for (const ch of rgb) {
        expect(Number.isFinite(ch)).toBe(true);
        expect(ch).toBeGreaterThanOrEqual(0.02);
        expect(ch).toBeLessThanOrEqual(0.92);
      }
    }

    // Distinct slots within one culture palette must not collapse to a single flat colour.
    expect(rgbDist(a[0], a[3])).toBeGreaterThan(0.08);
    expect(rgbDist(a[4], a[5])).toBeGreaterThan(0.2);
  });

  it('produces visibly distinct palettes for different culture seeds and handles edge inputs', () => {
    const p1 = culturePalette(1n);
    const p2 = culturePalette(2n);
    const p3 = culturePalette(987654321n);

    const diff12 = p1.reduce((acc, c, i) => acc + rgbDist(c, p2[i] ?? c), 0);
    const diff13 = p1.reduce((acc, c, i) => acc + rgbDist(c, p3[i] ?? c), 0);
    expect(diff12).toBeGreaterThan(0.35);
    expect(diff13).toBeGreaterThan(0.35);

    // Numeric seeds, zero, max uint64, and non-finite inputs remain safe and deterministic.
    expect(culturePalette(0n)).toEqual(culturePalette(0));
    expect(culturePalette(0xffffffffffffffffn)).toHaveLength(MODEL_MAX_MATERIALS);
    for (const rgb of culturePalette(Number.NaN)) {
      for (const ch of rgb) expect(Number.isFinite(ch)).toBe(true);
    }
  });
});

describe('weatherAmount', () => {
  it('maps the 4 ring conditions monotonically from none to heavy', () => {
    const order: readonly Condition[] = ['pristine', 'weathered', 'failing', 'wrecked'];
    const amounts = order.map((c) => weatherAmount(c));

    // Pristine has zero stains, rust, patina, and roughness boost.
    expect(amounts[0]?.total).toBe(0);
    expect(amounts[0]?.stains).toBe(0);
    expect(amounts[0]?.rust).toBe(0);
    expect(amounts[0]?.patina).toBe(0);
    expect(amounts[0]?.roughnessBoost).toBe(0);

    // Monotonically increasing across pristine < weathered < failing < wrecked.
    for (let i = 1; i < amounts.length; i++) {
      const prev = amounts[i - 1];
      const curr = amounts[i];
      if (!prev || !curr) throw new Error('missing weather entry');
      expect(curr.total).toBeGreaterThan(prev.total);
      expect(curr.stains).toBeGreaterThan(prev.stains);
      expect(curr.rust).toBeGreaterThan(prev.rust);
      expect(curr.patina).toBeGreaterThan(prev.patina);
      expect(curr.roughnessBoost).toBeGreaterThan(prev.roughnessBoost);
      expect(curr.edgeWearScale).toBeGreaterThan(prev.edgeWearScale);
    }

    expect(amounts[3]?.total).toBe(1);
  });
});

describe('accumulation', () => {
  it('selects province-appropriate dust, snow, or moss on upward faces and zero on overhangs/walls', () => {
    const bandedUp = accumulation('banded-reach', 1.0);
    const blueUp = accumulation('blue-shelf', 1.0);
    const redwoldUp = accumulation('redwold', 1.0);

    expect(bandedUp.kind).toBe('dust');
    expect(blueUp.kind).toBe('snow');
    expect(redwoldUp.kind).toBe('moss');

    expect(bandedUp.amount).toBeGreaterThan(0.5);
    expect(blueUp.amount).toBeGreaterThan(0.5);
    expect(redwoldUp.amount).toBeGreaterThan(0.5);

    // Distinct provinces produce distinct deposit colours from `render-surface-materials`.
    expect(rgbDist(bandedUp.color, blueUp.color)).toBeGreaterThan(0.15);
    expect(rgbDist(blueUp.color, redwoldUp.color)).toBeGreaterThan(0.2);

    // Downward and vertical faces get zero accumulation; upward increases smoothly.
    expect(accumulation('blue-shelf', -1).amount).toBe(0);
    expect(accumulation('blue-shelf', 0).amount).toBe(0);
    expect(accumulation('blue-shelf', 0.2).amount).toBe(0);
    const mid = accumulation('blue-shelf', 0.65).amount;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(blueUp.amount);

    // Non-finite upFacing safely returns 0.
    expect(accumulation('redwold', Number.NaN).amount).toBe(0);
    expect(accumulation('redwold', Number.POSITIVE_INFINITY).amount).toBe(0);
  });
});

describe('writeModelMaterialUniforms & WGSL contract', () => {
  it('packs finite std140 uniforms without allocating into a caller buffer', () => {
    const buf = new Float32Array(MODEL_MATERIAL_UNIFORMS_WORDS);
    const ret = writeModelMaterialUniforms(
      { cultureSeed: 42n, condition: 'failing', province: 'redwold' },
      buf,
    );
    expect(ret).toBe(buf);
    expect(buf.byteLength).toBe(MODEL_MATERIAL_UNIFORMS_BYTES);
    expect(MODEL_MATERIAL_UNIFORMS_BYTES % 16).toBe(0);
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }

    const other = writeModelMaterialUniforms({
      cultureSeed: 42n,
      condition: 'pristine',
      province: 'blue-shelf',
    });
    let diffCount = 0;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] !== other[i]) diffCount++;
    }
    expect(diffCount).toBeGreaterThan(8);
  });

  it('exports colour-free WGSL with modelSurface() and zero colour texture reads', () => {
    expect(MODEL_MATERIAL_WGSL).toContain('fn modelSurface(');
    expect(MODEL_MATERIAL_WGSL).toContain('@group(1) @binding(0)');
    expect(MODEL_MATERIAL_WGSL).not.toMatch(/texture_2d|textureSample|sampler/);

    const g3 = modelMaterialWgsl(3);
    expect(g3).toContain('@group(3) @binding(0)');
    expect(g3).not.toContain('@group(1) @binding(0)');
    expect(() => modelMaterialWgsl(-1)).toThrow(RangeError);
    expect(() => modelMaterialWgsl(4)).toThrow(RangeError);
  });

  it('round-trips vertex mask words and reflects condition, province, wear, AO, and tintSeed on CPU mirror', () => {
    const mask = packModelMaskWord(2, 0.5, 0.8, 17);
    const unpacked = unpackModelMaskWord(mask);
    expect(unpacked.materialId).toBe(2);
    expect(unpacked.ao).toBeCloseTo(0.5, 1);
    expect(unpacked.edgeWear).toBeCloseTo(0.8, 1);
    expect(unpacked.spare).toBe(17);

    const pristine = evaluateModelSurfaceCpu({
      maskWord: mask,
      cultureSeed: 77n,
      condition: 'pristine',
      province: 'banded-reach',
      worldPos: [1.5, 2.3, 4.1],
      upFacing: 0.95,
      tintSeed: 0.25,
    });
    const wrecked = evaluateModelSurfaceCpu({
      maskWord: mask,
      cultureSeed: 77n,
      condition: 'wrecked',
      province: 'banded-reach',
      worldPos: [1.5, 2.3, 4.1],
      upFacing: 0.95,
      tintSeed: 0.25,
    });
    const snowy = evaluateModelSurfaceCpu({
      maskWord: mask,
      cultureSeed: 77n,
      condition: 'wrecked',
      province: 'blue-shelf',
      worldPos: [1.5, 2.3, 4.1],
      upFacing: 0.95,
      tintSeed: 0.25,
    });
    const diffTint = evaluateModelSurfaceCpu({
      maskWord: mask,
      cultureSeed: 77n,
      condition: 'pristine',
      province: 'banded-reach',
      worldPos: [1.5, 2.3, 4.1],
      upFacing: 0.0,
      tintSeed: 0.91,
    });

    expect(rgbDist(pristine.albedo, wrecked.albedo)).toBeGreaterThan(0.05);
    expect(wrecked.roughness).toBeGreaterThan(pristine.roughness);
    expect(rgbDist(wrecked.albedo, snowy.albedo)).toBeGreaterThan(0.08);
    expect(rgbDist(pristine.albedo, diffTint.albedo)).toBeGreaterThan(0.01);
  });
});
