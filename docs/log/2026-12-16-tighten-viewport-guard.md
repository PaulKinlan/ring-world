# 2026-12-16: Fix `applySharedColorViewport()` else-branch scanning and ratchet `LEGACY_MISSING_VIEWPORT_PASSES` (#6847)

## Summary

Upgraded `BEGIN_RENDER_PASS_RE` hygiene scanning in `tools/check/src/pr-quality-guards.ts` to resolve `if` / `else` shared-pass branches cleanly while still bounding each scan to its own pass lifecycle (clamping at `.end(` / sibling sequential `beginRenderPass(` and excluding skipped sibling `else` blocks), and ratcheted `LEGACY_MISSING_VIEWPORT_PASSES` from `22` files (`26` blocks) down to `4` files (`7` blocks): `atmosphere` (`2`), `avatars` (`1`, `#runStandalonePass` callback delegation), `prepass` (`3`), and `world-markings` (`1`, `#recordDraw` helper delegation) (`Refs #5374`, `Closes #6847`).

## Changes

- `tools/check/src/pr-quality-guards.ts` (`937` LOC): replaced `findEnclosingBlockEnd` with branch-aware `hasPairedViewportCall` (`isBranchBlockBrace`, `findElseChainEnd`, `passHasViewportBeforeBoundary`), removed `debug`, `shader-debug`, `water` (`2 -> 0`), and all `15` other scene passes from `LEGACY_MISSING_VIEWPORT_PASSES` (`22 -> 4` files, `26 -> 7` blocks), and consolidated CSS selector break scanning so total file LOC tightened from `941` to `937`.
- `tools/check/src/ratchets/god-files-allowlist.json`: tightened `"tools/check/src/pr-quality-guards.ts"` cap from `941` to `937`.
- `tools/check/src/pr-quality-guards.test.ts`: pinned exact `LEGACY_MISSING_VIEWPORT_PASSES` entries (`4` files) and added unit tests covering `if (shared) / else beginRenderPass` PASS, dual-branch `if/else` PASS, `else`-branch missing `applySharedColorViewport` FAIL, two sequential `beginRenderPass` calls with first missing FAIL, and `else`-only `applySharedColorViewport` not masking an `if` branch FAIL.

## Verification

- `pnpm --filter @arcward/tool-check test -- --run`: `33/33` files, `239/239` tests passed (`pr-quality-guards.test.ts` `16/16`).
- `pnpm --filter @arcward/tool-check typecheck`, `biome check`, `node tools/check/src/cli.ts`: all passed.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: verified cleanly (`0` Chromium).
