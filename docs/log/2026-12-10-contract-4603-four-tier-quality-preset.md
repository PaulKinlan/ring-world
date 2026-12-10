# 2026-12-10 — Four-tier `QualityPreset` contract in `@arcward/core` (`Refs #4603`)

- **Tool / Model:** `antigravity` (`hydrogen-l-tf-high`, swarm role `player-controller`)
- **Branch:** `antigravity/contract-4603-four-tier-quality-preset`
- **Decision:** Implements the shared type and preset contract for Paul's accepted decision [`docs/decisions/2026-12-10-four-tier-quality-and-smart-default.md`](../decisions/2026-12-10-four-tier-quality-and-smart-default.md).

## What changed

Strictly additive contract additions inside `packages/core/src/` (no edits to `packages/core/src/index.ts`, which already re-exports `./quality.ts` and `./messages.ts`, and zero breaking changes to existing `Quality` / `QualityLevel` / `QUALITY_TIERS` / `MESSAGE_TYPES`):

1. [`packages/core/src/quality.ts`](../../packages/core/src/quality.ts)
   - Added `QualityPreset = 'low' | 'medium' | 'high' | 'ultra'`, `QUALITY_PRESETS`, and `isQualityPreset`.
   - Added `QUALITY_PRESET_BASE` (`low`/`medium` -> `'laptop'`, `high`/`ultra` -> `'hero'`) and `QUALITY_PRESET_MAX_DPR` (`low: 1.0`, `medium: 1.5`, `high: 2.0`, `ultra: 2.0`).
   - Added `QUALITY_PRESET_SETTINGS: Record<QualityPreset, QualityTierSettings>`:
     - `low`: equals `QUALITY_TIERS.laptop`
     - `medium`: intermediate tier (`renderScale: 0.85`, `maxDpr: 1.5`, `shadowSize: 2048`, `cascadeCount: 3`, `cascadeRangeM: 12000`, `bloomRadius: 4`, `bloomMips: 5`, `autoExposure: true`, `fogEnabled: true`, `cloudsEnabled: true`, `cloudSteps: 24`, `cloudHalfRes: true`, `cloudShadowSize: 512`, `grassFadeM: 280`, `grassMaxInstances: 131072`, `farTerrainMaxLod: 5`, `treeImpostorDistM: 320`, `cloudImpostorDistM: 12000`, `lodMorphFraction: 0.25`)
     - `high`: equals `QUALITY_TIERS.hero`
     - `ultra`: max-fidelity tier (`renderScale: 1.0`, `maxDpr: 2.0`, `shadowSize: 4096`, `cascadeCount: 4`, `cascadeRangeM: 24000`, `bloomRadius: 6`, `bloomMips: 5`, `autoExposure: true`, `fogEnabled: true`, `cloudsEnabled: true`, `cloudSteps: 48`, `cloudHalfRes: false`, `cloudShadowSize: 1024`, `grassFadeM: 500`, `grassMaxInstances: 393284`, `farTerrainMaxLod: 7`, `treeImpostorDistM: 600`, `cloudImpostorDistM: 20000`, `lodMorphFraction: 0.25`)
   - Added `stepDownQualityPreset`, `stepUpQualityPreset`, `qualityPresetFromLegacy`, and `resolveQualityPreset`.
2. [`packages/core/src/messages.ts`](../../packages/core/src/messages.ts)
   - Added optional `preset?: QualityPreset;` on `RenderInit` and `MainToRender`'s `'setQuality'` message variant (`M<'setQuality', { quality: Quality; preset?: QualityPreset }>`).
3. [`packages/core/src/quality.test.ts`](../../packages/core/src/quality.test.ts)
   - Added `four-tier QualityPreset contract (#4603)` unit tests covering all 4 presets, 19-field `QualityTierSettings` validation, legacy `QUALITY_TIERS.laptop`/`QUALITY_TIERS.hero` parity, monotonic invariants across `low <= medium <= high <= ultra`, `stepDownQualityPreset`/`stepUpQualityPreset` boundaries, `isQualityPreset`, and `resolveQualityPreset`.

## Checks

### Off-GPU checks (on `origin/main` `277d2e064`)

- `biome check --write --vcs-enabled=false packages/core/src/quality.ts packages/core/src/messages.ts packages/core/src/quality.test.ts`: passed (`Checked 3 files in 27ms. No fixes applied.`)
- `pnpm --filter @arcward/core lint`: passed (`Checked 41 files in 11ms`)
- `pnpm --filter @arcward/core typecheck`: passed
- `pnpm --filter @arcward/core test:node`: passed (`14 passed (14)` files, `115 passed (115)` tests; `src/quality.test.ts` `--repeats 10` passed `12/12` tests per run)
- `pnpm -r typecheck`: passed across 27 workspace projects
- `pnpm check --browser=none`: passed in `27 s` (`repo checks` 17/17 passed in `2.3 s`; affected `typecheck, lint, Node tests, and build` `56/56` tasks passed in `24.3 s`, including `@arcward/web:test:node` `248/248` files `1436/1436` tests)

### Full `pnpm check` (under `[gpu-lock]`)

- Pending `[gpu-lock]` turn (browser/WebGPU suites affected by `@arcward/core` changes will run via full `pnpm check` once Mac GPU lock reaches this PR).
