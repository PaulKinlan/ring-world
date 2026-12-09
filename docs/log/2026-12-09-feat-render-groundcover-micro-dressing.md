# 2026-12-09 — Biome-Aware Near-Field (`< 25 m`) Groundcover Micro-Dressing (`packages/render/src/groundcover/`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
**Branch:** `antigravity/feat-render-groundcover-micro-dressing`
**Task:** Concept Sweep Lens 2 #3 (`#2821` — footsteps-level walking realism in `packages/render/src/groundcover/`)

## What Was Changed (6 files strictly inside `packages/render/src/groundcover/` + log)

1. **`packages/render/src/groundcover/scatter.wgsl`:**
   - Added biome-aware near-field (`< 25 m`, `MICRO_MAX_RANGE_M = 25.0`) micro-dressing packed directly into the existing `outClumps` (`ClumpInstance.packed.w` free bits `24..31` carrying `MICRO_KIND_GRASS = 0u`, `MICRO_KIND_REED = 1u`, `MICRO_KIND_LITTER = 2u`, `MICRO_KIND_POLLEN = 3u`) and `outRocks` indirect streams — **zero extra GPU passes, zero extra draw calls, zero distant (`>= 25 m`) changes or RNG perturbation**:
     - **Shoreline reeds & sedge clusters (`MICRO_KIND_REED`):** tall slender arching stalks (`0.42..1.06 m`) with wet-muddy stems and sunlit seed-plume tips along wet/sand banks (`0.04..3.2 m` above water, `< 25 m`).
     - **Water-worn shoreline pebbles (`isShorePebble`):** flattened damp beach/river pebbles (`0.065..0.21 m`, `flattenZ = 0.24..0.42`) along wet sand banks (`< 25 m`).
     - **Mossy forest-floor stones (`isMossyStone`):** grounded fieldstones (`0.09..0.29 m`) with velvety emerald-olive moss caps (`dustStrength = 0.76..0.94`) under grass/wooded ground (`< 25 m`).
     - **Fallen forest-floor botanical litter & moss tufts (`MICRO_KIND_LITTER`):** low ground-hugging rosettes of fallen amber/russet leaves and damp moss fronds (`0.032..0.085 m`, broad `0.036..0.060 m` leaf profile) on grass/wooded slopes (`< 25 m`).
     - **Subtle floating sunlit pollen/spore flecks (`MICRO_KIND_POLLEN`):** sparse hovering warm golden-cream motes (`1.2..22 m`, `0.45..2.05 m` AGL), strictly gated to warm sunlit daylight (`sunVis > 0.15 && frame.sunDir.z > 0.08`) over grass/sand.
2. **`packages/render/src/groundcover/groundcover.wgsl` & `packages/render/src/groundcover/pass.ts`:**
   - Branch-coherent per-`microKind` vertex shaping shared bit-for-bit across `vs` and `vsPrepass` (`@invariant pos` preserving `depthCompare: 'equal'` parity with Prepass, plus TAA `prevCamRelPos` drift tracking for pollen).
   - Negative `ao` channel encodes sunlit pollen shimmer without adding any vertex output interpolator; pollen fragment shading is gated strictly by `sunVis` and `shadowAt` with warm forward Mie backscatter.
   - Added `reducedMotion?: boolean` option + `get reducedMotion()` / `setReducedMotion(reduced: boolean)` on `GroundCoverPass`, packing `motionScale` (`windOrigin.z`) and wrapped `microTimeS` (`windOrigin.w`) so blade sway and floating pollen drift freeze to `0` pixels under `reducedMotion` while staying bit-identical across floating-origin rebases.
3. **`packages/render/src/groundcover/rock.wgsl`:**
   - Added near-field (`< 25 m`, `nearDetail = 1.0 - smoothstep(14.0, 25.0, distM)`) velvety moss cushion mottling on mossy forest stones (`dustStrength > 0.62`, branch-guarded for zero distant ALU cost) and subtle wet shoreline pebble sheen (`dustStrength < 0.14`).
4. **`packages/render/src/groundcover/pass.test.ts` & `packages/render/src/groundcover/pass.browser.test.ts`:**
   - Added Node unit test verifying all near-field micro-dressing WGSL invariants & `reducedMotion` uniform freezing.
   - Added real Apple Metal 3 WebGPU browser test verifying shoreline reeds/pebbles (with Prepass `depthCompare: 'equal'` parity), forest-floor botanical litter + mossy stones + sunlit pollen, `0`-pixel `reducedMotion` freeze across time & wind, and `1080p high` GPU timing.

## Measurements & Verification (Apple Metal 3 Hardware GPU)

- `biome check packages/render/src/groundcover/`: PASS (`13` files, `0` issues)
- `tsc --noEmit -p packages/render/tsconfig.json`: PASS (`0` errors)
- `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `wgsl`, `content-manifest`)
- `@arcward/render` Node Vitest `src/groundcover/`: **4/4 files, 26/26 tests PASS**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/groundcover/pass.browser.test.ts`: **1/1 file, 10/10 tests PASS** (`0` GPU validation errors):
  - `groundcover-128x72.json` deterministic golden frame: PASS (`< 1.5%` diff)
  - Shoreline bank (`high`, `h = 0.7 m` sand): `4,999` clumps (reeds + pollen), `198` pebbles, `983` diff px vs bare sand, Prepass `depthCompare: 'equal'` parity `<= 4` px
  - Forest floor (`high`, `h = 25 m` grass, base grass suppressed): `78` litter+pollen clumps, `234` mossy stones, `1,541` diff px vs bare grass, `reducedMotion` freeze = `0` diff px across `+6.5 s` & wind shift
  - Real Apple Metal 3 `1080p high` `gpu.groundcover` (`obs.hist('gpu.groundcover')`): **`p50 = 0.3460 ms`** (`< 0.35 ms` budget)
