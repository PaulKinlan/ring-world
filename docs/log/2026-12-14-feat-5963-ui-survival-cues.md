# 2026-12-14 — `ui-survival-cues` (`#5963`, Wave 48 M5)

## Summary

Reworked `packages/ui/src/panels/survival/` from an always-on vitals HUD into the cue-first layer of Design 75 SM3, plus the **Check yourself** view, **Always show meters** toggle, and **Blackout** screen:

- **`mountSurvivalCues(root, opts): SurvivalCuesApi` (`panel.ts`):**
  - Dormant with zero DOM nodes and zero `<style>` injection until activated (`SURVIVAL_HUD_EVENT` with `active: true`, `openCheckYourself()`, or `showBlackout()`).
  - Default cue-only HUD (`alwaysMeters: false`): hides permanent meters during calm exploration and shows `.aw-survival-cue-bar` once per downward threshold crossing (`half`, `quarter`, `tenth`) with a non-colour tier token (`NOTICE`, `WARN`, `URGENT`), border distinction (`solid` / `dashed` / `double`), short text line, body/audio caption, and polite `aria-live="polite"` screen-reader announcement.
  - **Check yourself** view (`openCheckYourself(open?)`): displays Water, Food, Warmth, Air, Health (with `OK`/`LOW`/`CRIT` badges), Ambient Temperature, Air density, Pack summary (`formatPackSummary`), Drink/Eat/Rest controls, Close button, and **Always show meters** (`setAlwaysMeters(on)`, `data-aw-kind="toggle"`).
  - **Blackout** view (`showBlackout(wakeLabel)` + automatic on `needsRespawn || hazards.incapacitated`): displays `"You blacked out"` + pack reminder + `"Wake at <wakeLabel>"` CTA (`data-action="respawn"`).
  - **`mountSurvivalPanel(host)`:** compatibility wrapper (`defaultAlwaysMeters: true`) preserving `#1330` lazy-panel & M3–M6 showcase contracts.
- **Zero `@arcward/sim` imports:** plain-data event contracts only (`types.ts`).

## Accessibility & CSS (`styles.ts`)

- Preserves 5-selector `.aw-clean` hiding, `100dvw` clamp, `--aw-*` tokens, zero `!important`, `prefers-reduced-motion: reduce`, `prefers-reduced-transparency: reduce`, `prefers-contrast: more`, `forced-colors: active`, and `44px` `(pointer: coarse)` touch targets.
- `note on ?flags=survival`: panel stays dormant until activated by `SURVIVAL_HUD_EVENT` behind `?flags=survival`; page boot wiring belongs to `web-survival-start` (`#5967`).

## Verification (Off-GPU Stage 1; Chromium Stage 2 queued)

- `pnpm --filter @arcward/ui typecheck`: passed.
- `pnpm --filter @arcward/ui lint`: `Checked 327 files in 93ms. No fixes applied.`
- `pnpm --filter @arcward/ui test:node`: `72 passed (72)` files / `365 passed (365)` tests in `1.02s`.
- Full off-GPU strict check (`pnpm check --strict --browser=none`) and Stage-2 Chromium `measureBudget` (`< 0.01 ms` dormant, `< 0.1 ms` active) + WCAG AA contrast run recorded on the PR.
