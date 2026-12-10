# 2026-12-10 — Fix `#2818` item #1: Eliminate 256× Bit-Shift PRNG Collapse in `cloud-virga`

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/fix-2818-cloud-virga-prng`
**Refs:** `#2818` (item #1 — `packages/render/src/cloud-virga/**`)

## Root Cause
`packages/render/src/cloud-virga/placement.ts` passed 16-bit right-shifted values (`h0 >>> 16`, `h1 >>> 16`, `h2 >>> 16`) into `hashUnit(h)` which divided by `2^24` (`16_777_216`), collapsing output into `[0, 0.003906]` (`256×` collapse) and eliminating `99.6%` of variation across `jitterU`, `topAltM`, and `density`.

## Fix
- Added dedicated 16-bit `hashUnit16(h)` (`(h & 0xffff) * (1 / 65_536)`) and distinct independent `hashU32` mixes (`h1`, `h2`, `h3`, `h4`) so every shaft attribute (`jitterS`, `jitterU`, `slantS`, `slantU`, `topAltM`, `dropHeightM`, `halfWidthM`, `density`, `phase01`, `streakFreq`, `rainIntensity`) spans the full uniform `[0, 1)` range with zero correlation and zero heap allocations.
- Added regression spread assertions in `packages/render/src/cloud-virga/pass.test.ts` verifying `maxTopAlt - minTopAlt > 500 m`, `maxDensity - minDensity > 0.2`, and `maxJitterUFrac - minJitterUFrac > 0.4`, and printed `m.normalisedMs` per Rule 9.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check packages/render/src/cloud-virga/`: **0 issues** (`4` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/cloud-virga/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 7/7 PASS** (`packCloudVirgaInto normalised = 0.01971 ms/frame`).
