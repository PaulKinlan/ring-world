# 2026-12-14 · perf(web): boot LoAF slicing for `#6239`

- **Issue:** [#6239](https://github.com/PaulKinlan/ring-world/issues/6239)
- **Pull Request:** [#6240](https://github.com/PaulKinlan/ring-world/pull/6240)

## Production LoAF Telemetry (`arcward.app/admin/api/summary?since=24h`)
- **#1 `web-world-screen-atlas` (`import.then`):** `73` LoAFs, `3,744 ms` total blocking, `maxMs: 320 ms`
- **#3 `boot-features` (`IdleRequestCallback`):** `18` LoAFs, `1,456 ms` total blocking, `maxMs: 422 ms`

## Root Causes Diagnosed & Measured
1. **Shared `web-world-screen-atlas` chunk & un-queued `import.then` callbacks:**
   - Rolldown bundles `25` flag entry modules into `assets/web-world-screen-atlas-*.js`. Seven default-on bare-`/` flags in that chunk (`building.ts`, `digging.ts`, `lore-decoder.ts`, `models.ts`, `transit.ts`, `web-season-look.ts`, `world-markings.ts`) called raw `void import(...).then(...)` instead of `mountLazyFlag(...)`, causing all seven handlers to execute back-to-back in a single `import.then` microtask cascade once `virtual:arcward-default-boot-barrel` resolved.
   - `attachLoreDecoder` (`apps/web/src/lore-decoder/boot.ts`) ran `hydrateRing` + `featuresNear(2000m)` + `3x3 modelSitesFor` + `heightAt` + `generateSiteInscription` synchronously at attach time (`52.52 ms` measured in Vite SSR on Apple M-series desktop for `amber-reach`, with cold `featuresNear(ctx, pos, 2000)` measured at `77.42 ms` before warm cache — `150–320 ms` on slower user devices).
   - `attachWorldScreens` (`apps/web/src/world-screens/boot.ts`) eagerly injected inline `<style>`, allocated `<canvas content="drawable">`, ran `transitCtrl.tick()`, and bound closed `dialog.aw-atlas-dialog` DOM into HTML-in-canvas synchronously at attach time.
2. **`boot-features` `IdleRequestCallback` stalls:**
   - `apps/web/src/vista-hunts/boot.ts` (the only `requestIdleCallback` caller inside `boot-features`, duplicated with the same pattern in `follow-migration/boot.ts` and `field-notes/template/boot.ts`) scheduled `requestIdleCallback(() => work(), { timeout: 2000 })` without checking `IdleDeadline.timeRemaining()`.
   - When `timeout: 2000` fired on active boot/render frames (`didTimeout: true`, `timeRemaining() === 0`) while tucked (`initialVisible: false` on bare `/`), synchronous `dailyVistaHunt` (`60.0–94.2 ms` on M-series desktop for `amber-reach` due to cold/widened `10–30 km` `widenedWalkPool` + `MAX_SECTOR_RING = 3`, up to `422 ms` on prod devices) plus repeated `.aw-vh-week` DOM rebuilds blocked inside `IdleRequestCallback`.

## Changes Implemented
- **`apps/web/src/skeleton/frame-yield.ts` & `apps/web/src/skeleton/chrome-perf.test.ts`:**
  - Reduced `flagMountQueue` slice budget from `8 ms` to `4 ms` so lazy flag mounts yield earlier after module evaluation.
  - Added shared `scheduleIdleTask(win, work, opts)` omitting forced `timeout` by default, rescheduling when `!didTimeout && timeRemaining() < minRemainingMs`, and exiting timed-out low-slack `IdleRequestCallback` frames immediately via `yieldToMain()`.
- **`apps/web/src/flags/{building,digging,lore-decoder,models,transit,web-season-look,web-world-screen-atlas,world-markings}.ts`:**
  - Routed all seven previously un-queued flags through `mountLazyFlag(...)` with cancellation & port-close error handlers.
  - Enabled `deferInitialScan: true` for `lore-decoder` and `deferHeavyInit: true` for `web-world-screen-atlas`.
- **`apps/web/src/lore-decoder/{site-scan.ts,boot.ts,boot.test.ts}`:**
  - Extracted shared `site-scan.ts` (`scanSiteInscriptionsSync` and time-sliced `scanSiteInscriptionsSliced`) keeping `boot.ts` cleanly below its `god-files` LOC cap while slicing `featuresNear`, `3x3 modelSitesFor`, and inscription synthesis across `yieldToMain()` turns under `deferInitialScan: true` (completing synchronously if opened early via `setDialogOpen(true)`).
- **`apps/web/src/world-screens/{boot.ts,atlas/atlas.test.ts}`:**
  - Added `deferHeavyInit?: boolean` to `AttachWorldScreensOptions` (preserving synchronous behavior for direct test callers) to yield between style/`<canvas content="drawable">`/cockpit setup and transit board scan, and to defer closed `dialog.aw-atlas-dialog` HTML-in-canvas binding until opened (`[open]` attribute mutation / `KeyZ`) or genuine idle (`scheduleIdleTask`).
- **`apps/web/src/vista-hunts/{boot.ts,ui.ts,boot.test.ts}`, `apps/web/src/follow-migration/boot.ts`, `apps/web/src/field-notes/template/boot.ts`:**
  - Replaced all three duplicated `whenIdle` implementations with shared `scheduleIdleTask` (`minRemainingMs: 16` for `vista-hunts`, `12` for `follow-migration` and `field-notes/template`).
  - Added `deferLoadUntilActive` when Vista Hunts starts tucked (`initialVisible: false` on bare `/`), hydrating on demand on `arcward:open-vista-hunts`, Photo Mode activation, or `preparePhoto`, and skipping `.aw-vh-week` / hidden DOM mutations in `vista-hunts/ui.ts` while `root.hidden` or `week.hidden` is true.

## Verification
- Targeted `@arcward/web` Node tests (`vitest run --project node` over `chrome-perf`, `stale-chunk`, `flags`, `bundle-diet`, `initial-preload`, `lore-decoder/boot`, `world-screens/atlas/atlas`, `vista-hunts/boot`, `flags/shared-worlds`): `10/10` files (`84/84` tests) passed prior to full Stage 1 check.
- Stage 1 strict off-GPU check (`b83c8565`, `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): `pnpm check passed on b83c8565 in 50 s` (`repo checks` `5.9 s`, `@arcward/web:test:node` `454/454` files / `2710/2710` tests, `@arcward/web:build` + `bundle-budget` passed; rebuilt `web-world-screen-atlas-*.js` `.then(` occurrences reduced `34 -> 14`).
- Merged latest `origin/main` (`34057a096`); Stage 2 full Chromium browser verification on the final commit recorded on PR `#6240`.
