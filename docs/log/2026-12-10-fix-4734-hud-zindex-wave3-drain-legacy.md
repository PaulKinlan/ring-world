# 2026-12-10 — Drain 8 Remaining `z-index: 10..14` Pills from `LEGACY_HUD_Z_ALLOWLIST` (`Refs #4734` Wave 3)

- **Tool / Model:** Antigravity (`auto` / `render-taa`)
- **Branch:** `antigravity/fix-4734-hud-zindex-wave3-drain-legacy`
- **Issue:** `Refs #4734` (Wave 3 follow-up after `#4742`, `#4744`, `#4755`)

## What I Did

Migrated the last 8 non-effect `apps/web/src/` HUD pill modules onto the canonical HUD stacking ladder (`0..9` world, `var(--aw-z-hud-pill, 15)` resting pill, `var(--aw-z-hud-popover, 50)` open drawer/popover) and drained all 8 entries out of `LEGACY_HUD_Z_ALLOWLIST` in `tools/check/src/hud-z-ladder.ts`:

| Module | Before | After | Notes |
| --- | --- | --- | --- |
| `apps/web/src/digging/boot.ts` | `.aw-digging-hud` `12`, `.aw-digging-reticle` `11` | `.aw-digging-hud` `var(--aw-z-hud-pill, 15)`, `.aw-digging-reticle` `9` | Reticle is a `pointer-events: none` world overlay (`0..9`). |
| `apps/web/src/habitat-telemetry/boot.ts` | `.aw-ht-root` `14` | `var(--aw-z-hud-pill, 15)` rest / `var(--aw-z-hud-popover, 50)` open | Lifts on `:has(.aw-ht-strip:not([hidden]))` / `:has([aria-expanded="true"])`. |
| `apps/web/src/perf-profiler/boot.ts` | `.aw-pp-root` `12` | `var(--aw-z-hud-pill, 15)` rest / `var(--aw-z-hud-popover, 50)` open | CSS-only in `boot.ts` (100% disjoint from `#4753`'s `toggle.ts`); lifts on `:has(.aw-pp-card:not([hidden]))` / `:has([aria-expanded="true"])`. |
| `apps/web/src/photo-mode/ui.ts` | `.aw-photo-overlay` `12` | `var(--aw-z-hud-pill, 15)` | Interactive photo bar controls inside overlay. |
| `apps/web/src/scale-guide/overlay.ts` | `.aw-scale-guide-bar` `11` | `var(--aw-z-hud-pill, 15)` | World SVG stays `z-index: 6`. |
| `apps/web/src/sky-patrol/overlay.ts` | `.aw-sky-patrol-hud` `10` | `var(--aw-z-hud-pill, 15)` | World SVG stays `z-index: 5`. |
| `apps/web/src/starwell-beams/boot.ts` | `.aw-sw-hud` `12` | `var(--aw-z-hud-pill, 15)` | Top telemetry pill. |
| `apps/web/src/survival/field-hud.ts` | `.aw-sf-trigger` `14` | `var(--aw-z-hud-pill, 15)` | Modal already uses `<dialog>` Top Layer. |

Tightened `tools/check/src/hud-z-ladder.ts` `LEGACY_HUD_Z_ALLOWLIST` from **11** entries down to **only the 3 inert `pointer-events: none` full-screen effect overlays**:
- `apps/web/src/photo-studio/boot.ts` (`.aw-ps-stage`, `z-index: 38`, hidden at rest)
- `apps/web/src/quick-jump/boot.ts` (`.aw-qj-veil`, `z-index: 16`)
- `apps/web/src/weather/profiles.ts` (`.aw-weather-flash`, `z-index: 18`)

Updated `tools/check/src/hud-z-ladder.test.ts` to assert the exact 3-key legacy allowlist and use `weather/profiles.ts` for the legacy-cap overflow test.

## Verification

- `pnpm --filter @arcward/tool-check run lint` (`49` files) & `pnpm --filter @arcward/web run lint` (`968` files): PASS (0 errors, 0 warnings)
- `pnpm --filter @arcward/tool-check run typecheck` & `pnpm --filter @arcward/web run typecheck`: PASS
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`18/18` repo checks including `hud-z-ladder` with 3-entry `LEGACY_HUD_Z_ALLOWLIST`)
- `pnpm --filter @arcward/tool-check exec vitest run src/hud-z-ladder.test.ts --repeats 10`: PASS (`1/1` file, `9/9` tests × 10 repeats in `1.34 s`)
- `pnpm check --browser=none --no-shared-browser`: PASS in `26 s` (`7/7` Turbo tasks, `0 cached`; `@arcward/tool-check:test:node` `12/12` / `94/94`, `@arcward/web:test:node` `270/270` / `1,536/1,536`, `@arcward/web:build` PASS)
- Full uncached `[chromium-slot]` `pnpm check`: **`pnpm check passed on f5effbc0d in 64 s`** (`18/18` repo checks in `3.0 s`; `@arcward/web` `lint` `969` files, `typecheck`, `build`, `test:node` **`270/270` files / `1,538/1,538` tests** in `12.5 s`; `@arcward/web:test:browser` uncached in `47.1 s`: `chromium-isolated` **`96/96` files / `256/256` tests**, `vitest.copy.config.ts` **`22/23` files / `72/74` tests** with pre-existing `skeleton-shared.browser.test.ts` skip).
