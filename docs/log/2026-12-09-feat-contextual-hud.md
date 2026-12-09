# 2026-12-09 — `?flags=contextual-hud` Contextual Auto-Show HUD Declutter

- **Tool / Model:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-contextual-hud`
- **Track:** Concept Sweep Lens 1 #4 (`#2822`) — "the sky is the map — nothing in the way"

## What changed

- `apps/web/src/contextual-hud/rules.ts`: Pure state model (`defaultContextualHudState`, `evaluateContextualHud`) and collision-free `Alt+Shift+K` hotkey guard (`shouldToggleContextualHudPeek`, respecting IME, editable controls, open modals, and `.aw-clean` Clean View):
  - `thermals`: shown only when airborne (`mode === 'fly'`), soaring (`gliding === true`), or piloting an aerial craft (`flycycle` / `ship`).
  - `caves-hud`: shown strictly when subterranean `enclosure > 0.25`.
  - `weather-hud`: shown only during active precipitation (`precipKind !== 'none' && precipRate > 0.02`), approaching/squall fronts, nearby convective storm cells (`<= 25 km`), or gale winds (`>= 14 m/s`); stays hidden in vacuum or clear calm weather.
  - `craft` and `flight-deck`: shown only when mounted in an active craft tier (`suit`, `flycycle`, `ship`); hidden on foot (`none` / `null`).
  - `Alt+Shift+K`: toggles Peek-All override (`peekAll`) so explorers can inspect all active HUD telemetry on demand.
- `apps/web/src/contextual-hud/boot.ts`: Runtime controller (`attachContextualHud`) driving smooth opacity/collapse CSS transitions via `data-chud-*` attributes on `<html>` (never colliding with a panel's own `[hidden]` attribute, zero `innerHTML`, `#5106`-compliant CSS with `body:has(.aw-ui.aw-clean)` and zero `.aw-ui[hidden]`, `prefers-reduced-motion: reduce`, and `forced-colors: active`), replaying live snapshots via `RING_THERMALS_READY_EVENT` / `CAVES_HUD_READY_EVENT` / `WEATHER_PRECIP_HUD_READY_EVENT`, and showing a subtle WCAG 2.2 AA (`> 15:1`) clickable Peek pill only while `peekAll` is active.
- `apps/web/src/flags/contextual-hud.ts`: Lazy opt-in `?flags=contextual-hud` flag with zero bare `/` overhead and safe early teardown.
- `apps/web/src/contextual-hud/boot.test.ts`: 11 Node unit tests covering all 5 panel visibility rules, boundary thresholds (`enclosure === 0.25` vs `0.26`), vacuum/clear weather guards, `Alt+Shift+K` guard edge cases, live `sim` + `CustomEvent` + ring-swap transitions, `#5106` CSS compliance, and complete `stop()` cleanup.

## Verification

- `node tools/check/src/cli.ts`: PASS (14/14 checks incl. `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`)
- `biome check` (`4` files): PASS (`0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `apps/web/tsconfig.node.json`): PASS (`0` errors)
- Node Vitest (`apps/web`): **3/3 files, 19/19 tests PASS** (`src/contextual-hud/boot.test.ts` 11/11 in `5 ms`, `src/skeleton/flags.test.ts` 4/4, `src/flag-hub/catalog.test.ts` 4/4)
- `vite build apps/web`: PASS (`1.07 s`)
