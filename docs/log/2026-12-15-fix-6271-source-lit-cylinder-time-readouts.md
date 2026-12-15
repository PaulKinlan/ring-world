# 2026-12-15 · fix(web): resolve source-lit cylinder light clock across photo mode, studio, telemetry & time HUD (#6271)

- **Issue:** [#6271](https://github.com/PaulKinlan/ring-world/issues/6271)
- **Upstream unblock:** [#6268](https://github.com/PaulKinlan/ring-world/issues/6268) / PR `#6270` (`dbcddee47`)
- **Scope check:** Disjoint from `#6357` (navigation / options-drawer / instant-class-switch presets) with zero file overlap.

## Root Cause
After `#6270` threaded the resolved `cylinder-light-sources` flag through `app.ts`, `world.ts` (`tAt`, `timeForT`, `addressFromView`), and `oneill-cylinder/boot.ts`, HUD and readout consumers in `apps/web` still omitted resolved flags (or imported scheme-only `dayFractionAt` / `timeForDayFraction` directly from `@arcward/light`). On a source-lit closed cylinder (`?flags=oneill-cylinder,cylinder-light-sources&cylinder=banded-cylinder&t=0.5` or `cylinder=deep-cylinder&t=0.5` on `glasshouse`), the bottom-left TIME HUD, Photo Mode scrubber, Photo Studio lighting/stamps/links, Habitat Telemetry solar clock, PiP HUD, WebMCP environment telemetry, Field Guide daylight evaluation, Postcard capture, Bench shot-clock, and Ring Minimap lighting zone fell back to the orbital scheme clock (reading midnight `0.0` / `00:00` on `deep-cylinder` or `1/12` / `02:00` on `banded-cylinder` and scrubbing to orbital scheme time instead of physical noon).

## Changes
- **`apps/web/src/flags/ui-onboarding-and-privacy/view.ts`:** Replaced direct `@arcward/light` `dayFractionAt` / `timeForDayFraction` imports with `tAt(..., app.flags)` / `timeForT(..., app.flags)` from `world.ts` and passed `app.flags` to `addressFromView`, fixing both bottom-left TIME HUD readouts and `setTimeOfDay` scrubbing.
- **`apps/web/src/photo-mode/{boot,postcard,viewpoints-workflow}.ts`:** Passed `app?.flags` to all `tAt`, `timeForT`, and `addressFromView` calls (`readViewPose`, initial state, `applyDayFraction`, `setActive`, `view`/`onRingChange`, `buildPhotoPostcardCaption`, and viewpoint URL export).
- **`apps/web/src/photo-studio/{boot,model}.ts`:** Forwarded `app.flags` to `timeForT` (`setLighting`), `addressFromView` (`buildShotDeepLink`), and `tAt` (`buildPostcardStamp`), keeping `boot.ts` (`1683 <= 1683` LOC) and `model.ts` (`771 <= 772` LOC) within `god-files-allowlist.json`.
- **`apps/web/src/habitat-telemetry/boot.ts`:** Forwarded `app.flags` to `tAt` in `readCurrentDayFraction` (`1145 <= 1145` LOC).
- **`apps/web/src/{pip-hud/telemetry,webmcp/telemetry,field-guide/boot,postcard/boot,bench/shot-clock,ring-minimap/diagram,ring-minimap/boot}.ts`:** Forwarded resolved flags (`app?.flags` / `rawFlags`) to remaining local solar/time readout and daylight callers (`diagram.ts` `1135 <= 1135` LOC, `ring-minimap/boot.ts` `1150 <= 1150` LOC).
- **Tests added (`apps/web/src/`):**
  - `flags/ui-onboarding-and-privacy.test.ts`: `createViewBinding` displays `0.5` (`12:00`) instead of `02:00` on `glasshouse` + `banded-cylinder`, scrubs physical noon `timeS`, and falls back to scheme clock when unflagged.
  - `photo-mode/photo-mode.test.ts`: verifies `deep-cylinder` (`sFrac = 0`) and `banded-cylinder` (`sFrac = 1/12`) initial fraction, toggle, scrubbing, postcard caption, and live listeners.
  - `photo-studio/photo-studio.test.ts`: verifies `high-noon` lighting preset, `12:00 LT` stamp, and `?t=0.5` shot-card deep link across `deep-cylinder` and `banded-cylinder`.
  - `habitat-telemetry/habitat-telemetry.test.ts`: verifies `solarClock` resolves `0.5` / `12:00 LT` / `'Day'` when `cylinder-light-sources` is enabled and retains orbital scheme when absent.
  - `pip-hud/pip-hud.test.ts` & `webmcp/webmcp.test.ts`: verifies `samplePipTelemetry` (`12:00 LT`) and `buildWebMcpEnvironmentTelemetry` (`solar.dayFraction = 0.5`).

## Verification
- Targeted Node tests (`12/12` files, `112/112` tests), `biome check`, `wc -l` god-file caps, and `pnpm --filter @arcward/web typecheck` passed on `origin/main@9b0adf750`.
- Stage 1 (`--browser=none`, `0` Chromium) and Stage 2 strict `pnpm check --strict` receipts recorded on the pull request comments.
