// Canonical golden cases for `worldgen-fauna` across presets and seam cells.

import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64 } from '@arcward/rng';
import { ringContext } from '../context/ring-context.ts';
import { generateFaunaCatalog, type HerdTile, placeFaunaCell } from './index.ts';

/** Full-precision anatomy and quantized cache keys, independent of legacy placement goldens. */
export function morphologyFingerprints(): string[][] {
  const encoder = new TextEncoder();
  return (['bishop', 'small', 'tuned', 'orbital', 'great'] as const).map((ringClass) => {
    const spec = ringSpecFromName(`golden-morphology-${ringClass}`, presets[ringClass]).spec;
    return [0.1, 0.5, 0.9].map((strangenessOverride) => {
      const catalog = generateFaunaCatalog(spec, { strangenessOverride });
      return fingerprint64(
        encoder.encode(JSON.stringify(catalog.species.map((s) => s.morphology))),
      );
    });
  });
}

export interface FaunaGoldenCase {
  readonly label: string;
  readonly ringClass: 'small' | 'orbital' | 'great';
  readonly speciesCount: number;
  readonly catalogHash: string;
  readonly cellHash: string;
  readonly totalHerds: number;
  readonly totalCreatures: number;
}

export interface FaunaGoldenData {
  readonly version: 1;
  readonly cases: readonly FaunaGoldenCase[];
}

function hashTile(tiles: readonly HerdTile[]): {
  hash: string;
  totalHerds: number;
  totalCreatures: number;
} {
  let totalHerds = 0;
  let totalCreatures = 0;
  for (const t of tiles) {
    totalHerds += t.herdCount;
    for (let i = 0; i < t.herdCount; i++) totalCreatures += t.count[i] as number;
  }
  const f64 = new Float64Array(totalHerds * 5 + 2);
  let k = 0;
  f64[k++] = totalHerds;
  f64[k++] = totalCreatures;
  for (const t of tiles) {
    for (let i = 0; i < t.herdCount; i++) {
      f64[k++] = Math.round((t.s[i] as number) * 1000) / 1000;
      f64[k++] = Math.round((t.u[i] as number) * 1000) / 1000;
      f64[k++] = Math.round((t.h[i] as number) * 100) / 100;
      f64[k++] = ((t.speciesId[i] as number) << 16) | (t.count[i] as number);
      f64[k++] = t.seed[i] as number;
    }
  }
  return { hash: fingerprint64(new Uint8Array(f64.buffer)), totalHerds, totalCreatures };
}

export function goldenFaunaCases(): FaunaGoldenData {
  const configs: ReadonlyArray<{
    label: string;
    ringClass: 'small' | 'orbital' | 'great';
    condition: 'pristine' | 'weathered' | 'failing' | 'wrecked';
    gravityG: number;
    oceanFraction: number;
    strangenessOverride: number;
  }> = [
    {
      label: 'small-standard',
      ringClass: 'small',
      condition: 'weathered',
      gravityG: 1.0,
      oceanFraction: 0.45,
      strangenessOverride: 0.25,
    },
    {
      label: 'orbital-lowg',
      ringClass: 'orbital',
      condition: 'pristine',
      gravityG: 0.3,
      oceanFraction: 0.55,
      strangenessOverride: 0.5,
    },
    {
      label: 'great-failing-highg',
      ringClass: 'great',
      condition: 'failing',
      gravityG: 1.5,
      oceanFraction: 0.35,
      strangenessOverride: 0.85,
    },
  ];

  const cases: FaunaGoldenCase[] = configs.map((cfg) => {
    const spec = {
      ...ringSpecFromName(`golden-fauna-${cfg.label}`, {
        ...presets[cfg.ringClass],
        gravityG: cfg.gravityG,
        oceanFraction: cfg.oceanFraction,
      }).spec,
      condition: cfg.condition,
    };
    const ctx = ringContext(spec);
    const catalog = generateFaunaCatalog(spec, {
      strangenessOverride: cfg.strangenessOverride,
    });
    const catVec = new Float64Array(catalog.species.length * 6);
    for (let i = 0; i < catalog.species.length; i++) {
      const sp = catalog.species[i];
      if (!sp) continue;
      const o = i * 6;
      catVec[o] = sp.id;
      catVec[o + 1] = sp.nameSeed;
      catVec[o + 2] = Math.round(sp.shoulderHeightM * 1000) / 1000;
      catVec[o + 3] = Math.round(sp.bodyLengthM * 1000) / 1000;
      catVec[o + 4] = (sp.herdSize[0] << 8) | sp.herdSize[1];
      catVec[o + 5] = Math.round((sp.baseRgb[0] + sp.accentRgb[1]) * 1000) / 1000;
    }
    const tiles: HerdTile[] = [];
    for (let cu = -2; cu <= 2; cu++) {
      for (let cs = -1; cs <= 2; cs++) {
        tiles.push(placeFaunaCell(ctx, catalog, cs, cu, 0.35));
      }
    }
    const summary = hashTile(tiles);
    return {
      label: cfg.label,
      ringClass: cfg.ringClass,
      speciesCount: catalog.species.length,
      catalogHash: fingerprint64(new Uint8Array(catVec.buffer)),
      cellHash: summary.hash,
      totalHerds: summary.totalHerds,
      totalCreatures: summary.totalCreatures,
    };
  });

  return { version: 1, cases };
}
