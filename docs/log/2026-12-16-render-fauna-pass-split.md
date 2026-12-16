# Task log: `#7031` — Modularize `packages/render/src/fauna/pass.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7031` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-fauna-pass-split-7031` (`origin/main@09df04947` merged)

## Summary

Split the monolithic `packages/render/src/fauna/pass.ts` (923 LOC) into a strictly acyclic three-module layout with zero `performance.now()` calls, zero per-frame allocations, and bit-for-bit identical f32 and f16 WGSL shader outputs, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-923` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/fauna/pass-shared.ts` | Shared constants, f32/f16 WGSL builders, WebGPU bitflag/dispose helpers, option/override types, frustum & batch pack helpers, frame uniform/instance dirty sync | 280 |
| `packages/render/src/fauna/pass-resources.ts` | GPU resource initialization & pipeline fallback compilation, override/skin upload helpers, modular atlas sync state, draw emission & teardown | 428 |
| `packages/render/src/fauna/pass.ts` | `FaunaPass` facade, lifecycle (`init`, `destroy`), `prepass` & coalesced/standalone `encode`, `#prepare`/`#draw`, factory & re-exports | 597 |
| `packages/render/src/fauna/pass-split.test.ts` | Node parity & invariant locks (<= 600 LOC, 0 `performance.now()`, acyclic DAG, export/method parity, WGSL SHA-256 locks) | 101 |

## Invariants preserved

- **WGSL SHA-256 parity:**
  - `FAUNA_SHADER_WGSL`: `4b687c134ac398d738a8ae63e29c438af4a027696984c68f95be9400a8c01f54`
  - `FAUNA_SHADER_F16_WGSL`: `50a98d8a2e56a5e380db6339874e100414605ab8453a162dcb77788e215996a3`
- **Public API parity:** All exports (`FaunaPass`, default factory, `flag`, `buildFaunaShaderWgsl`, `FAUNA_SHADER_WGSL`, `FAUNA_SHADER_F16_WGSL`, `FAUNA_CONTACT_SHADOW_DIST_M`, `FAUNA_CONTACT_SHADOW_PLANS`, `FaunaPassOptions`, `FaunaPlanOverrideMesh`) preserved unchanged from `packages/render/src/fauna/pass.ts`.
- **Render pass discipline:** Standalone `beginRenderPass` paired directly with `applySharedColorViewport`, prepass depth-equal coalescing semantics, and zero per-frame allocations preserved cleanly.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/fauna/pass*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/fauna/ src/device/pipeline-constants.test.ts` — 9 files, 52 tests passed (`3.83s`)
- `env -u CI pnpm check --strict --browser=none` — passed on `c2d74be6c` in `50 s` (10/10 tasks, 24/24 repo checks, `bundle-budget`)

### Stage-2 (Chromium / Apple Metal-3 WebGPU, merged `origin/main@09df04947`)

- `env -u CI pnpm check` — passed on `95d106978` in `115 s` (`@arcward/render:test:browser`: `181 passed | 1 skipped` of `182` files, `566 passed | 1 skipped` of `567` tests in `49.80s`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` — `17 passed (17)` in `31.88s` across all 7 `apple · metal-3` visual reference views:
  - `ref-first-light`: `0.02% changed (14/57600 px, mean delta=0.18, apple · metal-3)`
  - `ref-from-the-ridge`: `1.24% changed (717/57600 px, mean delta=0.67, apple · metal-3)`
  - `ref-high-day`: `0.83% changed (476/57600 px, mean delta=3.37, apple · metal-3)`
  - `ref-into-the-ground`: `0.03% changed (15/57600 px, mean delta=3.48, apple · metal-3)`
  - `ref-into-the-star`: `0.17% changed (100/57600 px, mean delta=0.26, apple · metal-3)`
  - `ref-long-dusk`: `0.04% changed (23/57600 px, mean delta=0.18, apple · metal-3)`
  - `ref-under-the-plate`: `0.21% changed (120/57600 px, mean delta=0.86, apple · metal-3)`
- Final log commit check: `env -u CI pnpm check` re-run on exact PR head after committing this log update (`CHROMIUM=0`).
