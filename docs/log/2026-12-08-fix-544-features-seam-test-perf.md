# 2026-12-08: Eliminate 60s CI timeouts in features.test.ts (#544, #545)

- **Agent:** `[antigravity render-terrain hydrogen-l-tf-xhigh]`
- **Issues:** `#544`, `#545`
- **Branch:** `antigravity/fix-544-features-seam-perf`

## What changed

- **`packages/worldgen/src/features/features.test.ts`:**
  - Set `shortSpec.widthM` to `512` (from `4096`) in Regression 1 (`PRRT_kwDOWKvz287BTbRj`) so the seam query evaluates only two seam-crossing `u` rows instead of 16 rows while preserving the shorter trailing sector (`shortC = tunedS + 262_144`).
  - Switched Regression 2 (`PRRT_kwDOWKvz287BTbSP` multi-sector `feat.id` deduplication) to a two-sector `small` ring (`524,288 m`, `widthM: 512`, `oceanFraction: 0`) centered at `smallS * 0.5` with `radius = smallS * 0.5 + 512` (`131.6 km` vs `262.5 km` on `tuned`), verifying identical sector-local `feat.id` cells across `sector 0` and `sector 1` are both returned.
  - Updated `sampleDryPoints()` for multi-point density/walking runs (`count > 4`) to distribute samples across up to 4 diverse sectors around each ring within `±12 km` patches (`~8,800` independent `256 m` walking cells each) instead of triggering 200 cold province drainage builds across 40 sectors per ring class, while preserving all `200` dry point assertions (`40` per class across all 5 classes) and `>= 95%` check.
  - Cut `wraps featuresNear cleanly across the s = 0 ring seam` from `16,299 ms -> ~3.7 s`, `250 m density rule` from `7,369 ms -> ~1.0 s`, and total `features.test.ts` runtime from `30.6 s -> ~9.5 s`.

## Verification

- `pnpm --filter @arcward/worldgen lint && pnpm --filter @arcward/worldgen typecheck`: pass
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen exec vitest run src/features/features.test.ts`: verified post-format pass (`10/10`, `200/200` `100.0%` 250 m density)
