# 2026-12-08 — Migrate `@arcward/render` owned terrain/pass timing budget checks to `@arcward/perfkit` (`#1039`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Task / Issue:** `Refs #1039` (`packages/render/src/{terrain,groundcover,water,waterfalls,digging,micro-life,frame,world-markings}/**/*.test.ts` slice, disjoint from `@render-sky`'s slice, `frame/renderer.ts`, `trees/**`, `vegetation-look/**`, and `atmosphere-hifi/**`)

## Changes
Replaced hand-rolled `performance.now()` warmup/sampling timing budget assertions with `measureBudget` from `@arcward/perfkit` (`AGENTS.md` Rule 9: 10x budget limit on `normalisedMs`), leaving non-budget polling timeout (`waitFor`/`settleTerrain`/`until`) and simulated clock helpers (`stream.test.ts`) untouched:
- `packages/render/src/terrain/cache.test.ts` (`bakeTerrainLayer` coastal tile bake, `1.0 ms` real budget -> `< 10 ms` normalised)
- `packages/render/src/digging/surface-nets.test.ts` (`meshDensityChunk` `32^3` noisy chunk, `2 ms` real budget -> `< 20 ms` normalised)
- `packages/render/src/digging/pass.browser.test.ts` (`64`-chunk warm `r.frame()` encode, `0.5 ms` pass encode budget -> `< 15 ms` normalised)
- `packages/render/src/micro-life/pass.browser.test.ts` (warm `r.frame()` encode, `0.5 ms` budget / `< 50 ms` normalised guard)

## Measured `measureBudget` Telemetry (local Apple M-series / headless Metal 3 Chromium)
- `terrain/cache.test.ts`: `best=0.438 ms`, `normalisedMs=0.438 ms` (`runnerFactor=1.00`, budget `1.0 ms`)
- `digging/surface-nets.test.ts`: `best=1.550 ms`, `normalisedMs=1.550 ms` (`runnerFactor=1.00`, budget `2.0 ms`)
- `digging/pass.browser.test.ts`: `best=0.125 ms`, `normalisedMs=0.125 ms` (`runnerFactor=1.00`, budget `0.5 ms` pass encode)
- `micro-life/pass.browser.test.ts`: `best=0.195 ms`, `normalisedMs=0.195 ms` (`runnerFactor=1.00`, budget `0.5 ms`)

## Verification
- `pnpm --filter @arcward/render exec vitest run --project node`: `96/96` files (`609/609` tests) PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts src/micro-life/pass.browser.test.ts`: `2/2` files (`7/7` tests) PASS
- `node tools/check/src/cli.ts && pnpm turbo run typecheck lint --affected`: PASS (`4/4` tasks, `349` render + `196` web biome files `0` issues)
