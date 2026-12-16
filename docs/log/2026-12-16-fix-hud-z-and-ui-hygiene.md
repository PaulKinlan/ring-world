# 2026-12-16: Eliminate Final HUD z-Index & `.aw-ui[hidden]` Violations and Ratchet 4 Hygiene Allowlists to `{}` (#6822)

## Summary
Eliminated the remaining 3 raw off-ladder `z-index` values, removed the final `.aw-ui[hidden]` selector, and ratcheted all 4 legacy hygiene allowlists (`LEGACY_HUD_Z_ALLOWLIST`, `LEGACY_CSS_IMPORTANT_ALLOWLIST`, `LEGACY_WEB_AW_UI_HIDDEN_ALLOWLIST`, `LEGACY_AW_UI_HIDDEN_ALLOWLIST`) down to `{}` (`0` allowlisted entries) under #6822 (`Refs #5374, #4734, #5106`).

## Changes
- **Canonical HUD z-ladder world-overlay tokens (`0..9`):**
  - `apps/web/src/photo-studio/boot.ts` (`.aw-ps-stage`): `z-index: 38` -> `var(--aw-z-hud-world, 9)` (keeps letterbox bars and guide overlay below resting HUD pills `15`, `#arcward-ui` `30`, and open popovers `50`).
  - `apps/web/src/quick-jump/boot.ts` (`.aw-qj-veil`): `z-index: 16` -> `var(--aw-z-hud-world, 9)` (keeps warp fade veil cleanly on the world-overlay rung).
  - `apps/web/src/weather/profiles.ts` (`.aw-weather-flash`): `z-index: 18` -> `var(--aw-z-hud-world, 9)` (keeps lightning flash overlay cleanly below HUD controls).
- **Clean-view class alignment (`#5106`):**
  - `apps/web/src/flag-hub/boot.ts` (`shouldIgnoreFlagHubHotkey`): replaced `.aw-ui[hidden]` query with `.aw-ui.aw-clean` and updated `apps/web/src/flag-hub/boot.test.ts` to match.
- **Guard allowlists ratcheted to `{}` (`0` entries):**
  - `tools/check/src/hud-z-ladder.ts`: `LEGACY_HUD_Z_ALLOWLIST = {}`
  - `tools/check/src/ui-hygiene.ts`: `LEGACY_CSS_IMPORTANT_ALLOWLIST = {}` and `LEGACY_WEB_AW_UI_HIDDEN_ALLOWLIST = {}`
  - `tools/check/src/no-aw-ui-hidden.ts`: `LEGACY_AW_UI_HIDDEN_ALLOWLIST = {}`
  - Updated `tools/check/src/{hud-z-ladder,ui-hygiene,no-aw-ui-hidden}.test.ts` to assert zero legacy entries and verify synthetic cap behavior explicitly.

## Verification
- Stage-1 off-GPU checks (`0` Chromium): `@arcward/tool-check` Vitest suite, `node tools/check/src/cli.ts`, affected `@arcward/web` Node Vitest suite, Biome lint, and `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` run against branch `HEAD`.
