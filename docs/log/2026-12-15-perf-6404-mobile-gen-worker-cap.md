# 2026-12-15 — Cap mobile worldgen worker count in `configureTier` (`Closes #6404`)

- **Branch:** `antigravity/perf-6404-mobile-gen-worker-cap` (base: `origin/main` `3b615ce4b`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `apps/web/src/mobile/quality/configure.ts`, `apps/web/src/mobile/quality/configure.test.ts`, `apps/web/src/mobile/quality/tier.browser.test.ts`, `docs/log/2026-12-15-perf-6404-mobile-gen-worker-cap.md`

## Plan

- Add `mobileGenWorkerCap(env)` in `apps/web/src/mobile/quality/configure.ts` and apply `boot.genWorkers ??= cap` in `configureTier` for `coarsePointer` devices (`1` on phones / `<= 4 GiB` / unknown `deviceMemory` devices; `2` max on `>= 768 px` tablets with `>= 6 GiB` RAM and `>= 6` cores), preserving explicit caller overrides, `?q=high|ultra`, and fine-pointer desktop (`coarsePointer: false`).
- Add Node unit tests in `apps/web/src/mobile/quality/configure.test.ts` + browser test coverage in `tier.browser.test.ts` (without touching `integration.browser.test.ts`).
- Record exact worker/WASM memory savings and complete Stage 1 off-GPU `pnpm check --strict --browser=none`.
