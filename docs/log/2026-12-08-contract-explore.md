# 2026-12-08 — Explore-loop contracts (`contract-explore`, #456)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/contract-explore-456` (from `origin/main` `967009b`)
- **Task spec:** `docs/tasks/contract-explore.md` (milestone M1.6, wave 5)
- **Closes:** #456
- **Downstream tasks affected:** `worldgen-notable-features` (#458), `app-atlas-store` (#460), `sim-atlas`, `app-sector-link-landing`, `ui-atlas-and-waypoints`
- **Feature flag:** No visible effect (additive Layer-0 types, constants, canonical key helper, message/job union members and budgets only), so no flag file is added.

## What changed

- Added `packages/core/src/explore.ts`:
  - `FeatureKind` (`'peak' | 'ridge' | 'canyon' | 'basin' | 'vista' | 'shore' | 'waterfall'`) and `FEATURE_KIND_IDS` (`peak: 0, ridge: 1, canyon: 2, basin: 3, vista: 4, shore: 5, waterfall: 6`, `as const satisfies Record<FeatureKind, number>`).
  - `Feature`, `SectorFeatures`, `FeatureRef`, `Waypoint`, `AtlasEntry`, `AtlasSnapshot`, and `ATLAS_VERSION = 1`.
  - `featureRefKey(ref)` returning the canonical `i/j/id` string (matching `tileKeyString` in `coords.ts`, normalizing `-0` to `0`, and throwing `RangeError` for non-safe-integers) plus `parseFeatureRefKey(key)` accepting strictly canonical decimal safe integers (including negative `j`) and returning `null` otherwise.
- Extended `packages/core/src/messages.ts` (strictly additive):
  - `SurveyResult.feature?: { ref: FeatureRef; kind: FeatureKind; nameSeed: number; discovered: boolean }`.
  - `MainToSim`: `loadAtlas` (`{ snapshot: AtlasSnapshot | null }`), `setWaypoint` (`{ pos: RingPos; label: string; feature?: FeatureRef }`), `clearWaypoint` (`{ id: number }`).
  - `SimToMain`: `discovery` (`{ entry: AtlasEntry }`), `atlas` (`{ snapshot: AtlasSnapshot }`).
  - `GenJob` / `GenResult` / `GenResultOf`: `genSectorFeatures` (`{ kind: 'genSectorFeatures'; ringKey: RingKey; i: number; j: number }`) paired with `sectorFeatures` (`{ kind: 'sectorFeatures'; data: SectorFeatures }`).
  - Registered `loadAtlas`, `setWaypoint`, `clearWaypoint`, `discovery`, and `atlas` in `MESSAGE_TYPES` for `isMessage()` (leaving `genSectorFeatures` / `sectorFeatures` out since job payloads ride inside transport's job envelope).
- Extended `packages/core/src/budgets.ts` (`BUDGETS`): `sectorFeaturesMs: 30` and `featureLookupUs: 20`.
- Re-exported `./explore.ts` from `packages/core/src/index.ts`.
- Added `packages/core/src/explore.test.ts` (9 tests covering `FEATURE_KIND_IDS` uniqueness/stability, `ATLAS_VERSION`, `featureRefKey` / `parseFeatureRefKey` round-trip including negative `j`, safe-integer bounds, and malformed/non-canonical rejections, `isMessage` coverage, `structuredClone(snapshot)`, optional `SurveyResult.feature`, `GenResultOf` pairings for new and existing jobs, and `BUDGETS`).

## Contract notes for `[claude planning]` and downstream mirrors

- `featureRefKey` uses `/` (`i/j/id`) for consistency with `tileKeyString` in `packages/core/src/coords.ts`.
- `loadAtlas` wraps `{ snapshot: AtlasSnapshot | null }` because `null` cannot be intersected onto the message envelope; `atlas` (`{ snapshot: AtlasSnapshot }`) and `discovery` (`{ entry: AtlasEntry }`) follow the same wrapped field convention.
- Existing exports are unchanged in shape.

## Verification

- `pnpm exec biome check --write packages/core/src` — pass (33 files checked in 33 ms; formatted 2 files).
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- `pnpm exec turbo run typecheck lint` — pass across all 25 workspace packages (`50/50` tasks successful in `3.621 s`).
- `pnpm --filter @arcward/core exec vitest run` — pass (`10/10` test files, `84/84` tests in `475 ms`, incl. `src/explore.test.ts` `9/9` in `5 ms`).
- Full affected workspace tests (`pnpm check --concurrency=3`, triggered across all `@arcward/core` dependents because Layer 0 changed) run in the Linux CI `check` workflow (kept off Mac GPU to avoid contention with active M1.5 render verification).
- Handed off to `[claude planning]` (labelled `contract`, plus `ready` once CI and review clear); not self-merged.
