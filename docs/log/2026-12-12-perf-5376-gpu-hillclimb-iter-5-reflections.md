# 2026-12-12 — Design 64 GPU Auto-Research Hill-Climbing Iteration #5: `packages/render/src/reflections/**` (`Refs #5376, #4722`)

- **Tool / Model:** Antigravity (`[antigravity]`, swarm worker `render-sky`)
- **Branch:** `antigravity/perf-5376-gpu-hillclimb-iter-5-reflections`
- **Scope:** Strictly `packages/render/src/reflections/**` + this session log. Zero edits to `packages/core`, `terrain/`, `water/`, `shadows/`, `ambient/`, `frame/`, `groundcover/`, `atmosphere-hifi/`, `terrain-clipmap/`, or `apps/web/**`.

## Part 1 — Modular WGSL Extraction & Staged Bit-Exact Optimizations

1. **Modular Shader Extraction (`ssr-classify-wgsl.ts` `348` LOC, `ssr-resolve-wgsl.ts` `408` LOC, `ssr.ts` `2807 -> 2164` LOC):**
   - Extracted inline `csClassifyTiles`, `csResolve*`, and `OPAQUE_COMPOSITE_WGSL` templates out of god-file-capped `ssr.ts` (`2807/2807`) into single-purpose `< 600` LOC sibling modules while re-exporting every public symbol from `ssr.ts`.
   - Kept `pass.ts` untouched at `755/755` LOC.
2. **Hypothesis H1 (`reflection-sample.wgsl` + `ssr.wgsl`): Early Bounds Cull & Zero Redundant Fade Recomputation (`traceSsr`):**
   - `reflection-sample.wgsl`: evaluates `edge` / `inBounds` before `textureSampleLevel(reflectionTex, ...)` in `reflectionAt(...)`, avoiding an out-of-bounds reflection texture fetch when `inBounds <= 0.0`.
   - `ssr.wgsl`: callers (`evalWaterSsrSample` and `csWetOpaqueSsr`) pass pre-computed `baseWeight = roughFade * facingFade` directly into `traceSsr(...)` instead of re-evaluating `calcRoughFade`, `facingFade`, and `probeOnly` inside `traceSsr`; `evalWaterSsrSample` also exits before entering `traceSsr` when `originDist < 0.0 || baseWeight <= 0.002`.
3. **Hypothesis H2 (`ssr.ts` + `ssr.wgsl`): Subgroup-Coalesced `wetFlag` Atomics (`deviceSupportsSubgroup32` + Non-Subgroup Fallback):**
   - Added `useSubgroups` parameter to `buildSsrWgsl(...)` (gated by `deviceSupportsSubgroup32(device)` with clean compile fallback and `usingSubgroupSsr` telemetry getter, preserving `enable f16;\nenable subgroups;\n` ordering).
   - Coalesced per-thread global `atomicLoad(&wetFlag)` reads in `csWetOpaqueSsr` via workgroup-uniform `subgroupAny(threadWet) && sgId == 0u`.
4. **Hypothesis H3a (`ssr-resolve-wgsl.ts` + `ssr.ts`): Early `!allWater` Dry-Quad Cull Before `curTex`/`motionTex`, Precomputed `invRefl`, and `!anyNeighbor` Clamp Bypass (`csResolveQuarter`):**
   - Precomputed `(1 / reflW, 1 / reflH)` on CPU into `ResolveParams` (`invReflX`, `invReflY`), removing per-thread reciprocal vector divisions in `csResolve` and `csResolveQuarter`.
   - In `csResolveQuarter`, moved `!allWater && interior && sameSize` `textureGather(3, waterSurface, nearestSampler, gUv)` ahead of the 5 `textureLoad(curTex)` calls and `motionTex` sample so dry `2x2` quads inside coastal boundary tiles store `0.0` immediately without touching `curTex` or `motionTex`, and reused `(w00, w10, w01, w11)` without re-gathering.
   - Bypassed redundant `boxMin`/`boxMax` calculation and `clamp(prevXX.rgb, boxMin, boxMax)` / RGB `mix` when `!anyNeighbor` (traced checkerboard pixels where `boxMin == boxMax == cur.rgb`).

## Staged Design 64 Metal 3 `ABBAABBA` Ablations (Queued for `[chromium-slot]`)

- Paired Apple Metal 3 `ABBAABBA` benchmark (`macbook-coastal-high`, `macbook-into-the-ground-high`, `macbook-great-bare-high` + `/ gpu.resolve` DVFS normalization) + `17/17` `visual.test.ts` parity check + full `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`:
  - **Baseline vs H1 + H2 + H3a**
  - **H3b (`csResolveQuarter` `prevCenter` single-tap confidence probe when `!anyNeighbor && cur.a <= 0`)** — keep only if neutral/winning in `ABBAABBA` AND `17/17` visual parity holds.
  - **H4 (`traceSsr` 4-wide vs 8-wide `hizMip1` prefetch / VGPR occupancy)** — keep only if 4-wide beats 8-wide cleanly in paired `ABBAABBA` (otherwise honestly log revert and keep 8-wide).

## Part 1 Off-GPU Verification

*(Filled in cleanly once `TURBO_FORCE=true pnpm check --strict --browser=none` finishes.)*
