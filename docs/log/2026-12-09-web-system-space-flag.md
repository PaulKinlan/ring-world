# 2026-12-09 — `web-system-space-flag` (`#1411`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1411`
- **Branch:** `antigravity/feat-web-system-space-flag`
- **Status:** Ready for review (`#1397` `sim-system-space`, `#1400` `ui-universe-chart`, and `#1405` `render-system-space` all landed on `main`; `mirror.ts` removed and `attachSystemSpaceRenderBridge` wired into `apps/web/src/workers/render.ts`).

## What I Did

1. Authored `docs/tasks/web-system-space-flag.md` (`depends_on: [sim-system-space, render-system-space, ui-universe-chart]`) and `apps/web/src/flags/system-space{.ts,.test.ts,.browser.test.ts}` (lazy dynamic `import('../system-space/boot.ts')`, transferring a dedicated `MessageChannel` port to the render worker when `?flags=system-space` is active, zero main-bundle bloat when off).
2. Implemented `apps/web/src/system-space/`:
   - `store.ts`: `localStorage` (`arcward.universe.v1`) persisted discovered star system catalog (`DiscoveredUniverseStore`, max `32` validated records).
   - `render-bridge.ts`: zero-`@arcward/core` `MessagePort` bridge (`createSystemSpaceSender`, `attachSystemSpaceRenderBridge`) forwarding `SystemSpaceRenderSnapshot` (`camStarPosM`, `ringPos`, `blendAlpha`, `launchArcProgress`, `shadowPhaseRad`, `gateAnglesRad`) and `reducedMotion` directly to `SystemSpacePass.setSystemState(...)` inside `apps/web/src/workers/render.ts`.
   - `boot.ts`: `attachSystemSpace` managing collision-free `Shift+U` chart toggle (`KeyU` kept free for `sky-arch-beacons`), rim-port launch -> whole-ring reveal flight (`rim-launch` -> `whole-ring-reveal`), quintic spin-matched return docking (`dockPos`), Builders' Gate / Jump Drive `updateRing` hot-swap preserving `?flags=...`, and `onRingChange` resets.
   - `boot.test.ts` & `flags/system-space{.test,.browser.test}.ts`: hotkey/ring-isolation guards, `MessagePort` worker port transfer + bridge tests, `mountUniverseChartPanel` Playwright Chromium E2E test, and `measureBudget` latency guard (`1.37 us/call` vs `100 us` real budget).
3. Wired `attachSystemSpaceRenderBridge(scope, withCavesLighting)` into `apps/web/src/workers/render.ts` cleanly atop `#1430`.

## Verification

- `pnpm biome check --write ...` & `pnpm turbo typecheck lint --affected` (`@arcward/web` `307` files): PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/system-space.test.ts src/system-space/boot.test.ts`: `2/2` files (`6/6` tests PASS, `measureBudget` `sampleNow = 1.37 us/call`, `factor = 1.00` vs `100 us` real budget / `1.0 ms` Rule-9 `10x` CI ceiling)
- `pnpm --filter @arcward/web exec vitest run --project node`: `91/91` files (`410/410` tests PASS, `7.73 s`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/system-space.browser.test.ts`: `1/1` PASS (`30 ms`, `4.08 s` total) against live `@arcward/sim` (`#1397`) + `@arcward/ui` (`#1400`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `pnpm --filter @arcward/web build`: `674 modules` (`built in 1.57s`)
