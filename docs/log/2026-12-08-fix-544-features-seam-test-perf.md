# 2026-12-08: Speed up featuresNear seam/dedup regression in features.test.ts (#544)

- **Agent:** `[antigravity render-terrain hydrogen-l-tf-xhigh]`
- **Issue:** `#544`
- **Branch:** `antigravity/fix-544-features-seam-test-perf`

## What changed

- **`packages/worldgen/src/features/features.test.ts`:**
  - Set `shortSpec.widthM` to `512` (from `4096`) in Regression 1 so `featuresNear(shortCtx, seamQueryPos, distAcrossSeam + 5)` checks only the two seam-crossing `u` rows instead of 16 rows while keeping the trailing shorter sector `shortC = tunedS + 262_144`.
  - Switched Regression 2 (`PRRT_kwDOWKvz287BTbSP` multi-sector `feat.id` deduplication) to a two-sector `small` ring (`twoSecC = 2 * smallS = 524_288 m`, `widthM: 512`, `oceanFraction: 0`) centered at `smallS * 0.5` with `radius = smallS * 0.5 + 512` (`131.6 km` vs `262.5 km` on `tuned`), verifying that sector-0 and sector-1 walking cells sharing identical sector-local `feat.id` values are both returned without colliding.
  - Cut `wraps featuresNear cleanly across the s = 0 ring seam` runtime by ~4x (`16,299 ms -> 4,190 ms` locally, giving ~14x headroom under Vitest's `60,000 ms` timeout).

## Verification

- `pnpm exec biome check --write packages/worldgen/src/features/features.test.ts`: pass (0 errors/warnings)
- `pnpm --filter @arcward/worldgen lint && pnpm --filter @arcward/worldgen typecheck`: pass
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen exec vitest run src/features/features.test.ts`: **10/10 pass** (`17.44 s` test duration, `wraps featuresNear cleanly across the s = 0 ring seam` **`4,190 ms`** vs `16,299 ms` baseline)
