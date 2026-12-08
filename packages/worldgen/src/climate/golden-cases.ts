// Shared climate golden cases: the rain grid and 32 samples per preset, fingerprinted, so
// Node and Chromium (and every later change) agree bit for bit.
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64, Pcg32, seedFromName } from '@arcward/rng';
import { ringContext } from '../context/ring-context.ts';
import { climateInto, createClimateSample, ringClimate } from './climate.ts';

export interface GoldenClimateData {
  presets: Record<string, { grid: string; samples: string; windSign: number }>;
}

const SAMPLES = 32;

export function goldenClimateCases(): GoldenClimateData {
  const out: GoldenClimateData = { presets: {} };
  for (const name of Object.keys(presets).sort()) {
    const ctx = ringContext(ringSpecFromName(`golden-${name}`, presets[name]).spec);
    const g = ringClimate(ctx);
    const grid = new Uint8Array(g.rain.buffer.slice(0));
    const vals = new Float64Array(SAMPLES * 3);
    const rng = new Pcg32(seedFromName(`climate-golden-${name}`));
    const c = createClimateSample();
    for (let k = 0; k < SAMPLES; k++) {
      climateInto(ctx, rng.nextFloat(), rng.nextFloat() * 2 - 1, c);
      vals[k * 3] = c.rainMm;
      vals[k * 3 + 1] = c.tempC;
      vals[k * 3 + 2] = c.wetness;
    }
    out.presets[name] = {
      grid: fingerprint64(grid),
      samples: fingerprint64(new Uint8Array(vals.buffer)),
      windSign: g.windSign,
    };
  }
  return out;
}
