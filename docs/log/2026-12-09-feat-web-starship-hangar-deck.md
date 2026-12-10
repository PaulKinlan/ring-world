# Log: 2026-12-09 — Arcward Starship Hangar & Orbital Flight Deck (`?flags=starship-hangar`, #3112)

Tool / Model: `[antigravity gemini-4-neon-high]`

## What was built

Implemented the opt-in **Arcward Starship Hangar & Orbital Flight Deck** behind `?flags=starship-hangar` (`0` edits to `packages/core` or other feature flags, strictly off and zero-cost on bare `/`):

- **`apps/web/src/flags/starship-hangar.ts`**: auto-discovered lazy `FeatureFlag` (`STARSHIP_HANGAR_FLAG = 'starship-hangar'`) dynamically importing `../starship-hangar/boot.ts` only when opted in.
- **`apps/web/src/starship-hangar/types.ts` & `model.ts`**:
  - Craft tier definitions (`Foot`, `Wing-Suit`, `Flycycle`, `Starship`) mapped to `@arcward/core` `CraftTier`.
  - Pure Mach-cone & boost-overdrive telemetry combiner (`computeHangarTelemetry`) integrating live `FLIGHT_OVERDRIVE_EVENT` (`@arcward/ui`), `subscribeCraftTelemetry` (`../craft/bridge.ts`), and fallback view altitude, with acoustic vacuum gating (`airDensity <= 0.02` -> `'vacuum'`, `machConeActive = false`).
  - Deterministic scenic teleport bookmark builder (`buildHangarBookmarks`) across Orbital Gates, Shade Squares, and Rim Spires with canonical `/r/...` (`toUntouchedAddress`) and `/w/...` (`toSharedAddress`) Arcward URLs via `@arcward/address` and `sectorOf(...)`, clamping banded habitat cylinder waypoints onto safe even land strips.
  - Collision-free `Alt+Shift+;` (`Semicolon`) hotkey guard (`shouldToggleStarshipHangarHotkey`, zero collisions across `apps/web/src` and `packages/ui/src`, explicitly rejecting `Alt+Shift+H` owned by `spin-horizon`) reusing shared `../keyboard-guards.ts` (`isEditableKeyTarget`, `isCleanViewActive`, foreign modal exclusion).
- **`apps/web/src/starship-hangar/boot.ts`**:
  - Single non-overlapping left-rail collapsible deck card (`left: 14px; top: 204px; z-index: 26`, clearing `.aw-top-right`, `mcp-connect`, `audio-compass`, `weather`, `.aw-top-left`, `expedition-journal`, `flight-autopilot`, and `fast-travel`) with `#5106`-clean `:has()` yield under `.aw-sky-patrol-hud:not([hidden])` (`top: 224px`), plus Clean View hiding (`html.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`).
  - Native centered `<dialog class="aw-hangar-dialog">` housing craft selector buttons (`aria-pressed`), Mach-cone & boost-overdrive readout + capacitor progressbar, category filter chips + search `<input class="aw-hangar-search">`, scenic teleport `"Jump"` actions, and `"Copy /r/"` / `"Copy /w/"` canonical link buttons.
  - Full UI guardrails: WCAG 2.2 AA (`>= 4.5:1`), `@media (forced-colors: active)` specificity parity (`Canvas`/`CanvasText`, `Field`/`FieldText`, `GrayText`, `ButtonFace`/`ButtonText`, `Highlight`/`HighlightText`, `:hover`, `:focus-visible`, `[aria-pressed="true"]`, `:disabled`/`[disabled]`), capture `Escape` + `stopPropagation()`, native `<dialog>` `'close'` sync, `getBoundingClientRect()` backdrop click, Clean View `focus()` suppression, zero `innerHTML`, and idempotent `stop()`.

## Verification

- `pnpm exec biome check --write apps/web/src/flags/starship-hangar.ts apps/web/src/starship-hangar/`: `6` files clean (`0` warnings, `0` fixes).
- `pnpm --filter @arcward/web exec tsc --noEmit`: `0` errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/starship-hangar/starship-hangar.test.ts`: `1/1` file, `6/6` tests passed.
- `node tools/check/src/cli.ts`: `16/16` checks passed.
- `pnpm --filter @arcward/web run build`: `1821` modules built in `1.49s`.
- `CI=1 pnpm --filter @arcward/web exec vitest run --project chromium-isolated --no-file-parallelism src/starship-hangar/starship-hangar.browser.test.ts`: `1/1` file, `1/1` test passed in `1.17s` (`64ms`).
