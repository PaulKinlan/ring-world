# 2026-12-09 — Soaring HUD v3 (`?flags=soaring-hud`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331, Refs #2219`
- **Branch:** `antigravity/feat-soaring-hud-v3`

## What was built

Upgraded `?flags=soaring-hud` to **Soaring HUD v3** strictly inside `apps/web/src/soaring-hud/**` + session log (zero edits to `apps/web/src/flags/soaring-hud.ts`, `packages/core`, `packages/ui`, `ringworld-flight/`, `flight-autopilot/`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills):

1. **Glide-Ratio (`L/D`) & Thermal Lift Advisor (`model.ts`, `boot.ts`):**
   - Added pure `classifyLiftAdvisor()` (`Thermal Lift` / `Ridge Glide` / `Descend`), instantaneous `actualLD`, and live estimated `glideRangeM` (`AGL * effectiveLD`) onto `SoaringSnapshot`.
   - Rendered compact WCAG 2.2 AA (`>= 4.5:1`) `[data-sh-lift-advisor]` coaching bar inside `.aw-sh-panel` alongside live O'Neill Cylinder Envelope readout (`g(h)`, `0.85 R` ceiling headroom, and Option B `Land Strip` vs `Glass Window Strip` banner normalizing even `6` & odd `3` bands -> `3L+3W`).
2. **Built-In Standalone 8-State `:where(:has(...))` Bottom-Center Yield (`boot.ts`, `soaring-hud.browser.test.ts`):**
   - Exported `#5106`-clean `SOARING_HUD_CSS` (zero `!important`) with equal-specificity `body:where(:has(...))` progressive bottom-yield rules matching `#3053` & `#3093` (`14px` calm / empty `.aw-p-audio-captions` -> `64px` bare captions toggle -> `68px` toast -> `112px` bare captions + toast -> `116px` 1 pill -> `152px` 2 pills -> `162px` 1 pill + toast -> `198px` 2 pills + toast) + `.aw-sh-panel` `max-height: calc(100vh - 220px); overflow-y: auto;`.
3. **1-Click Copy Flight Telemetry Snapshot (`model.ts`, `boot.ts`):**
   - Added `formatSoaringTelemetrySnapshot()`, `getTelemetrySnapshotText()`, `copyTelemetrySnapshot()`, and WCAG AAA (`#f8fafc` on `#075985`) **Copy** button (`button[data-sh-action="copy-snapshot"]`, `opts.copyText` -> Clipboard API -> `execCommand` textarea fallback with `finally` removal, `!stopped` guard, polite `aria-live` `[data-sh-copy-status]`, reset timer cleared in `stop()`).

## Verification

- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `./node_modules/.bin/biome check apps/web/src/soaring-hud/`: **PASS (4 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (0 errors)**
- `@arcward/web` Node Vitest (`soaring-hud.test.ts`, `skeleton/flags.test.ts`, `skeleton/bundle-diet.test.ts`): **PASS (3/3 files, 13/13 tests, 1.42 s)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/soaring-hud/soaring-hud.browser.test.ts`): **PASS (1/1 file, 3/3 tests, 26 ms)** — verifies `0 px` bounding-box overlap across all 8 bottom-center HUD states (empty captions, toast-only, bare toggle ± toast, 1-pill ± toast, 2-pill ± toast) + WCAG AA contrast on Lift Advisor & Copy button
- `./node_modules/.bin/vite build apps/web`: **PASS (1,814 modules, 1.55 s)**
