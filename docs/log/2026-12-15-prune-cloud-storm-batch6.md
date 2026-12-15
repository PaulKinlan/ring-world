# chore(render,web,check): consolidate banner-clouds, cirrus-wisps & upper-sprites (Batch 6)

- Issue: #6721 (Refs #5374)
- Role: `[antigravity worker]`
- Branch: `antigravity/prune-cloud-storm-batch6`

## Summary of Consolidation & Pruning

Consolidated three overlapping atmospheric cloud/storm micro-passes (`7,219` deleted LOC across `18` deleted files) onto their canonical passes via backward-compatible `PASS_FLAG_ALIASES` in `packages/render/src/frame/pass-filter.ts`:

- `banner-clouds` (`2,759` LOC) -> aliased to `lenticular-caps` (`packages/render/src/banner-clouds/**` removed)
- `cirrus-wisps` (`2,112` LOC) -> aliased to `render-clouds` (`clouds` pass; `packages/render/src/cirrus-wisps/**` removed)
- `upper-sprites` (`2,348` LOC) -> aliased to `cloud-lightning` (`packages/render/src/upper-sprites/**` removed)

## Technical Debt & Guard Cleanup

- Removed `2` god-file allowlist entries (`packages/render/src/banner-clouds/{pass,placement}.ts`) from `tools/check/src/ratchets/god-files-allowlist.json`.
- Eliminated `11` legacy `performance.now()` calls in `encode()` (`banner-clouds/pass.ts: 5`, `cirrus-wisps/pass.ts: 6`) from `LEGACY_ENCODE_PERF_NOW_ALLOWLIST` and removed `banner-clouds` & `cirrus-wisps` from `LEGACY_MISSING_VIEWPORT_PASSES` in `tools/check/src/pr-quality-guards.ts`.
- Updated `packages/render/src/frame/{pass-filter,passes-lazy,passes.test,passes-lazy.test,cell-cache.test}.ts`, `packages/render/src/device/pipeline-constants.test.ts` (`checkedFiles >= 57`), `packages/render/src/langmuir-foam/placement.ts` comment, `apps/web/src/flag-hub/render-pass-flags.ts`, `apps/web/src/skeleton/{scenery-defaults,wire.test}.ts` (`SCENERY_EXTRAS_FLAGS` `40 -> 37`), and regenerated `README.md` via `pnpm --filter @arcward/web flags:doc`.

## Verification Receipts

- Stage 1 off-GPU (`0` Chromium): pending run below.
