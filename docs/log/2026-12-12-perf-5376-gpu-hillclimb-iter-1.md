# 2026-12-12 — Auto-Research GPU Hill-Climbing Iteration #1 (`#5376`, `#4722`)

**Author:** `antigravity` (`render-terrain`)  
**Branch:** `antigravity/perf-5376-gpu-hillclimb-iter-1`  
**Owner scope:** `packages/render/src/terrain/**` (`gpu.terrain` fragment shader & pipeline specialization)

---

## 1. Objective & Design 64 Protocol

Per [docs/design/64-perf-dashboard-and-hill-climbing.md](../design/64-perf-dashboard-and-hill-climbing.md) and `#5376`, this work runs the first Track B GPU fragment-pass hill-climbing loop targeting Metal 3 `gpu.terrain` (`2.609–2.935 ms` baseline on `macbook-coastal-high` / `macbook-into-the-ground-high`, `#4722`):

1. Propose single-focus, physically faithful optimizations inside `packages/render/src/terrain/**`.
2. Measure candidate vs `origin/main` baseline using interleaved **`ABBAABBA`** paired runs under dedicated GPU ownership (`--enable-dawn-features=disable_timestamp_query_quantization`), evaluated via `evaluateHillClimbGate` (`candidate.q3 < baseline.q1`, raw + `gpu.resolve` DVFS-normalized ratio).
3. Verify `< 1e-3` / `17/17` visual parity in `@arcward/tool-bench:test:browser` (`visual.test.ts`).
4. Log **every** tried hypothesis (`keep` vs `revert-*`).

---

## 2. Iteration-1 Hypotheses (Initial Staging — Awaiting `[gpu-lock]` / `[chromium-slot]`)

### `H1` — Single-Layer Surface Fast Path in `TER_MAX_2_LAYERS` (`terrain-material.wgsl`)

- **Problem:** In `evaluateTerrainSurfaceGrad`, when `TER_MAX_2_LAYERS` is active (`const max2 = true` on all `color` pipelines), pixels where secondary blend weight `bB <= 1e-5` (or `vB <= 0.025`) still executed `surfaceSamplePlanarTap(idB, posB, ...)`, `surfaceLayerStats(idB)`, `surfaceLayerTint(...)`, `heightBlend(...)` (`scA`/`scB`/`rSum` divisions), and `surfaceSafeNormalizeH(...)` before discarding slot B.
- **Change (`packages/render/src/terrain/terrain-material.wgsl`):** Moved `idB`/`posB` inside the multi-layer `else` branch and short-circuited `if (bB <= 1e-5)` straight to `colA`, `rAVal`, and `tapA.normal` (with inline `surfaceLayerStats(idB)` fallback when `bB > 1e-5 && vB <= 0.025`). Bit-equivalent on `bB <= 1e-5` pixels (`w1 = 0`).

### `H2` — Mid-Field Shadow Specialization (`TER_HAS_NEAR_SHADOW` in `pass.ts`)

- **Problem:** All surface `color` pipelines (`BUCKET_PRE_NEAR_*` `< 164 m`, `BUCKET_RING_NEAR_*` `[164, 228) m`, and `BUCKET_MID_*` `[228, 374) m`) shared `TERRAIN_LIT_COLOR_HOOKED`, compiling `shadowAt` (contact-shadow world-to-clip matrix multiply + raymarch `shadowContactAt` + 4-gather PCF `shadowCascadeSample` cascade 0) into mid-field buckets (`>= 164 m`) even though cascade 0 ends below `45 m` and `shadowContactAt` cutoff is `45 m` (`packages/render/src/shadows/shadow-sample.wgsl`).
- **Change (`packages/render/src/terrain/pass.ts`):** Added `override TER_HAS_NEAR_SHADOW: bool = true;` to `TERRAIN_SURFACE_HELPERS_WGSL` and branched `TERRAIN_LIT_COLOR_HOOKED` cleanly (`if (TER_HAS_NEAR_SHADOW) { shadow = tf(shadowAt(...)); } else { shadow = tf(shadowAtFar(...)); }`). Wired `TER_HAS_NEAR_SHADOW: 1` for `BUCKET_PRE_NEAR_*` (`nearBaseKey`) and `0` for `BUCKET_RING_NEAR_*` and `BUCKET_MID_*` (`eqBaseKey` / `midBaseKey`). Zero visual delta (`shadowContactAt` & cascade 0 are always skipped past `45 m`), reducing compiled WGSL/Metal register pressure & branch divergence across `164–374 m` pixels.

---

## 3. Off-GPU Verification (`H1 + H2`, Pre-GPU Baseline)

- `pnpm exec biome check --write packages/render/src/terrain/` — 49 files checked, 0 errors/warnings.
- `pnpm --filter @arcward/render exec vitest run --project node src/terrain/ src/device/pipeline-constants.test.ts` — **14/14 files, 118/118 tests PASS** (`2.01 s`), including new `TER_HAS_NEAR_SHADOW` & `bB <= 1e-5` parity tests in `pass-lifecycle.test.ts`.
- `pnpm --filter @arcward/render typecheck` — PASS.
- `node --experimental-strip-types tools/check/src/cli.ts --browser=none` — **PASS** (`20/20` ratchets).
- `TURBO_FORCE=true pnpm check --strict --browser=none` — pending right after initial commit.
- `ABBAABBA` Metal 3 GPU benchmark + `17/17` visual parity — queued on `[gpu-lock]` / `[chromium-slot]`.
