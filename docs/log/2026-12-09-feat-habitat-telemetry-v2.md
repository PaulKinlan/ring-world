# 2026-12-09 — Habitat Telemetry v2: Active Generator Badge, Option B Strip Sensor, Live `tAt()` Solar Clock & Copy Astrophysics Card (`?flags=habitat-telemetry`)

- **Author:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-habitat-telemetry-v2`
- **Scope:** Strictly inside `apps/web/src/habitat-telemetry/{model,boot,habitat-telemetry.test,habitat-telemetry.browser.test}.ts` + this log file. Zero edits to `apps/web/src/flags/habitat-telemetry.ts`, `mcp-connect/`, `scenic-tour/`, `agent-explorer/`, `webmcp/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`. Zero new HUD pills; cold-boot bundle-diet unchanged.

## What Changed

1. **Active Generator & Habitat Mode Badge + Option B Strip Sensor (`model.ts`, `boot.ts`):**
   - Added `resolveGeneratorId(spec)` (`spec.generator ?? 'ring-v1'`) and `resolveHabitatModeLabel(spec)` (`O'Neill Option B (3L+3W)` / `O'Neill Option A (Solid)` / `Open Ring (<class>)`).
   - Added high-contrast `[data-ht-badge="generator"]` and live Option B `[data-ht-badge="strip"]` (`Land Strip k/N` vs `Window Strip k/N`, hidden on continuous/open rings) inside the existing expandable `Alt+Shift+Y` telemetry strip — zero new HUD pills and zero pill position changes (`top: 64px; left: 50%; transform: translateX(-50%)`).

2. **Live `tAt()` Solar Clock & `arcward:weather` Telemetry Row (`model.ts`, `boot.ts`):**
   - Added `computeSolarClock(dayFraction)` computing `HH:MM LT` and solar phase (*Dawn / Day / Twilight / Night*) from live `tAt(app.spec, pos, app.readCurrentView().timeS)` (with optional `readDayFraction` test seam).
   - Added `extractHabitatWeather(detail)` matching `WeatherHudSnapshot` (`windSpeedMps`, `precipKind`, `precipRate`, `severity`, `stormCellDistM`) and subscribed to `arcward:weather` on both `window` and `document` (detaching both cleanly in `stop()`).
   - Added `computeCoriolisShiftG(spec, spinwardSpeedMps)` computing spinward Coriolis weight shift `Δg = 2ωv_s / g_0`.

3. **1-Click "Copy Physics Card" Markdown Export (`model.ts`, `boot.ts`):**
   - Added `buildAstrophysicsMarkdownCard(snap)` and `controller.getPhysicsCardMarkdown()` formatting `R`, `C`, `g(h)`, `Coriolis Δg`, active `generator`, coordinates / strip / region, local solar clock, and weather state.
   - Added `button[data-action="copy-card"]` (`>= 4.5:1` WCAG 2.2 AA contrast, clipboard API + `execCommand('copy')` fallback) paired with a `role="status" aria-live="polite"` feedback slot inside the expanded strip.
   - Preserved WCAG 2.2 AA (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion: reduce`, `#5106`-compliant CSS, zero `innerHTML`, capture-phase `Escape`, and idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`15/15`, incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)**
- `biome check apps/web/src/habitat-telemetry/`: **PASS (`4` files, `0` issues)**
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`src/habitat-telemetry/habitat-telemetry.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`, `src/skeleton/bundle-diet.test.ts`): **4/4 files, 17/17 PASS (`1.14 s`)**
- `vite build apps/web`: **PASS (`1,574` modules, `1.30 s`)**
- Real Chromium (`--project chromium-isolated src/habitat-telemetry/habitat-telemetry.browser.test.ts`): verified during independent pre-verification + CI.
