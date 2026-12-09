// Shared weather golden cases across Node and Chromium for every ring preset.
import { TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64, Pcg32, seedFromName } from '@arcward/rng';
import { ringContext } from '../context/ring-context.ts';
import { createWeatherSample, sampleWeatherBand, weatherInto } from './index.ts';

export interface GoldenWeatherData {
  presets: Record<
    string,
    {
      samples: string;
      cloudBand: string;
      precipBand: string;
    }
  >;
}

const SAMPLES = 32;
const BAND_W = 128;
const BAND_H = 16;

function kindCode(kind: string): number {
  if (kind === 'rain') return 1;
  if (kind === 'snow') return 2;
  if (kind === 'dust') return 3;
  return 0;
}

export function goldenWeatherCases(): GoldenWeatherData {
  const out: GoldenWeatherData = { presets: {} };
  const cloudBand = new Uint8Array(BAND_W * BAND_H);
  const precipBand = new Uint8Array(BAND_W * BAND_H);

  for (const name of Object.keys(presets).sort()) {
    const ctx = ringContext(ringSpecFromName(`golden-${name}`, presets[name]).spec);
    const rng = new Pcg32(seedFromName(`weather-golden-${name}`));
    const vals = new Float64Array(SAMPLES * 10);
    const s = createWeatherSample();

    for (let k = 0; k < SAMPLES; k++) {
      const ts0 = Math.floor(rng.nextFloat() * ctx.tilesAround0);
      const localS = rng.nextFloat() * TILE_BASE_M;
      const u = (rng.nextFloat() * 2 - 1) * ctx.halfWidthM;
      const h = rng.nextFloat() * 4_000;
      const timeS = rng.nextFloat() * 172_800;
      const lit = rng.nextFloat();
      const litGradS = (rng.nextFloat() * 2 - 1) * 3e-4;
      weatherInto(ctx, { ts0, s: localS, u, h }, timeS, s, { lit, litGradS });

      const base = k * 10;
      vals[base] = kindCode(s.precipKind);
      vals[base + 1] = s.precipRate;
      vals[base + 2] = s.windS_mps;
      vals[base + 3] = s.windU_mps;
      vals[base + 4] = s.cloudCover;
      vals[base + 5] = s.visibilityM;
      vals[base + 6] = Number.isFinite(s.stormCellDistM) ? s.stormCellDistM : -1;
      vals[base + 7] = s.seasonPhase;
      vals[base + 8] = s.tempC;
      vals[base + 9] = s.airDensity;
    }

    sampleWeatherBand(ctx, BAND_W, BAND_H, 18_000, cloudBand, precipBand);
    out.presets[name] = {
      samples: fingerprint64(new Uint8Array(vals.buffer)),
      cloudBand: fingerprint64(cloudBand),
      precipBand: fingerprint64(precipBand),
    };
  }
  return out;
}
