# 2026-12-09 — Sailplane Total-Energy Variometer & Cross-Country Soaring HUD (`?flags=soaring-hud`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Branch:** `antigravity/feat-web-soaring-hud`
- **Scope:** Strictly 6 new files inside `apps/web/src/soaring-hud/**`, `apps/web/src/flags/soaring-hud.ts`, and this log (zero edits to `packages/core`, `flag-hub/`, `webmcp/`, `habitat-telemetry/`, `ring-atlas/`, `shared-edits/`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What changed

1. **Cold-Boot-Diet-Safe Lazy Flag (`apps/web/src/flags/soaring-hud.ts`):**
   - Registers `?flags=soaring-hud` with zero eager heavy-package value imports (`bundle-diet.test.ts` verified).
2. **Pure Soaring Instrument Model (`apps/web/src/soaring-hud/model.ts`):**
   - MacCready Total-Energy variometer (`computeTotalEnergyClimbMps`) rejecting stick-thermal zoom climbs, `-6..+6 m/s` normalized bar scale, emerald climb / amber sink classification, and thermal-core centering hint (`◀ Bank Left` / `● Centered` / `Bank Right ▶` / `Search Lift`).
   - O'Neill Cylinder low-g glide-ratio boost (`computeEffectiveGlideRatio`: `10:1` at hull -> `20:1` at `h = R / 2`, capped cleanly at `120:1` near axis).
   - 120 Hz-safe (`>= 10 ms` anchor) velocity estimator + wrap-safe cross-country unpowered leg/best distance tracker with `2 km` single-tick teleport guard, landing reset preserving session best, and collision-free **`Alt+Shift+6`** (`Digit6`) hotkey guard.
3. **Accessible Right-Side Instrument Dock (`apps/web/src/soaring-hud/boot.ts`):**
   - WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-clean CSS positioned at `right: 14px; top: 50%; transform: translateY(-50%)` (`0 px` overlap with `RING`, `COMPASS`, `Share`, `PERFORMANCE`, `.aw-bottom-left`, `PRIVACY`, and bottom-center), `role="meter"` variometer bar, capture-phase `Escape` respecting `!hasOpenModalDialog`, Clean View `.aw-clean` safe, `prefers-reduced-motion` transition disable, ref-counted `<style>`, and idempotent `stop()`.
4. **Tests (`soaring-hud.test.ts` & `soaring-hud.browser.test.ts`):**
   - Pinned TE variometer stick-thermal rejection, O'Neill `20:1` low-g L/D boost, 120 Hz velocity stability, wrap-safe XC distance + teleport guard, `Alt+Shift+6` guard matrix, and real Chromium WCAG AA contrast + capture-phase `Escape` + `.aw-clean` + `stop()` cleanup.

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `content-manifest`)
- `pnpm exec biome check apps/web/src/soaring-hud/ apps/web/src/flags/soaring-hud.ts`: PASS (5 files, 0 issues)
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json` & `tsconfig.node.json`: PASS (0 errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/soaring-hud/soaring-hud.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: PASS (4/4 files, 15/15 tests)
- `pnpm --filter @arcward/web exec vite build`: PASS (1,439 modules, 2.14 s)

