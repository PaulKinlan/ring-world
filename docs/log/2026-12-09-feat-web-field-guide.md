# 2026-12-09 — Live Naturalist & Astrophysics Field Guide (`?flags=field-guide`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Branch:** `antigravity/feat-web-field-guide`
- **Scope:** Strictly 6 new files inside `apps/web/src/field-guide/**`, `apps/web/src/flags/field-guide.ts`, and this log (zero edits to `flag-hub/`, `sound-mixer/`, `soaring-hud/`, `webmcp/`, `habitat-telemetry/`, `ring-atlas/`, `shared-edits/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## What changed

1. **Cold-Boot-Diet-Safe Lazy Flag (`apps/web/src/flags/field-guide.ts`):**
   - Registers `?flags=field-guide` with zero eager heavy-package value imports (`bundle-diet.test.ts` verified).
2. **Contextual Phenomena & Discovery Checklist (`apps/web/src/field-guide/entries.ts`):**
   - 8 physical field guide entries (*Coastal Shelf & Bathymetry*, *Alpine Ridges & Snow Sastrugi*, *High-Altitude Horizon Cruise*, *Ringworld Spinward Horizon*, *O'Neill Centrifugal Gravity `g(h)`*, *O'Neill 45° Solar Mirrors & Window Strips*, *Shadow-Square Eclipses & Archlight*, *Thermal Updrafts & Living Storms*) with formulas derived from `docs/design/01-physics-and-scale.md` and live readouts for the active world.
   - 7 auto-discovery milestones persisted safely in `localStorage` under `arcward.fieldguide.v1` with cross-tab `storage` sync and `Reset`.
   - Collision-free **`Alt+Shift+3`** (`Digit3`) hotkey guard rejecting bare `Digit3` class switch & `Shift+3`.
3. **Accessible Zero-Overlap Modal (`apps/web/src/field-guide/boot.ts`):**
   - WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-clean CSS with trigger pill at `top: 12px; left: 388px;` (zero overlap with `RING`, `shared-directory`, `COMPASS`, `Share`, `PERFORMANCE`, `.aw-bottom-left`, `PRIVACY`), centered native `<dialog>`, capture-phase `Escape` yielding to any higher modal, Clean View `.aw-clean`, `prefers-reduced-motion`, ref-counted `<style>`, and full idempotent `stop()`.
4. **Tests (`field-guide.test.ts` & `field-guide.browser.test.ts`):**
   - Pinned contextual Ringworld / O'Neill Option B `g(h)` & strip evaluation, auto-discovery persistence & reset, `Alt+Shift+3` guard matrix, and real Chromium WCAG AA contrast + `<dialog>` + capture-phase `Escape` + `.aw-clean` + `stop()` cleanup.

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`).
- `biome check apps/web/src/field-guide/ apps/web/src/flags/field-guide.ts`: PASS (5 files, 0 issues).
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (0 errors).
- `@arcward/web` Node Vitest (`field-guide.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`, `skeleton/bundle-diet.test.ts`): PASS (4/4 files, 15/15 tests, 1.28 s).
- `pnpm --filter @arcward/web exec vite build`: PASS (1,475 modules, 1.11 s).

