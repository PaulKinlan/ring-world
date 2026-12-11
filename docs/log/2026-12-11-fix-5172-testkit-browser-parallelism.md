# 2026-12-11 Shared Chromium parallelism & software-GPU host check in `@arcward/testkit` (#5172)

Antigravity (`gemini-flash-next`, swarm `player-controller`). Addresses `#5172` (found follow-up to `#5060` and `#5131`).

## What changed

- `packages/testkit/src/browser-parallelism.ts` (+ `packages/testkit/src/index.ts`, `packages/testkit/src/browser.ts`):
  - Unified Linux hardware GPU detection (`detectLinuxHardwareRenderDevice`) and host parallelism resolution (`resolveBrowserParallelism`) in `@arcward/testkit` with one env override (`ARCWARD_BROWSER_WORKERS`).
  - Wired `resolveBrowserParallelism()` into `browserTest()` so every package using `browserTest()` automatically runs Chromium serially (`maxWorkers: 1`, `fileParallelism: false`) on headless Linux hosts without a hardware GPU, under software Vulkan/GL ICDs (`swiftshader`, `lvp`, `lavapipe`, `llvmpipe`, `softpipe`, `LIBGL_ALWAYS_SOFTWARE`), under `ARCWARD_WEBGPU_SOFTWARE=1`, or on CI, while keeping full parallel `BROWSER_MAX_WORKERS = 4` on macOS Metal 3 and Linux hardware-GPU hosts.
- Removed both duplicate copies and rewired configs to `@arcward/testkit`:
  - Deleted `packages/render/src/testing/browser-host.ts` and `packages/render/src/testing/browser-host.test.ts`; simplified `packages/render/vitest.config.ts`.
  - Deleted `apps/web/dev/browser-parallelism.ts` and `apps/web/dev/browser-parallelism.test.ts`; simplified `apps/web/vitest.config.ts` and `apps/web/vitest.copy.config.ts`.

## Checks

- **Tests-first red check:** Observed `pnpm --filter @arcward/testkit test:node` fail (`2 failed | 2 passed` files, `5 failed | 30 passed` tests) before adding `src/browser-parallelism.ts`.
- **Lint & typecheck:** `@arcward/testkit` `biome check` (`13` files, `15 ms`), `packages/render/vitest.config.ts` & `apps/web/vitest*.config.ts` `biome check`, and `tsc --noEmit` PASS.
- **Repeated targeted Node suite (`5×`):**
  `pnpm --filter @arcward/testkit exec vitest run --project node --repeats 4` passed (`4/4` files, `35/35` tests with `repeat x4` in `3.15 s`).
- **`pnpm check --browser=none` (`origin/main` `ba819692d` merged):**
  Passed (`56/56` tasks across `19` packages in `101 s`: `19/19` repo checks `14.1 s`; `@arcward/testkit` `4/4` / `35/35`; `@arcward/render` `1,206` lint, `314/314` / `2,255/2,255` Node; `@arcward/web` `1,298` lint, build `7.71 s`, `346/346` / `2,070/2,070` Node; `@arcward/collector` `51/51` / `353/353`).
- **Pending `[chromium-slot]`:** Full `TURBO_FORCE=true pnpm check --strict` across all `@arcward/testkit`-dependent Chromium suites before marking Ready for Review.
