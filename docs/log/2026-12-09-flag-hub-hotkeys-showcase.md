# Log: Flag Hub Controls & Active-Flag Hotkeys Guide + M2–M6 Showcase Refresh

- **Date:** 2026-12-09
- **Tool / Model:** `antigravity gemini-flash-next` (`ui-craft`)
- **Branch:** `antigravity/feat-flag-hub-hotkeys-showcase` (from `origin/main@6857b38b`, `Refs #1413, #1414, #1793`)

## What we changed

Scoped strictly to `packages/ui/src/panels/flag-hub/*` and `apps/web/src/flag-hub/*` with **zero edits** to `packages/ui/src/index.ts`, `packages/ui/src/panels/flag-hub/public.ts`, `workers/render.ts`, `packages/core`, or `pnpm-lock.yaml`:

1. **`packages/ui/src/panels/flag-hub/types.ts`:**
   - Added `FlagHubControlEntry` interface and canonical `FLAG_HUB_CONTROLS` catalog pairing core bare-`/` movement, flight, look, survey, HUD (`\``), clean view (`H`), panel navigation (`M/R/T/K/1–9`) controls with code-verified M2–M6 feature shortcuts (`Shift+F`, `G/H`, `V`, `O`, `Shift+K`, `Shift+E`, `Shift+W`, `L`, `U`, `Z`, `Shift+C`, `Shift+L`, `J`, `Y`, `N`, `B`, `X`, `Shift+B`, `Shift+G / Shift+V`, `T`, `P`, `I`, `Shift+U`, `1–4`, `Shift+Alt+R`).
   - Added `controls?: readonly FlagHubControlEntry[]` on `FlagHubDetail` and `controls` normalization + fallback in `normalizeFlagHubDetail`.
   - Added `models` to `FLAG_HUB_CATALOG` under `m2-craft-audio` and tightened hotkey hints on `lore-decoder`, `postcard`, and `system-space`.
   - Refreshed `FLAG_HUB_PRESETS` (`m2-models-landmarks`, `living-ring`, and `tonight-showcase`) so showcase bundles include newly live-bridged M2–M6 flags (`models`, `craft`, `digging`, `underground-caves`, `terminator-weather`, `signal-cairns`, `echo-stones`, `ecology`, `survival`, `transit`).
2. **`packages/ui/src/panels/flag-hub/panel.ts`:**
   - Added the WCAG 2.2 AA `Controls & Active-Flag Hotkeys` grid inside the Flag Hub modal (`<kbd>` keycaps, active state badges, `Active hotkeys only` filter button, zero `innerHTML`, zero `<input>` elements, `:focus-visible`, `@media (forced-colors: active)`, `@media (prefers-reduced-motion: reduce)`).
   - Pre-built DOM cards inside `rebuildSections()` and updated `.hidden`, `data-active`, and badge text in place inside `renderDom()` for zero-allocation O(N) updates.
3. **`apps/web/src/flag-hub/boot.ts` & Tests (`flag-hub.test.ts`, `flag-hub.browser.test.ts`, `catalog.test.ts`, `boot.test.ts`):**
   - Added optional `controls` passthrough on `AttachFlagHubOptions`.
   - Verified every flag in `FLAG_HUB_CATALOG`, `FLAG_HUB_PRESETS`, and `FLAG_HUB_CONTROLS` exists in `allFlags()`.
   - Verified active-flag highlighting, `Active hotkeys only` filtering, contrast ratios (`>= 4.5:1`), `forced-colors` / `prefers-reduced-motion` CSS, `200%` viewport bounds, and render budgets in real headless Chromium.

## Verification

- `pnpm --filter @arcward/ui lint` (`184` files) & `pnpm --filter @arcward/web lint` (`367` files) — PASS
- `pnpm --filter @arcward/ui typecheck` & `pnpm --filter @arcward/web typecheck` — PASS
- `@arcward/ui` Node Vitest (`vitest run --project node`) — PASS (`41` files, `151` tests, `794ms`)
- `@arcward/web` Node Vitest (`vitest run --project node`) — PASS (`116` files, `531` tests, `8.10s`)
- `@arcward/ui` Chromium Vitest (`vitest run --project chromium-isolated src/panels/flag-hub/flag-hub.browser.test.ts`) — PASS (`1` file, `3` tests, `557ms` / `1.95s` Duration; `dormant=0.00097 ms`, `active=0.01550 ms`)
- `pnpm --filter @arcward/web build` — PASS (`built in 1.16s`)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
