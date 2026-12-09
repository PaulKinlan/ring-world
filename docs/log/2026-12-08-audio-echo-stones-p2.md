# Session Log: `audio-echo-stones` PR 2/3 — Deterministic Echo-Stone Op Log & Sim System (`Refs #193`)

- **Tool / Model:** `antigravity` (`hydrogen-l-tf-xhigh`)
- **Date:** 2026-12-08 (UTC `2026-12-09T01:36Z`)
- **Branch / Issue:** `antigravity/audio-echo-stones-p2`, `Refs #193` (M2 wave 14, `docs/tasks/audio-echo-stones.md`)

## What Was Done

1. **Added `packages/sim/src/echo-stones/` (100% file-disjoint from `cairns/`, `artifacts/`, `markings/`, and `thermals/`):**
   - [`types.ts`](../../packages/sim/src/echo-stones/types.ts): Exported `ECHO_STONES_FLAG = 'echo-stones'`, `ECHO_STONE_SNAPSHOT_VERSION = 1`, `ECHO_STONE_AUTHOR_LOCAL = 'local'`, closed acoustic catalogs `ECHO_TIMBRES` (`crystal`, `brass`, `basalt`, `reed`) and `ECHO_CADENCES` (`beacon`, `welcome`, `warning`, `wonder`, `farewell`, `mystery`), placement/weathering limits (`MAX_ECHO_STONES_PER_RING = 24`, `MAX_ECHO_STONE_PLACE_REACH_M = 12`, `ECHO_STONE_PROTECTED_RADIUS_M = 35`, `ECHO_STONE_MAX_WATER_DEPTH_M = 0.4`, `ECHO_STONE_COOLDOWN_TICKS = 600`, `ECHO_STONE_WEATHERING_WINDOW_S = 259_200`, `ECHO_STONE_MAX_OP_HISTORY = 512`), prototype-pollution-safe `Map`-backed validators `isValidEchoTimbre` / `isValidEchoCadence`, and typed op/snapshot/query contracts.
   - [`log.ts`](../../packages/sim/src/echo-stones/log.ts): Implemented `RingEchoStoneLog`, `validateEchoStonePlacement` (closed enums, `1e15` safe coordinate cap + `normalisePos` overflow checks, `s = 0` seam `deltaPosS` reach, `600`-tick cooldown, `24`/ring cap, surface water depth `<= 0.4 m` treating non-finite depths conservatively as unsafe, `35 m` spawn-anchor and landmark exclusion across `s = 0`), `computeEchoPatina` (`[0, 1]` over `72` sim-hours), `queryNearby` (cloned non-aliasing records sorted deterministically by ascending `distanceM` then `id`), atomic `importSnapshot` (rejects corrupt/over-cap/wrong-ring/overflowing-seq payloads without mutating live state), and `replayEchoStoneOps` (overflow-safe deterministic sort with `emitObs = false` zero telemetry pollution). Zero `Date.now()` / wall-clock calls.
   - [`state.ts`](../../packages/sim/src/echo-stones/state.ts): Implemented per-world `WeakMap` runtime with ring-switch isolation, `echoStonesEnabled`, `placeWorldEchoStone`, `removeWorldEchoStone`, `listWorldEchoStones`, `queryNearbyWorldEchoStones`, `exportWorldEchoStoneSnapshot`, `importWorldEchoStoneSnapshot`, `setWorldEchoStoneSpawnAnchor`, `setWorldEchoStonesFeatureSource`, and O(1) zero-allocation `stepEchoStones`.
   - [`system.ts`](../../packages/sim/src/echo-stones/system.ts): Auto-discovered sim system (`name: 'echo-stones'`, `order: 222`, strictly after `cairns` `215`, `artifacts` `216`, and `markings` `218`).
   - [`echo-stones.test.ts`](../../packages/sim/src/echo-stones/echo-stones.test.ts): Authored TDD unit & budget tests first (verified red before implementation, then green).
2. **Additive public exports:**
   - Updated [`packages/sim/src/index.ts`](../../packages/sim/src/index.ts) strictly additively with `@arcward/sim` `echo-stones` exports (`0` edits to `packages/core`, `pnpm-lock.yaml`, `packages/audio/**`, or other sim modules).

## Measurements & Verification

- **TDD red check:** `pnpm --filter @arcward/sim exec vitest run --project node src/echo-stones/echo-stones.test.ts` failed prior to implementation (`Cannot find module './log.ts'`).
- **Lint (`biome`):** `pnpm -s biome check packages/sim/` -> `Checked 100 files`, `0` errors / `0` fixes needed.
- **Repo checks (`tools/check`):** `node tools/check/src/cli.ts` -> `repo checks passed: layers, imports, determinism, task files, wgsl`.
- **Typecheck (`turbo`):** `pnpm -s turbo run typecheck --affected` (`@arcward/sim`, `@arcward/web`) -> `2 successful, 2 total`.
- **Unit & Budget Tests (`@arcward/sim`):**
  - `pnpm --filter @arcward/sim exec vitest run --project node src/echo-stones/echo-stones.test.ts`: **`1 passed (1)`** file, **`8 passed (8)`** tests.
  - Isolated CPU measurements (`10,000` ticks after warmup):
    - `echo-stones idle stepEchoStones`: **`0.026 us/tick`** (real budget `< 5 us/tick`, 10x CI guard `50 us/tick`)
    - `echo-stones active(24) stepEchoStones`: **`0.030 us/tick`** (real budget `< 50 us/tick`, 10x CI guard `500 us/tick`)
  - Full package Node run `pnpm --filter @arcward/sim exec vitest run --project node`: **`25 passed | 1 skipped (26)`** files, **`216 passed | 1 skipped (217)`** tests (`src/water/capture.test.ts` is the pre-existing skip).
