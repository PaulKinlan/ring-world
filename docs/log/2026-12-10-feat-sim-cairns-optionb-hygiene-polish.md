# 2026-12-10 — `sim/cairns` Option B Glass-Bay Exclusion, Overflow-Safe Wrapping & Cooldown/Provider Hardening

- **Author:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-cairns-optionb-hygiene-polish`
- **Scope:** `packages/sim/src/cairns/{option-b.ts,phrases.ts,log.ts,state.ts,public.ts,cairns.test.ts}` + this log (`7` files, zero edits to `packages/core`, `packages/sim/src/index.ts`, `apps/web/`, prior logs, or `pnpm-lock.yaml`).

## What Changed

1. **Pure leaf `packages/sim/src/cairns/option-b.ts` (`@arcward/core` only):**
   - Added `CAIRN_OPTION_B_WINDOW_MARGIN = 0.04` (matching `sim/gear` retaining-wall seam margin).
   - Added `resolveCairnOptionBBandPairs(ring)` — normalizes defaulted `ends === 'caps' && generator === 'oneill-banded-v1'` (`3L+3W` -> `3` pairs), even `bands` (`6 -> 3`), odd `bands` (`3 -> 3`), Option A `bands < 2` (`0`), and open rings (`0`).
   - Added overflow-safe `wrapCairnAbsS`, zero-alloc `wrapCairnPosInto`, `normaliseCairnPosSafe`, `isCairnPosOnOptionBWindow`, and zero-alloc `snapCairnPosToLandStripInto`.
2. **Option B glass-bay exclusion & provider/cooldown hardening (`log.ts`, `state.ts`):**
   - `validateCairnPlacement` rejects placement over O'Neill Option B glass skylight bays and retaining-wall seam margins with `'out-of-bounds'` (preserving the existing `CairnRejectReason` union so `apps/web` exhaustive `REJECT_MESSAGES` remains green) before invoking `water.waterAt` or `featureSource.featuresNear` (`0` wasted provider queries on glass).
   - Fixed permanent cooldown-bypass bug: `placeWorldCairn` no longer writes non-finite `world.tick` into `rt.lastTrailTick` / `rt.lastBeaconTick` when `ignoreCooldown: true`, and `validateCairnPlacement` rejects corrupt non-finite `lastTick` (`NaN` / `+Infinity`) as `'cooldown'` while keeping initial `-Infinity` clear.
   - Wrapped `ctx.water.waterAt` (fail-closed `'in-water'`), `ctx.featureSource.featuresNear`, and `WORLDGEN_SOURCE.featuresNear` in `try / catch`, normalized `playerPos`, `spawnAnchor`, and `feature.pos` with overflow-safe `normaliseCairnPosSafe`, and added nullish guards on `req`, `ctx`, `spec`, and `computeCairnPatina`.
   - `RingCairnLog.queryVisible` normalizes `origin` safely and filters out any cairn lying on an Option B glass skylight bay when `spec` carries Option B metadata.
   - `RingCairnLog.importSnapshot` adds an optional backwards-compatible `spec` parameter (wired by `importWorldCairnSnapshot`) that atomically rejects snapshots smuggling out-of-width or Option B glass-bay cairns, and rejects array entries in `snap.ops`.
   - `stepCairns` wraps `world.view.pos` into a module-level reusable `stepOriginScratch` (`0` allocations per tick) before `deltaPosS`, preserving the Rule-9 CPU budget even on huge `ts0`.
3. **Phrase prototype-safety hardening (`phrases.ts`):**
   - `isValidCairnPhrase` rejects arrays and inherited prototype properties via `Object.hasOwn`.
   - `formatCairnPhrase` falls back safely to `DEFAULT_CAIRN_PHRASE` on malformed input; `encodeCairnPhraseCode` throws `RangeError` cleanly on nullish/invalid input.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/sim/src/cairns/`: **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/cairns/`: **1/1 file, 7/7 PASS (`988 ms`)**
  - CPU budgets (Rule 9): `idle = 0.117 us/tick` (budget `5 us`, factor `1.00`), `active(80) = 2.07 us/tick` (budget `50 us`, factor `1.00`)
- `./node_modules/.bin/vitest run --root apps/web --project node src/cairns/boot.test.ts`: **1/1 file, 4/4 PASS (`1.64 s`)**
