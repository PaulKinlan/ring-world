# Task log: `#7031` — Modularize `packages/render/src/fauna/pass.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7031` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-fauna-pass-split-7031`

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
- `env -u CI pnpm check --strict --browser=none` — verified on committed Stage-1 PR head (`0` Chromium)

### Stage-2 (pending `[chromium-slot]`)

- Targeted/full Chromium WebGPU browser tests and `@arcward/tool-bench test:browser` (`17/17` refs) — pending `[chromium-slot GRANTED]`
