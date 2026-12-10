# Session Log: Wire Shared SwiftShader Adapter Tier Guard Into Remaining Browser Benchmarks (`Refs #1496, #2046`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`), swarm worker `player-controller`
- **Branch:** `antigravity/feat-1496-2046-swiftshader-test-guard` (rebased onto `origin/main` @ `84ef49257`)
- **Scope (`14` files — `0` overlap with any open PR; dropped `habitat-lights/pass.browser.test.ts` for `#3778` and `meadow-fireflies/pass.browser.test.ts` for `#3806`):**
  - `packages/render/src/alpine-spindrift/pass.browser.test.ts`
  - `packages/render/src/cloud-glory/pass.browser.test.ts`
  - `packages/render/src/coastal-surf/pass.browser.test.ts`
  - `packages/render/src/geothermal-plumes/pass.browser.test.ts`
  - `packages/render/src/hero-landmarks/pass.browser.test.ts`
  - `packages/render/src/ice-halo/pass.browser.test.ts`
  - `packages/render/src/ocean-spouts/pass.browser.test.ts`
  - `packages/render/src/reef-shoals/pass.browser.test.ts`
  - `packages/render/src/sand-devils/pass.browser.test.ts`
  - `packages/render/src/sea-traffic/pass.browser.test.ts`
  - `packages/render/src/sky-flocks/pass.browser.test.ts`
  - `packages/render/src/survey-lens/pass.browser.test.ts`
  - `packages/render/src/system-space/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-1496-2046-swiftshader-test-guard.md`

## 1. Issue Triage (`#1495`, `#1496`, `#2046`)

- **`#1495` (`tools/check/src/exports.ts`):** Already shipped `checkExports`, `discoverPublicSubpaths`, `canonicalizeBarrelSource`, and `syncWorkspaceExports`, covered by `tools/check/src/exports.test.ts` (`4` tests passing) and `tools/check/src/cli.ts`.
- **`#2046` baseline files:** All `5` originally listed `#2046` files (`world-markings/pass.browser.test.ts`, `clouds/noise.browser.test.ts`, `clouds/pass.browser.test.ts`, `inscriptions/pass.browser.test.ts`, `building/pass.browser.test.ts`) already imported `../testing/software-adapter.ts` (`isSoftwareWebGpuAdapter` / `tierForAdapter`) on `origin/main` (note `#2046` itself was left open without a `Closes #2046` tag, and `clouds/pass.browser.test.ts` is also covered in `#3685` / `12e40f2b`).
- **Remaining unguarded / hand-rolled `1080p`/`1440p` browser suites (`13` non-overlapping files):**
  1. **Allocated `1920x1080` before checking adapter (or lacked SwiftShader regex):** `alpine-spindrift/pass.browser.test.ts`, `coastal-surf/pass.browser.test.ts`, `cloud-glory/pass.browser.test.ts`, `ice-halo/pass.browser.test.ts`. Wired `tierForAdapter(adapter)` *before* creating `Renderer` so CI software rasterizers run `320x180` (`4` rounds, `1` warmup) while hardware GPUs run full `1920x1080` (`8` rounds, `2` warmups).
  2. **Allocated `1920x1080` x `24` frames (`16` `mapAsync` timestamp readbacks) on SwiftShader before checking `isSoftware` at the end:** `geothermal-plumes`, `hero-landmarks`, `ocean-spouts`, `reef-shoals`, `sand-devils`, `sea-traffic`, and `sky-flocks`. Moved `tierForAdapter(adapter)` *before* texture allocation and loop bounds so software adapters execute `320x180` x `4` frames (`warmupFrames = 1`), while hardware GPUs preserve `1920x1080` x `24` frames (`warmupFrames = 8`).
  3. **Duplicated inline adapter regex & tier presets:** `survey-lens/pass.browser.test.ts` and `system-space/pass.browser.test.ts` now reuse `tierForAdapter(adapter)` directly.

## 2. Verification

- **Pre-rebase Sequential Apple Metal 3 `chromium-isolated --no-file-parallelism` (run on initial `15`-file patch, `f16=true`, `sw=false`):**
  - `alpine-spindrift` (`1/1`, `1.89s`), `cloud-glory` (`1/1`, `3.46s`), `coastal-surf` (`1/1`, `3.66s`), `geothermal-plumes` (`3/3`, `3.12s`), `hero-landmarks` (`4/4`, `1.57s`), `ice-halo` (`1/1`, `1.63s`), `ocean-spouts` (`3/3`, `1.50s`), `reef-shoals` (`3/3`, `2.12s`), `sand-devils` (`3/3`, `1.47s`), `sea-traffic` (`3/3`, `1.44s`), `sky-flocks` (`3/3`, `1.37s`), `survey-lens` (`2/2`, `1.42s`), `system-space` (`3/3`, `1.88s`).
- **Off-GPU Gates (re-run after dropping `#3778`/`#3806` files and rebasing onto `origin/main` `84ef49257`, all `RC=0`):**
  - `biome check --vcs-enabled=false` (`13` `.ts` files)
  - `tsc -p packages/render/tsconfig.json --noEmit`
  - `pnpm --filter @arcward/render exec vitest run --project node --reporter=dot` (`283/283` files, `1846/1846` tests)
  - `node --experimental-strip-types tools/check/src/cli.ts` (`17/17` checks)
  - `pnpm --filter @arcward/tool-check test` (`10/10` files, `68/68` tests)
