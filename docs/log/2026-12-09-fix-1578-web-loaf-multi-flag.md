# Session Log — #1578 Concurrent M2–M6 Flag Load Main-Thread LoAF & Cold Sim Tick Spike

- **Date:** 2026-12-09
- **Agent / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Branch / Issue:** `antigravity/fix-1578-web-flag-loaf-stagger` (`Closes #1578`)

## Root Causes Diagnosed

1. **`apps/web` main-thread `long-animation-frame` (`130.39 ms` + `45.30 ms` + `12.02 ms`):**
   - `startSkeleton` (`apps/web/src/skeleton/wire.ts`) launched every active opt-in flag's `apply(app)` synchronously in one tight loop, evaluating 15+ lazy `boot.ts` dynamic imports in back-to-back `.then()` callbacks on the same animation frame.
   - `apps/web/src/transit/boot.ts` synchronously executed `stationsNear(ctx, pos, 22,853 km)` during initial `attachTransitBoot` (`130.39 ms` alone in Chrome, `141.53 ms` across 17 distant Great Ring provinces) before the Transit modal (`KeyZ`) was opened.
   - `apps/web/src/thermals/boot.ts` synchronously executed cold `collectThermalColumns(..., 1500 m)` (`featuresNear(1500 m)` across 4 cold water-carve provinces = `45.30 ms` JS / `65.95 ms` frame) during initial `attachRingThermals`.
   - Eight lazy main-thread M2–M6 controllers each constructed private duplicate `ringContext(spec)` / `WalkCache` / `TransitLayout` instances rather than sharing one cached context per `RingSpec`.
2. **Cold `sim.tick 0` (`64.230 ms` -> `34.035 ms` in Chromium; `25–52 ms` transit lattice overhead in Node):**
   - `packages/worldgen/src/transit/lattice.ts` (`stationsNear`) called `materializeStation(ctx, layout, col, r)` (`slopeAtAbs` + multi-offset `heightAt` across distant provinces) before testing whether `(col, r)`'s deterministic anchor `stationAnchorSU` could lie within `radiusM` (`max PROBE_OFFSETS = 160 m`). On Great Rings (`cellSpanS = 14,456 km`), sim's `512 m` discovery scan spent `50.18 ms` cold only to return `0` hits.

## Changes

- **`packages/worldgen/src/transit/lattice.ts` & `transit.test.ts`:** Added an exact triangle-inequality coarse bounding filter (`probeBoundM = 161 m`) on `stationAnchorSU` prior to `materializeStation` in `stationsNear`. Drops Great Ring cold `stationsNear(512 m)` from `50.18 ms` to `0.0115–0.0125 ms` normalised (`measureBudget`, Rule-9 `< 5.0 ms` ceiling vs `0.5 ms` real budget) with 100% brute-force parity.
- **`apps/web/src/skeleton/{frame-yield.ts,flags.ts,wire.ts,flags.test.ts}`:** Added `applyFlagsStaggered`. Default skeleton flags and the first 2 opt-in `apply()` flags execute synchronously (`0` extra overhead on bare `/` and small flag sets); `> 2` opt-in `apply()` flags yield 1 flag per rendered animation frame via `yieldAnimationFrame()` (`requestAnimationFrame(() => setTimeout(..., 0))` raced with a `32 ms` background cap) and abort cleanly on `skeleton.stop()`.
- **`apps/web/src/shared-ring-context.ts` & M2–M6 `boot.ts` callers:** Added lazy-imported `sharedMainRingContext(spec)` (`WeakMap<RingSpec, RingContext>`) shared across `caves-lighting`, `fauna`, `lore-decoder`, `thermals`, `transit`, `weather`, `weather-terminator`, and `world-markings` (`0` bytes added to bare `/` bundle).
- **`apps/web/src/transit/{boot.ts,transit.test.ts}` & `flags/transit.ts`:** Opted `?flags=transit` into `progressiveTrunkScan: true`, keeping initial `attachTransitBoot` at local `512 m` proximity (`0.16 ms`) while warming remaining trunk `stationById` candidates 1 per frame and flushing immediately if the user opens `KeyZ` or boards a ride (`transit/test` assertions preserved synchronous by default).
- **`apps/web/src/thermals/{boot.ts,boot.test.ts}` & `flags/ring-thermals.ts`:** Opted `?flags=ring-thermals` into `progressiveInit: true`, running immediate ground/terminator sampling (`< 8 ms`) and staging `featuresNear` radius warm-up (`450 m` -> `950 m` -> `1500 m` `collectThermalColumns`) across yielded animation frames with clean `stop()` cancellation.

## Verification & Measurements (`apple · metal-3`, Chrome `159.0.8154.6`)

### Headless Metal 3 `runBenchmarks` (`19` concurrent M2–M6 flags, `durationS: 3`)

| Scene | Before `main.loaf` | After `main.loaf` | After `main.longtask` | Before `sim.tick max` | After `sim.tick max` | Errors |
| --- | --- | --- | --- | --- | --- | --- |
| `great-noon-walk` (bare `1080p high`) | `0` | **`0`** | **`0`** | `21.580 ms` | **`16.045 ms`** | `0` |
| `ref-into-the-ground__laptop_m2m6` (`1080p low`) | `57.113 / 121.480 ms` (`#1578`) | **`0`** | **`0`** | `29.155 ms` | **`24.540 ms`** | `0` |
| `great-noon-walk__m2m6` (`1080p high`) | `131.78 / 149.10 ms` (repro) | **`0`** | **`0`** | `64.230 ms` | **`34.035 ms`** (`-47.0%`) | `0` |
| `ref-under-the-plate__m2m6` (`1080p high`) | `172.495 ms` (`#1578`) | **`0`** | **`0`** | `59.015 ms` | **`34.110 ms`** (`-42.2%`) | `0` |
| `great-noon-walk__m2m6__hero` (`1440p high`) | `57.113 / 194.100 ms` (`#1578`) | `1` (`175.37 ms`, `0` longtask, `firstFrame=5354 ms` cold launch) | **`0`** | `84.200 ms` | **`37.240 ms`** (`-55.8%`) | `0` |

### Automated Checks

- `biome check` + `node tools/check/src/cli.ts`: PASS (`0` errors, `0` raw `performance.now()` in `*.test.ts`).
- `@arcward/worldgen` Node `src/transit/`: `2/2` files (`10/10` tests) PASS (`stationsNear(512m) cold great = 0.0115–0.0125 ms norm`).
- `@arcward/sim` Node `src/{transit,thermals,fauna}/`: `5/5` files (`37/37` tests) PASS.
- `@arcward/web`: `typecheck` PASS, Node Vitest `95/95` (`429/429` tests) PASS, `chromium-isolated src/skeleton/skeleton.browser.test.ts` `1/1` (`13/13` tests) PASS, `vite build` PASS (`950 ms`).
