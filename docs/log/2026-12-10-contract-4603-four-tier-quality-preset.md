# 2026-12-10 — Four-tier `QualityPreset` contract in `@arcward/core` (`Refs #4603`)

- **Tool / Model:** `antigravity` (`hydrogen-l-tf-high`, swarm role `player-controller`)
- **Branch:** `antigravity/contract-4603-four-tier-quality-preset`
- **Decision:** Implements the shared type and preset contract for Paul's accepted decision [`docs/decisions/2026-12-10-four-tier-quality-and-smart-default.md`](../decisions/2026-12-10-four-tier-quality-and-smart-default.md).

## What changed

Strictly additive contract additions inside `packages/core/src/` (no edits to `packages/core/src/index.ts`, which already re-exports `./quality.ts` and `./messages.ts`, and zero breaking changes to existing `Quality` / `QualityLevel` / `QUALITY_TIERS` / `MESSAGE_TYPES`):

1. [`packages/core/src/quality.ts`](../../packages/core/src/quality.ts)
   - Added `QualityPreset = 'low' | 'medium' | 'high' | 'ultra'`, `QUALITY_PRESETS`, and `isQualityPreset`.
   - Added `QUALITY_PRESET_BASE: Readonly<Record<QualityPreset, Quality>>` (`low` / `medium` -> `'low'`, `high` / `ultra` -> `'high'`) and `QUALITY_PRESET_MAX_DPR: Readonly<Record<QualityPreset, number>>` (`low: 1.5`, `medium: 1.5`, `high: 2`, `ultra: 2`).
   - Added `QUALITY_PRESET_SETTINGS: Readonly<Record<QualityPreset, Readonly<QualityTierSettings>>>`:
     - `low`: equals `QUALITY_TIERS.laptop`
     - `medium`: intermediate tier (`outputHeightPx: 1080`, `internalScaleMin: 0.65`, `internalScaleMax: 0.85`, `taa: true`, `aerialSlices: 24`, `lightShafts: true`, `cloudScale: 0.25`, `cloudSteps: 48`, `cloudLightSteps: 4`, `cloudHistoryFrames: 16`, `shadowCascades: 3`, `shadowMapSize: 1024`, `contactShadows: false`, `gtao: false`, `ssrOpaque: false`, `reflectionScale: 0.5`, `surfaceLayers: 3`, `surfaceDetailMapSize: 1024`, `plants: 'low'`)
     - `high`: equals `QUALITY_TIERS.hero`
     - `ultra`: max-fidelity tier (`outputHeightPx: 2160`, `internalScaleMin: 0.85`, `internalScaleMax: 1`, `taa: true`, `aerialSlices: 32`, `lightShafts: true`, `cloudScale: 0.35`, `cloudSteps: 128`, `cloudLightSteps: 6`, `cloudHistoryFrames: 12`, `shadowCascades: 4`, `shadowMapSize: 2048`, `contactShadows: true`, `gtao: true`, `ssrOpaque: true`, `reflectionScale: 1`, `surfaceLayers: 4`, `surfaceDetailMapSize: 2048`, `plants: 'high'`)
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

- Merged `origin/main` (`b87ab6c99` at `b37a2f5a5`, then `4c4a9c3e5`) and ran `pnpm install --frozen-lockfile --prefer-offline`.
- `pnpm check` on `b37a2f5a5`: `pnpm check passed on b37a2f5a5 in 7 s` (`repo checks` `17/17` passed in `2.1 s`; affected `typecheck, lint, Node tests, and build` `56/56` tasks passed in `4.5 s`: `@arcward/core:test:node` `14/14` `115/115`, `@arcward/ui:test:node` `62/62` `299/299`, `@arcward/render:test:node` `292/292` `2025/2025`, `@arcward/sim:test:node` `77 passed | 1 skipped (78)` / `603 passed | 1 skipped (604)`, `@arcward/web:test:node` `248/248` `1438/1438`, `@arcward/collector:test:node` `34/34` `278/278`, `@arcward/web:build`, `@arcward/collector:build`; `@arcward/core` has no browser test project so `pnpm check` skips `test:browser`). Note: an initial run on `b37a2f5a5` hit a pre-existing flake in `packages/render/src/frame/renderer.test.ts:706` (`#4575` `render.size` obs queue), which passed cleanly on `--no-cache` (`292/292` / `2025/2025`) and retry (`pnpm check`).
- Re-ran `pnpm check` after merging `4c4a9c3e5` and updating this log on the final commit (`0` `HEAD behind origin/main`).
