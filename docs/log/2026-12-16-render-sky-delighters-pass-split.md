# Task log: `#7016` — Modularize `packages/render/src/sky-delighters/pass.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7016` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-sky-delighters-pass-split-7016` (`origin/main@d1515554e` merged)

## Summary

Split the monolithic `packages/render/src/sky-delighters/pass.ts` (973 LOC) into a strictly acyclic three-module layout with zero `performance.now()` calls, zero hot-path allocations, and bit-for-bit identical f32 and f16 WGSL shader outputs, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-973` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/sky-delighters/pass-shared.ts` | Shared constants, f32/f16 WGSL builders, pipeline target/depth-stencil descriptors, option/override types, bind-group layout helper, vector/input/slot helpers | 168 |
| `packages/render/src/sky-delighters/pass-pack.ts` | Zero-allocation culling, frustum cone projection, quad uniform packing, scissor & header packing | 338 |
| `packages/render/src/sky-delighters/pass.ts` | `SkyDelightersPass` facade, GPU lifecycle (`init`, `destroy`), standalone/shared render pass encoding, lazy pipeline specialization, factory & default export | 591 |
| `packages/render/src/sky-delighters/pass-split.test.ts` | Node parity & invariant locks (<= 600 LOC, 0 `performance.now()`, acyclic DAG, export/method parity, WGSL SHA-256 locks) | 113 |

## Invariants preserved

- **WGSL SHA-256 parity:**
  - `SKY_DELIGHTERS_SHADER_WGSL`: `57eb255edb538ca4fa2a4d7e1d0be03560f1870fa5733cf56784c2a51da69b00`
  - `SKY_DELIGHTERS_SHADER_F16_WGSL`: `671ab229aacfa0134987ed3b5ff5b575613d73ba38bdca24d022e53f239ac9db`
- **Public API parity:** All exports (`SkyDelightersPass`, `createSkyDelightersPass`, default factory, `flag`, `SKY_DELIGHTERS_PASS_ORDER`, `SKY_DELIGHTERS_HDR_CAP`, `buildSkyDelightersShaderWgsl`, `SKY_DELIGHTERS_SHADER_WGSL`, `SKY_DELIGHTERS_SHADER_F16_WGSL`, types) preserved unchanged from `packages/render/src/sky-delighters/pass.ts`.
- **Render pass discipline:** Standalone `beginRenderPass`, `applySharedColorViewport`, scissor restoration, and literal specialization `entryPoint`/`constants` remain directly in `pass.ts`.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/sky-delighters/pass*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/ src/sky/lifecycle.test.ts src/device/pipeline-constants.test.ts` — 6 files, 38 tests passed (`3.24s`)
- `node tools/check/src/cli.ts` — all 24 repo checks passed (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `wasm-bounds`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `content-manifest`, `test-hygiene`, `pr-quality-guards`, `flag-lifecycle`, `shared-browser-sync`, `no-model-names`, `ratchets`)
- `env -u CI pnpm check --strict --browser=none` — passed on `23fc23940` in `48 s` (10/10 tasks, 24/24 repo checks, `bundle-budget`)

### Stage-2 (Chromium / Apple Metal-3 WebGPU, merged `origin/main@d1515554e`)

- `env -u CI pnpm check` — passed on `69cf54c07` in `122 s` (`@arcward/render:test:browser` 181 passed | 1 skipped of 182 files, 566 passed | 1 skipped of 567 tests in `50.39s`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` — `17 passed (17)` in `31.69s` across all 7 `apple · metal-3` visual reference views:
  - `ref-first-light`: `0.02% changed (14/57600 px, mean delta=0.18, apple · metal-3)`
  - `ref-from-the-ridge`: `1.24% changed (717/57600 px, mean delta=0.67, apple · metal-3)`
  - `ref-high-day`: `0.63% changed (362/57600 px, mean delta=3.37, apple · metal-3)`
  - `ref-into-the-ground`: `0.07% changed (43/57600 px, mean delta=3.59, apple · metal-3)`
  - `ref-into-the-star`: `0.17% changed (100/57600 px, mean delta=0.26, apple · metal-3)`
  - `ref-long-dusk`: `0.04% changed (23/57600 px, mean delta=0.18, apple · metal-3)`
  - `ref-under-the-plate`: `0.26% changed (148/57600 px, mean delta=1.06, apple · metal-3)`
- Final log commit check: `env -u CI pnpm check` re-run on exact PR head after committing this log update (`CHROMIUM=0`).
