// Golden water networks: three ring names per ring class, one land province each. The
// packed bytes must be the same in Node and Chromium (plan section 3).
import { GEN_VERSION } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64 } from '@arcward/rng';
import { ringContext } from '../../context/ring-context.ts';
import { packedWaterNetwork } from './network.ts';
import { provinceIdAt } from './province.ts';

export const GOLDEN_RING_NAMES = ['amber-reach', 'tidewater', 'lantern-hollow'] as const;

export interface GoldenWaterData {
  gen: string;
  rings: Record<string, { province: number; bytes: number; fingerprint: string }>;
}

/** The province a golden case uses: a third of the way round, just off the centre line. */
export function goldenProvince(name: string, preset: string): { key: string; id: number } {
  const { spec } = ringSpecFromName(name, presets[preset]);
  const ctx = ringContext(spec);
  return {
    key: `${preset}/${name}`,
    id: provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15),
  };
}

export function goldenWaterCases(): GoldenWaterData {
  const rings: GoldenWaterData['rings'] = {};
  for (const preset of Object.keys(presets).sort()) {
    for (const name of GOLDEN_RING_NAMES) {
      const { spec } = ringSpecFromName(name, presets[preset]);
      const ctx = ringContext(spec);
      const { key, id } = goldenProvince(name, preset);
      const buf = packedWaterNetwork(ctx, id);
      rings[key] = {
        province: id,
        bytes: buf.byteLength,
        fingerprint: fingerprint64(new Uint8Array(buf)),
      };
    }
  }
  return { gen: GEN_VERSION, rings };
}
