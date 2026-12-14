# 2026-12-14 · perf(web): boot LoAF slicing for `#6239`

Tracking issue: [#6239](https://github.com/PaulKinlan/ring-world/issues/6239)

## Production LoAF Telemetry (`arcward.app/admin/api/summary?since=24h`)
- **#1 `web-world-screen-atlas` (`import.then`):** `73` LoAFs, `3,744 ms` total blocking, `maxMs: 320 ms`
- **#3 `boot-features` (`IdleRequestCallback`):** `18` LoAFs, `1,456 ms` total blocking, `maxMs: 422 ms`

## Root Causes Diagnosed
1. **Shared `web-world-screen-atlas` flag chunk & un-queued `import.then` callbacks (`apps/web/src/flags/*.ts`, `lore-decoder/boot.ts`, `world-screens/boot.ts`):**
   - Rolldown groups 25 flag modules into `assets/web-world-screen-atlas-*.js`; seven bare-`/` default-on flags (`building`, `digging`, `lore-decoder`, `models`, `transit`, `web-season-look`, `world-markings`) and `/w/` child loaders (`shared-worlds/apply.ts`) bypassed `mountLazyFlag(...)`, firing back-to-back inside a single `import.then` microtask cascade once `virtual:arcward-default-boot-barrel` resolved.
   - `attachLoreDecoder` ran `hydrateRing` + `featuresNear(2000m)` + 3x3 `modelSitesFor` + `heightAt` + `generateSiteInscription` synchronously on mount (`52.52 ms` measured in Node via Vite SSR on `amber-reach` on Apple M-series desktop; `150–320 ms` on slower devices).
   - `attachWorldScreens` eagerly injected inline styles, allocated `<canvas content="drawable">`, ran `transitCtrl.tick()`, and bound closed `dialog.aw-atlas-dialog` into HTML-in-canvas synchronously at attach time.
2. **`boot-features` `IdleRequestCallback` blocking (`vista-hunts/boot.ts`, `follow-migration/boot.ts`, `field-notes/template/boot.ts`):**
   - `whenIdle` scheduled `requestIdleCallback(() => work(), { timeout: 2000 })` while ignoring `IdleDeadline.timeRemaining()`.
   - When `timeout: 2000` fired during active boot/render frames (`didTimeout: true`, `timeRemaining() === 0`), synchronous `dailyVistaHunt` (`60.0–94.2 ms` on M-series desktop for `amber-reach`, up to `422 ms` on prod devices) + repeated hidden `.aw-vh-week` DOM rebuilds ran directly inside an `IdleRequestCallback` LoAF.

## Planned Changes
- [ ] Add deadline-aware `scheduleIdleTask` in `apps/web/src/skeleton/frame-yield.ts` and lower `flagMountQueue` slice budget from `8 ms` to `4 ms`.
- [ ] Route remaining direct-`.then()` flags (`building`, `digging`, `lore-decoder`, `models`, `transit`, `web-season-look`, `world-markings`, `shared-worlds` / `shared-worlds/apply`) through `mountLazyFlag`.
- [ ] Time-slice `attachLoreDecoder` (`deferInitialScan: true`) and `attachWorldScreens` (`deferHeavyInit: true` + lazy closed-atlas binding) without breaking direct synchronous callers/tests.
- [ ] Eliminate `boot-features` `IdleRequestCallback` LoAFs via deadline checks, omitting forced `2000 ms` boot timeout on background `vista-hunts`, deferring hidden history/DOM sync while tucked, and sharing `scheduleIdleTask` across `vista-hunts`, `follow-migration`, and `field-notes/template`.
- [ ] Add deterministic unit tests and verify Stage 1 (`--browser=none`) + Stage 2 browser checks.
