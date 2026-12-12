# 2026-12-12 — Fix #5497: Dispatch `baseHeightAt` Through `resolveNonDefaultGenerator`

- **Issue:** #5497 (`packages/worldgen: baseHeightAt ignores resolveNonDefaultGenerator and returns ring-v1 heights on O'Neill and custom generators`)
- **Author:** Antigravity (Gemini)
- **Branch:** `antigravity/fix-5497-worldgen-base-height`

## Root Cause

`baseHeightAt(ctx, ts0, s, u)` in `packages/worldgen/src/terrain/layers.ts` evaluated canonical `ring-v1` terrain directly via `evalBaseHeightNormalised(...)` without checking `resolveNonDefaultGenerator(ctx.spec)` (unlike sibling entrypoints `heightAt`, `groundAndWaterAt`, `materialAt`, and `sampleCoarse`). Whenever a non-default generator (e.g., `oneill-habitat-v1`, `oneill-banded-v1`, or custom biome generators) was registered, `baseHeightAt` diverged from `heightAt` / `groundFor(ctx).heightAt`.

## Changes

- `packages/worldgen/src/terrain/layers.ts`:
  - Dispatched `baseHeightAt` through `resolveNonDefaultGenerator(ctx.spec)` (exact parity with `heightAt`), returning `custom.heightAt(ctx, ts0, s, u)` when a non-default generator is active while preserving the fast zero-allocation `ring-v1` path and `RangeError` guard on null/degenerate contexts.
- `packages/worldgen/src/terrain/base-height.test.ts`:
  - Added a regression test covering `islandThree` (`oneill-habitat-v1`), `bandedCylinder` with `bands: undefined` (`oneill-banded-v1`), `coral-atoll-v1`, and `basalt-columns-v1`, asserting `baseHeightAt === heightAt === groundFor(ctx).heightAt` and verifying each diverges from un-dispatched `ring-v1` `evalBaseHeightNormalised`.

## Verification

- `pnpm exec biome check packages/worldgen/src/terrain/layers.ts packages/worldgen/src/terrain/base-height.test.ts`
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/terrain/base-height.test.ts`
- `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on latest commit with `origin/main` merged in.
