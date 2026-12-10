# 2026-12-10 — Bare-`/` Lazy Launchers for Autopilot, Flying Craft, Dig, Draw & Build (Items #3, #6 & #7)

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-bare-root-lazy-launchers`
**Owned files:** `apps/web/src/skeleton/{bare-launchers.ts,bare-launchers.test.ts,bare-launchers.browser.test.ts,wire.ts}`, `apps/web/src/tool-dock/{boot.ts,boot.test.ts}`, `docs/log/2026-12-10-feat-bare-root-lazy-launchers.md`

## What changed

1. **Bare-`/` Lazy Launcher Host (`apps/web/src/skeleton/bare-launchers.ts`, `wire.ts`):**
   - **Flying Craft (#6):** mounts a crisp `Craft` button right beside `Walk | Fly` inside `.aw-panel.aw-p-mode > .aw-row[aria-label="Movement"]`. First click lazily imports `craft/controller.ts`, `craft/bridge.ts`, and `craft/audio.ts`, immediately spawns/mounts **Flycycle**, and opens an inline `Foot | Suit | Flycycle | Ship` selector bar with live speed/altitude/energy readout and a 1-line usage hint (collapsible via `Craft` or `Escape`).
   - **Flight Autopilot (#3):** adds a crisp `Pilot` row (`Autopilot`, `Cruise`, `Tour`, `Terrain-Follow`, `Orbital Climb`) directly inside the bare-`/` Fly bar (`.aw-panel.aw-p-mode [data-role="fly-tools"]`), lazily importing `flight-autopilot/boot.ts` on click with instant manual override hint.
   - **Dig, Draw & Build (#7):** adds a crisp `Dig | Draw | Build` quick-launch strip and inline 1-line actionable usage hint bar directly inside `.aw-panel.aw-p-tool-dock`. Clicking any button opens an on-demand `MessagePort` to the live render worker (`__arcwardDiggingRenderPort`, `__arcwardWorldMarkingsPort`, `__arcwardBuildingRenderPort`), lazily imports `digging/boot.ts`, `world-markings/boot.ts`, or `building/boot.ts`, and opens its tool HUD/kit without reloading the page.
   - **Cold-boot bundle diet preserved:** zero eager static value imports of heavy workspace packages or feature boots; idle worker flags (`craft`, `digging`, `world-markings`, `building`) stay out of URLs and respect `hud: false` / `no-<flag>` / `-<flag>` opt-outs; respects already-active URL flags without double-attaching controllers.
   - **UI & A11y hygiene:** zero `!important`, 4-selector Clean View (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`), `NO_ACTIVE_DOC`-isolated `Escape` guard, ref-counted `<style id="aw-bare-launchers-style">`, `@media (prefers-reduced-motion: reduce)`, and complete `@media (forced-colors: active)` separation.
2. **Tool Dock Catalog & In-Page Lazy Routing (`apps/web/src/tool-dock/boot.ts`):**
   - Added `flight-autopilot`, `digging`, and `building` entries (and tightened `world-markings` and `craft` 1-line usage hints) in `DEFAULT_TOOL_DOCK_CATALOG`.
   - Added optional `lazyLaunchers` / `isLazyLoaded` hooks to `attachToolDock` (`'Launch'` -> `'Open'` badge transition, zero page reload on bare `/`) while preserving 100% backward compatibility for existing callers.

## Verification

- `pnpm exec biome check apps/web/src/skeleton/ apps/web/src/tool-dock/` — 12 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bare-launchers.test.ts src/skeleton/wire.test.ts src/skeleton/bundle-diet.test.ts src/tool-dock/boot.test.ts` — 4/4 files, 19/19 PASS (`4.62 s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/bare-launchers.browser.test.ts src/skeleton/skeleton.browser.test.ts` — 2/2 files, 14/14 PASS (`19.65 s`; `bare-launchers.browser.test.ts` `534 ms` at `1440×900` + mobile `390×844` with `0 px` overlap; `skeleton.browser.test.ts` `13/13` PASS).
- `pnpm --filter @arcward/web build` — PASS (`2,108` modules, `3.71 s`).
