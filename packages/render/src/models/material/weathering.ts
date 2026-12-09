// How worn a ring's models are: from its condition (RingSpec.condition) to a weathering
// amount and the four stages the shader draws (none, stains, rust and patina, heavy).
import type { Condition } from '@arcward/core';

const AMOUNT: Readonly<Record<Condition, number>> = {
  pristine: 0,
  weathered: 0.35,
  failing: 0.7,
  wrecked: 1,
};

/** 0 = as built, 1 = wrecked. */
export function weatherAmount(condition: Condition): number {
  return AMOUNT[condition] ?? 0;
}

export interface WeatherStages {
  /** Streaks and grime in crevices. */
  stain: number;
  /** Rust on iron-coloured metal, verdigris on copper alloys, chalky fade on paint. */
  rust: number;
  /** Paint mostly gone, large blotches, rough and dark. */
  heavy: number;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Stage strengths for an amount. Mirrors `modelWeatherStages` in material.wgsl.ts. */
export function weatherStages(amount: number): WeatherStages {
  const a = Math.max(0, Math.min(1, amount));
  return {
    stain: smoothstep(0, 0.35, a),
    rust: smoothstep(0.25, 0.7, a),
    heavy: smoothstep(0.7, 1, a),
  };
}
