# 2026-12-10: Raise `space-tethers` & `sea-phosphor` Browser Test Wall-Clock Caps to Rule-9 `10x` Budget

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/fix-rule9-space-tethers-and-sea-phosphor-budget-caps`
- **Scope (`3` files):**
  - `packages/render/src/space-tethers/pass.browser.test.ts`
  - `packages/render/src/sea-phosphor/pass.browser.test.ts`
  - `docs/log/2026-12-10-fix-rule9-space-tethers-and-sea-phosphor-budget-caps.md`

## Cause & Fix

During concurrent `pnpm check` runs on Apple Metal 3, two render browser tests hit parallel-Vitest / concurrent-suite GPU timestamp variance:
1. `packages/render/src/space-tethers/pass.browser.test.ts:473`: had a bare `1x` hardware cap (`expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.12)`) directly matching its `<= 0.12 ms` real Metal 3 budget (`0.1192 ms` standalone vs `0.1752-0.2409 ms` under parallel `test:browser` load). Updated to the `AGENTS.md` Rule-9 `10x` test cap (`1.2 ms`) with the real `<= 0.12 ms` budget documented in the comment and measured `p50`/`p95` printed.
2. `packages/render/src/sea-phosphor/pass.browser.test.ts:538`: had `0.5 ms` based on an assumed `< 0.05 ms` budget even though the standalone Metal 3 cost recorded in `docs/log/2026-12-10-feat-render-sea-phosphor-polish.md` and local runs is `~0.175-0.185 ms` (`p50=0.5326 ms` once under concurrent turbo browser contention). Updated the documented real budget to `<= 0.20 ms` (`~0.175-0.185 ms` measured standalone) and raised the Rule-9 `10x` test cap to `2.0 ms`.

*(Also noted for triage: `packages/render/src/digging/pass.test.ts:1329` returned `residentChunks = 1` vs `2` once under heavy parallel CPU load, passing `12/12` standalone.)*

## Off-GPU Verification

- `pnpm exec biome check packages/render/src/space-tethers/pass.browser.test.ts packages/render/src/sea-phosphor/pass.browser.test.ts`: PASS
- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/space-tethers/ src/sea-phosphor/`: PASS
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks)

## Verification

- **Merged latest `origin/main` (`d3fb9b0ec`) + uncached `pnpm check` (`1b93ce0b4`, `pnpm install --frozen-lockfile --prefer-offline`):**
  - `pnpm check passed on 1b93ce0b4 in 33 s`
  - `repo checks`: `17/17` passed in `2.9 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `13.0 s` (`@arcward/render:test:node` `294/294` files `2041/2041` tests, `@arcward/web:test:node` `253/253` files `1463/1463` tests)
  - `@arcward/render:test:browser`: `177 passed | 1 skipped (178)` files, `525 passed | 1 skipped (526)` tests in `15.8 s` (`1` pre-existing skip in `src/models/material/screenshots.browser.test.ts`):
    - `[space-tethers metal3 1080p] f16=true sw=false visible=24 p50=0.1186ms p95=0.1193ms (n=22)` (cap `1.2 ms`)
    - `[sea-phosphor] gpu.sea-phosphor 1080p high (f16=true, sw=false, drawn=159, calls=1): p50=0.0662 ms p95=0.0745 ms (n=16)` (cap `2.0 ms`)
