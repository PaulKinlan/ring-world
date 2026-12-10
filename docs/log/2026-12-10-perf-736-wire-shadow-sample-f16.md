# Log: Wire `shadowAtWgsl(group, useF16)` Across Major Lit Passes (`Refs #736`)

- **Tool / Agent:** `[antigravity gemini-4-neon-high]` (`light`)
- **Date:** `2026-12-10`
- **Branch:** `antigravity/perf-736-wire-shadow-sample-f16`
- **Scope (`6` files, strictly disjoint from all open PRs):**
  - `packages/render/src/terrain/pass.ts`
  - `packages/render/src/trees/pass.ts`
  - `packages/render/src/groundcover/pass.ts`
  - `packages/render/src/building/pass.ts`
  - `packages/render/src/shadows/producers.test.ts`
  - `docs/log/2026-12-10-perf-736-wire-shadow-sample-f16.md`

## What Changed

1. **Wired `shadowAtWgsl(group, useF16)` across all major lit passes with `shader-f16` pipelines:**
   - `packages/render/src/terrain/pass.ts` (`buildTerrainShaderWgsl`): `shadowAtWgsl(1, useShaderF16)` so `TERRAIN_SHADER_F16_WGSL` uses `sh_f`/`sh_v2`/`sh_v4` (`f16`) while `TERRAIN_SHADER_WGSL` stays on `f32`.
   - `packages/render/src/trees/pass.ts` (`buildTreeMeshShaderWgsl`, `buildTreeImpostorShaderWgsl`): `shadowAtWgsl(2, useF16)` for both mesh and impostor `shader-f16` shaders with `f32` fallback preserved.
   - `packages/render/src/groundcover/pass.ts` (`buildGroundCoverShaderWgsl`, `buildGroundCoverRockShaderWgsl`): `shadowAtWgsl(1, useF16)` for grass and rock `shader-f16` shaders with `f32` fallback preserved.
   - `packages/render/src/building/pass.ts` (`buildBuildingShaderWgsl`): `shadowAtWgsl(1, useF16)` for modular building `shader-f16` shader with `f32` fallback preserved.
   - Left `packages/render/src/digging/pass.ts` (uses neutral stub `shadow-at.wgsl`) and `packages/render/src/water/pass.ts` (does not call `shadowAtWgsl`) untouched.

2. **Tests (`packages/render/src/shadows/producers.test.ts`):**
   - Added verification across all `6` composed lit shader pairs (`terrain`, `trees-mesh`, `trees-impostor`, `groundcover`, `groundcover-rock`, `building`) confirming `F16` variants emit `enable f16;` + `alias sh_f = f16;` / `sh_v2` / `sh_v4` with exact bind-group bindings, and `F32` fallback variants omit `enable f16;` and keep `alias sh_f = f32;` / `sh_v4 = vec4<f32>;`.

## Checks & Measurements

- **Off-GPU checks:**
  - `pnpm exec biome check --write`: clean (`5` files, `0` warnings, `0` fixes).
  - `pnpm --filter @arcward/render run typecheck`: clean (`0` errors).
  - `--repeats 5` across `shadows/producers.test.ts`, `terrain/pass-lifecycle.test.ts`, `trees/lifecycle.test.ts`, `groundcover/pass.test.ts`, `building/building.test.ts`: passed (`5/5` files, `79/79` tests x5 in `1.75 s`).
  - `pnpm check --browser=none --no-shared-browser`: passed in `14 s` (`17/17` repo checks, `7/7` turbo tasks incl. `@arcward/render:lint`, `@arcward/render:test:node`, `@arcward/web:test:node` `264/264` `1505/1505`, `@arcward/web:build`).
- **On-GPU checks (`apple · metal-3`, `0` WebGPU/console errors):**
  - Targeted `--project chromium-isolated` across all 6 wired suites (`terrain/pass.browser.test.ts`, `trees/pass.browser.test.ts`, `groundcover/pass.browser.test.ts`, `building/pass.browser.test.ts`, `shadows/lit-wiring.browser.test.ts`, `shadows/pass.browser.test.ts`): **`6/6` files, `51/51` tests passed in `9.88 s`** (`terrain` `18/18` golden PASS, `trees` `12/12`, `groundcover` `11/11` `gpu.groundcover p50=1.4291 ms`, `building` `4/4` `f16=true frozenDiffBytes=0` `1440p hero p50=0.1050 ms`, `shadows/lit-wiring` `3/3`, `shadows/pass` `3/3`).
  - Full `pnpm check`: verified on the exact final commit after recording these results (see PR `#4704` check comment).
