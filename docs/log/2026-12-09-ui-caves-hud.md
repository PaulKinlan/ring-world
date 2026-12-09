# 2026-12-09 — `ui-caves-hud` (issue #1699)

Tool / model: `[antigravity gemini-flash-next]`

## What was done

Implemented the dormant Wave M3-D subterranean depth, rock enclosure, nearest skylight/starwell shaft distance & bearing, flooded-chamber warning, and `Shift+C` suit-headlamp HUD panel (`?flags=caves-lighting`, `id: 'caves-hud'`, `area: 'bottom-left'`, `order: 35`) under `packages/ui/src/panels/caves-hud/`:

- `packages/ui/src/panels/caves-hud/types.ts`: Pure Layer-6 contract & formatting (`CAVES_HUD_EVENT`, `CAVES_HUD_READY_EVENT`, `CAVES_HUD_ACTION_EVENT`, `FLOODED_CHAMBER_THRESHOLD_M = 0.35`, `normalizeCavesHudDetail`, `deriveCaveHazard`, `formatCaveDepthReadout`, `formatShaftDistance`, `formatChamberSummary`).
- `packages/ui/src/panels/caves-hud/panel.ts`: Auto-discovered dormant panel (`el.hidden = true`, zero child nodes, zero injected `<style>`, zero `render()` work until active); builds accessible enclosure meter (`role="meter"`), depth/status header, nearest shaft bearing readout, chamber status subline, and `Toggle Headlamp` / `Ping Shaft` buttons on first activation (`zero innerHTML`), respecting WCAG 2.2 AA (`>= 4.5:1`), `forced-colors: active`, `prefers-reduced-motion: reduce`, `--aw-scale`, and Clean View (`.aw-clean`).
- `packages/ui/src/panels/caves-hud/caves-hud.test.ts`: Node unit tests for clamping, hazard derivation, and readouts.
- `packages/ui/src/panels/caves-hud/caves-hud.browser.test.ts`: Real Chromium discovery, dormant zero-cost checks, `arcward:caves-hud-ready` handshake, WCAG contrast verification (`>= 4.5:1`), `forced-colors` / `prefers-reduced-motion` / `--aw-scale` / `.aw-clean`, interactive headlamp/ping dispatch, throttled `aria-live="polite"`, and `measureBudget` timing.
- `packages/ui/src/index.ts`: Added alphabetical barrel re-exports for `./panels/caves-hud/types.ts` after `PR #1605` landed on `origin/main`.
- `docs/tasks/ui-caves-hud.md`: Wave 18 M3 task spec.

## Checks & measurements

- `pnpm biome check --write packages/ui/src/panels/caves-hud/ packages/ui/src/index.ts`: passed cleanly (`biome` formatted cleanly).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`.
- `pnpm --filter @arcward/ui exec vitest run --project node`: `35 passed (35)` files / `138 passed (138)` tests (after merging `origin/main@9856fa4f`).
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/caves-hud/caves-hud.browser.test.ts src/a11y.browser.test.ts src/layout-overlap.browser.test.ts src/mount.browser.test.ts`: `4 passed (4)` files / `35 passed (35)` tests in `5.90 s`:
  - `[ui-caves-hud] update: raw=0.0035 ms norm=0.0035 ms/update (factor 1.00, real budget 0.15 ms)`
  - `ui panel caves-hud: raw=0.0001 ms, norm=0.0001 ms/frame (runner 1.00x)` (budget `< 0.2 ms/frame`)
- `pnpm turbo run typecheck lint --affected`: passed across `5` packages (`//`, `@arcward/audio`, `@arcward/render`, `@arcward/ui`, `@arcward/web`).
- `pnpm --filter @arcward/web build`: succeeded cleanly (`715 ms`).

## Unfinished / Next

- Ready PR merges cleanly on `main`; optional follow-up wire inside `apps/web/src/flags/caves-lighting/` to dispatch `arcward:caves-hud` and listen for `arcward:caves-hud-action` belongs to a separate `#web` task.
