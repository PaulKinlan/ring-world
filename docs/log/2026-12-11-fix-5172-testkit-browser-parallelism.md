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
- **Full uncached `pnpm check --strict` (`TURBO_FORCE=true`, `origin/main` `99b64022a` merged at `9b70bb4ee`):**
  Passed (`0` cached across `56/56` lint/typecheck/Node/build tasks in `103.6 s` + `3/3` browser tasks in `79.2 s`):
  - `19/19` repo checks (`15.9 s`).
  - `@arcward/testkit`: `4/4` / `35/35` Node, `1/1` / `2/2` Chromium.
  - `@arcward/render`: `317/317` / `2,289/2,289` Node, `190 passed | 1 skipped (191)` / `562 passed | 1 skipped (563)` Chromium.
  - `@arcward/web`: `346/346` / `2,073/2,073` Node, `119/119` / `405/405` Chromium Isolated + `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)` `vitest.copy`.
  - All other `16` affected packages (`ui`, `sim`, `worldgen`, `collector`, `audio`, `light`, `noise`, `ringspec`, `obs`, `input`, `detmath`, `address`, `content`, `rng`, `transport`, `//`) passed; **`pnpm check passed on 9b70bb4ee in 203 s`**.
