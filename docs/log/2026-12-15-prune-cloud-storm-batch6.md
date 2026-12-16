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

- Stage 1 off-GPU (`26cdd357c`, `0` Chromium): `pnpm check passed on 26cdd357c in 48 s` (`24/24` repo checks, `10/10` uncached Turbo tasks incl. `@arcward/tool-check` `31/31` files / `233/233` tests & `@arcward/web:test:node` `476/476` files / `2,909/2,909` tests, `bundle-budget: passed`).
- Stage 2 code head (`8c525d520`, `MAIN_AHEAD_BY=0` on `95c28cc3a`):
  - `pnpm check passed on 8c525d520 in 180 s` (`24/24` repo checks in `4.7 s`, `@arcward/render:test:node` `334/334` files / `2,468/2,468` tests, `@arcward/web:test:node` `476/476` files / `2,909/2,909` tests, `bundle-budget: passed`, `@arcward/render:test:browser` `180 passed | 1 skipped (181)` files / `564 passed | 1 skipped (565)` tests, `@arcward/web:test:browser` isolated `145/145` files / `508/508` tests + copy fallback `22 passed | 1 skipped (23)` files / `75 passed | 2 skipped (77)` tests, `0` failures, `0` reruns).
  - Visual metal-3 refs (`@arcward/tool-bench:test:browser`): `17/17` passed in `21.92 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.55%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.97%`).
  - `Workers Builds: arcward`: `completed / success` (`id=152992361952` on identical non-doc tree `8c525d520`).
