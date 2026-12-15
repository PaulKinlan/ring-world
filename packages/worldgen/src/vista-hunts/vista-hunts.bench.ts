// Bare-boot benchmark suite for `@arcward/worldgen` daily vista hunts (#6569, #5376).
//
// Tracks `vistaHunt` generation on a warmed `RingContext` plus `vistaFacts` / `vistaHolds`
// framing predicate evaluation (pure-TS, using deterministic `testLight` stand-in).
import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { expect, test } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { registerAllWorldGenerators } from '../generators/registry.ts';
import { vistaFacts, vistaHolds, vistaHunt } from './index.ts';
import { testLight } from './test-light.ts';

registerAllWorldGenerators();

const BENCH_OPTS = { time: 45, warmupTime: 10 } as const;
const HUNT_BENCH_OPTS = { time: 120, warmupTime: 10 } as const;
const SMALL_SPEC: RingSpec = ringSpecFromName('amber-hollow', presets.small).spec;
const DAY_MS = Date.UTC(2026, 11, 15);

let sink = 0;

test('vista-hunts: vistaHunt (warm-ctx) & vistaFacts/vistaHolds predicate', async ({ bench }) => {
  const ctx = ringContext(SMALL_SPEC);
  const hunt = vistaHunt(ctx, DAY_MS, testLight);
  expect(vistaHolds(SMALL_SPEC, hunt, hunt.solution.pose, hunt.solution.timeS, testLight)).toBe(
    true,
  );

  const r = await bench.compare(
    bench('vistaHunt(warm-ctx) pure-ts', HUNT_BENCH_OPTS, () => {
      sink += vistaHunt(ctx, DAY_MS, testLight).clue.length;
    }),
    bench('vistaFacts+vistaHolds pure-ts', BENCH_OPTS, () => {
      const facts = vistaFacts(
        SMALL_SPEC,
        hunt,
        hunt.solution.pose,
        hunt.solution.timeS,
        testLight,
      );
      const holds = vistaHolds(
        SMALL_SPEC,
        hunt,
        hunt.solution.pose,
        hunt.solution.timeS,
        testLight,
      );
      sink += (facts.framed ? 1 : 0) + (holds ? 1 : 0);
    }),
  );

  const huntUs = r.get('vistaHunt(warm-ctx) pure-ts').latency.mean * 1000;
  const predUs = r.get('vistaFacts+vistaHolds pure-ts').latency.mean * 1000;
  console.log(`worldgen-vista\tvistaHunt(warm-ctx)\tts ${huntUs.toFixed(2).padStart(10)} us`);
  console.log(`worldgen-vista\tvistaFacts+Holds\tts ${predUs.toFixed(2).padStart(10)} us`);
  expect(Number.isFinite(sink)).toBe(true);
});
