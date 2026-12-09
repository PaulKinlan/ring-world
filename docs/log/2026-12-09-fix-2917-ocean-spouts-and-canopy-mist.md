# 2026-12-09 — Fix #2917 (`ocean-spouts` `f16` phase freeze & `canopy-mist` PRNG collapse / Rule-9 cap)

- **Tool / Model:** Antigravity (`gemini-flash-next`, agent `render-trees`)
- **Branch:** `antigravity/fix-2917-ocean-spouts-and-canopy-mist` (`Closes #2917`, branched from `origin/main` at `61cf406e`)
- **Owned Scope:** `packages/render/src/ocean-spouts/{ocean-spouts.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/canopy-mist/{placement.ts,pass.test.ts}`, and this log (`0` edits to `index.ts`, `public.ts`, `packages/core`, lockfile, or workflows).

## Fixes Implemented

1. **`ocean-spouts` (`#2848` Metal 3 `shader-f16` varying phase quantization):**
   - `packages/render/src/ocean-spouts/ocean-spouts.wgsl`: Moved `animPhase` out of `osvec4` (`vec4<f16>` when `shader-f16` is active) into its own dedicated `@location(3) animPhase: f32` varying, and reduced `rawPhase = t * 2.1 + phaseOff` modulo `10 * PI` (`31.41592653589793`, the exact LCM period of the `1.0`, `2.4`, and `1.8` trig terms in `fsOceanSpout`) in `f32` inside `vsOceanSpout`.
   - `packages/render/src/ocean-spouts/pass.ts`: Wrapped `safeTimeS` modulo `(200 * 10 * Math.PI) / 2.1` so `osParams.timing.x` stays bounded with zero phase discontinuity at wrap boundaries.
   - `packages/render/src/ocean-spouts/pass.test.ts`: Added WGSL `animPhase: f32` / `phasePeriod` assertions and a `timeS = 43_200` + `+1/60 s` regression test verifying smooth progression without quantization stall.

2. **`canopy-mist` (`#2867` `256x` PRNG bit-shift collapse & Rule-9 budget cap):**
   - `packages/render/src/canopy-mist/placement.ts`: Added full 32-bit Murmur3 `mixHashU32(h, salt)` and replaced all `hashUnit(hX >>> 4/8/16)` shifted draws (`jitterS`, `jitterU`, `hoverOffsetM`, `riseHeightM`, `windDriftU`, `density`, `phase01`, `curlFreq`) with distinct salted mixes across full 24-bit `[0, 1)` output.
   - `packages/render/src/canopy-mist/pass.test.ts`: Replaced the `200x` (`< 10 ms`) cap with the Rule-9 `10x` shared-CI cap (`< 0.5 ms` for the `0.05 ms` budget), logged measured `ms`/`normalisedMs`/`runnerFactor`, and added full `[0, 1)` range-span assertions across wispy cell attributes.

## Verification

- `pnpm exec biome check packages/render/src/ocean-spouts/ packages/render/src/canopy-mist/`: **PASS** (`8` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node src/ocean-spouts/ src/canopy-mist/`: **2/2 files, 10/10 tests PASS** (`[ocean-spouts] CPU warm pack: ms=0.0083 normalised=0.0083 (factor=1.00)`, `[canopy-mist] CPU warm pack: ms=0.0085 normalised=0.0085 (factor=1.00) < 0.5 ms`)
- `node tools/check/src/cli.ts`: **PASS** (all 16 checks)
- `pnpm --filter @arcward/web run build`: **PASS** (`1,688` modules in `2.89s`)
