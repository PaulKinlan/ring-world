# 2026-12-09 — Motor & Input Accessibility Controls (`30-accessibility.md`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-a11y-motor-controls`
- **Track:** Concept Sweep Lens 1 #5b (`#2822` + `docs/design/30-accessibility.md`)

## What changed

- `packages/ui/src/panels/a11y-settings/types.ts` + `public.ts`:
  - Added backward-compatible optional motor & input fields to `A11yPreferences` (defaulted in `DEFAULT_A11Y_PREFERENCES` and validated/normalized in `normalizeA11yPreferences`, persisted cleanly in `arcward.a11y.v1` localStorage):
    - `holdToToggleInput?: boolean` (default `false`): Hold-vs-Toggle Sprint & Survey
    - `surveyAimAssist?: 'off' | 'gentle' | 'wide'` (default `'off'`, `0°` / `4°` / `9°` via `surveyAimAssistDeg()`)
    - `oneHandedPreset?: 'standard' | 'left-hand' | 'right-hand'` (default `'standard'`)
  - Applied/cleared `data-aw-hold-toggle`, `data-aw-survey-assist`, and `data-aw-one-handed` tokens in `applyA11yPreferencesToHost()`.
- `packages/ui/src/panels/a11y-settings/panel.ts`:
  - Added a WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `prefers-reduced-motion` + `forced-colors` **Motor & Input** section inside the Accessibility & Comfort `<dialog>` with:
    - **Toggle Sprint & Survey (instead of Hold)** button (`aria-pressed`)
    - **Survey Aim-Assist Snap Radius** segmented buttons (`Off` / `Gentle` / `Wide` + degree readout)
    - **One-Handed Keyboard Preset** segmented buttons (`Standard` / `Left-Hand` / `Right-Hand` + live layout hint)
  - Full `Reset` restoration, `aria-live="polite"` announcements, and clean `destroy()` teardown.
- `apps/web/src/a11y-settings/boot.ts`:
  - Extended `preferencesEqual()`, `applyDocumentAccessibilityTokens()`, and `clearDocumentAccessibilityTokens()` for live cross-tab storage sync and document-root `data-aw-hold-toggle`, `data-aw-survey-assist`, and `data-aw-one-handed` attributes.
- Tests updated across `packages/ui/src/panels/a11y-settings/{a11y-settings.test.ts,a11y-settings.browser.test.ts}` and `apps/web/src/a11y-settings/boot.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (14/14 checks)
- `biome check` (`7` files): PASS (`0` issues)
- `tsc --noEmit` (`packages/ui`, `apps/web` browser & node): PASS (`0` errors)
- `@arcward/ui` Node Vitest (`a11y-settings`, `workbench`, `workbench-m3-m6`): **3/3 files, 12/12 tests PASS** (`371 ms`)
- `@arcward/ui` Chromium Vitest (`a11y-settings.browser.test.ts`): **1/1 file, 3/3 tests PASS** (`486 ms`, `dormant = 0.00002 ms`, `active = 0.00758 ms` vs `0.150 ms` budget)
- `@arcward/web` Node Vitest (`a11y-settings/boot.test.ts`, `flags/a11y-settings.test.ts`): **2/2 files, 10/10 tests PASS** (`onChange = 0.00051 ms/event`)
- `vite build apps/web`: PASS (`917 ms`)
