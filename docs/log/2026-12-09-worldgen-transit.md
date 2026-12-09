# 2026-12-09 — worldgen-transit (#1262)

Tool / model: `[antigravity gemini-flash-next]`

## What was done

- Implemented deterministic Layer-4 under-floor tube stations, rim terminals, and seam-safe topological routing inside `packages/worldgen/src/transit/**` for Wave-17 task `#1262` (`docs/tasks/worldgen-transit.md`, `docs/design/13-fast-travel.md`):
  - `packages/worldgen/src/transit/types.ts`: public interfaces (`TRANSIT_FLAG = 'transit'`, `TransitStationKind`, `TransitSegmentState`, `TransitStation`, `TransitHop`, `TransitRoute`, `TransitRouteOptions`).
  - `packages/worldgen/src/transit/lattice.ts`: scale-invariant lattice (`getTransitLayout`, `minRimTerminalHeightM`, `stationAnchorSU`, `transitSegmentState`, `materializeStation`, `stationById`, `stationsNear`), zero `ringClass` branching, zero `Math.*` calls (using `@arcward/detmath` + `@arcward/rng` + `heightAt` + `foundationHeightAt` + `FOUNDATION_SHELL_MARGIN_M`).
    - Small/bishop rings (`circumferenceM <= 50_000_000`) generate 8–24 stations around with 1–2 interior trunk rows + cross-ring connector lines and no rim terminals.
    - Larger rings generate 3 interior trunk rows + 2 rim-terminal rows whenever `rimWallHeightM >= minRimTerminalHeightM(gravityG)` (`12 * 8500 / gravityG`), placing rim terminals at `rimCrestHeightM`.
    - `surface-hub` stations probe nearby terrain for `heightAt > waterLevelM + 0.5` and central-difference slope `<= 0.45`; sites that remain wet or steeper become `buried-undercroft` (`accessibleFromSurface = false`), all using `foundationHeightAt(...) + FOUNDATION_SHELL_MARGIN_M` for `vaultPos.h`.
  - `packages/worldgen/src/transit/route.ts`: typed-array pooled A* router (`findTransitRoute`) wrapping across `cellS = 0` via shortest cylindrical arc (`deltaPosS`), caching `(anchorS, anchorU)` `Float64Array` tables per layout (`WeakMap`) so `tryRelax` allocates nothing, handling `allowBroken` (`true` default with heavy penalty vs `false` bypass/`null`), and computing scale-invariant compressed ride timings in `[8, 22]` s.
  - `packages/worldgen/src/transit/index.ts` & additive alphabetical re-exports in `packages/worldgen/src/index.ts` strictly between `./terrain/` and `./volume/`.
  - `packages/worldgen/src/transit/transit.test.ts`, `golden-cases.ts`, `golden.test.ts`, `golden.browser.test.ts`, and `packages/worldgen/golden/1-dev/transit.json`.

## Verification & measurements

All checks run on final code:

- `pnpm --filter @arcward/worldgen exec biome check --write src/transit/ src/index.ts golden/1-dev/transit.json`: 10 files checked, 0 errors, 0 warnings.
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/transit/`: **2 files, 8/8 tests PASS** (`golden.test.ts` 1/1, `transit.test.ts` 7/7 in `10.60 s`).
- CPU budgets (`@arcward/perfkit` `measureBudget`, real budgets `0.5 ms` / `1.0 ms`, CI 10x cap):
  - `stationsNear` (`orbital`, `radius = 150_000`, 20 calls/round × 5 rounds, 1 warmup): **`0.0019 ms`** (`0.0019 ms` normalised, `factor 1.00`, budget `0.5 ms`).
  - `findTransitRoute` (`tuned` half-ring, 10 calls/round × 5 rounds, 1 warmup): **`0.0651 ms`** (`0.0632 ms` normalised, `factor 1.47`, budget `1.0 ms`).
  - `findTransitRoute` (`orbital` half-ring, 10 calls/round × 5 rounds, 1 warmup): **`0.6504 ms`** (`0.6504 ms` normalised, `factor 1.00`, budget `1.0 ms`).
  - `findTransitRoute` (`great` half-ring, 10 calls/round × 5 rounds, 1 warmup): **`0.1484 ms`** (`0.1484 ms` normalised, `factor 1.00`, budget `1.0 ms`).
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/transit/golden.browser.test.ts`: **1/1 PASS** (`315 ms` test, `1.62 s` total) — bit-identical match with `golden/1-dev/transit.json`.
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm turbo run typecheck lint --affected`: **6/6 PASS** (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web` typecheck + lint, `2.71 s`).
- `pnpm --filter @arcward/web build`: **PASS** (505 modules, `819 ms`).
