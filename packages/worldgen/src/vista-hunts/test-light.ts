// Test-only light functions with the conventions of `@arcward/light` (day fraction 0 = midnight,
// 0.5 = noon; local frame x = +s, y = +u, z = up). `@arcward/worldgen` (layer 4) may not import
// `@arcward/light` (also layer 4), so the generator takes its light functions from the caller and
// these stand in for them here. The real functions are exercised by `sim-vista-check`.
import { floorMod, type RingSpec } from '@arcward/core';
import { clamp, dcos, dsin, smoothstep } from '@arcward/detmath';
import type { VistaLight } from './types.ts';

const TWO_PI = 2 * Math.PI;

function dayS(spec: RingSpec): number {
  return spec.light.kind === 'squares' ? 45_000 : spec.light.kind === 'orbital' ? 2_000 : 15_000;
}

function fractionAt(spec: RingSpec, absS: number, timeS: number): number {
  const phase = floorMod(absS, spec.circumferenceM) / spec.circumferenceM;
  return floorMod(timeS / dayS(spec) + phase, 1);
}

/** A star that rises and sets (orbital) or is covered and uncovered overhead (everything else). */
export const testLight: VistaLight = {
  dayLengthS: dayS,
  dayFractionAt: fractionAt,
  timeForDayFraction(spec, absS, fraction) {
    const phase = floorMod(absS, spec.circumferenceM) / spec.circumferenceM;
    return floorMod(fraction - phase, 1) * dayS(spec);
  },
  lightAt(spec, absS, _u, timeS) {
    const f = fractionAt(spec, absS, timeS);
    const up = -dcos(TWO_PI * f);
    if (spec.light.kind === 'orbital') {
      const sunVisible = smoothstep(-0.01, 0.01, up);
      const along = dsin(TWO_PI * f);
      return {
        sunDirLocal: [along * 0.45, along * 0.1, up * 0.89],
        sunVisible,
        skyLight: clamp(0.02 + sunVisible, 0, 1),
      };
    }
    const sunVisible = smoothstep(-0.55, 0.35, up);
    return { sunDirLocal: [0, 0, 1], sunVisible, skyLight: clamp(0.02 + sunVisible, 0, 1) };
  },
};

/** A place where the light never changes: only the midday template can hold. */
export const flatLight: VistaLight = {
  ...testLight,
  lightAt: () => ({ sunDirLocal: [0, 0, 1], sunVisible: 0, skyLight: 0.02 }),
};
