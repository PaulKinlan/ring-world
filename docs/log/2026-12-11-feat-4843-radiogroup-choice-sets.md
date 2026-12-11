# 2026-12-11 — Give single-choice button sets `radiogroup` / `radio` roles and arrow-key navigation (`#4843`)

- **Tool / Model:** Antigravity (`gemini-flash-next`)
- **Issue:** [#4843](https://github.com/PaulKinlan/ring-world/issues/4843)
- **Branch:** `antigravity/feat-4843-radiogroup-choice-sets`

## What changed

- [`packages/ui/src/radiogroup.ts`](../../packages/ui/src/radiogroup.ts) (exported via [`packages/ui/src/core/public.ts`](../../packages/ui/src/core/public.ts)): Added shared `wireRadioGroup(row, opts)` utility that:
  - Marks the row `role="radiogroup"` (with accessible `aria-label` and progressive `focusgroup="radiogroup inline wrap"` when supported by the runtime).
  - Marks each option `role="radio"` + `aria-checked`, strips `aria-pressed`, and manages roving `tabIndex` (`0` on the checked radio or first enabled fallback when 0-of-N are active, `-1` on siblings).
  - Handles `ArrowRight` / `ArrowDown` / `ArrowLeft` / `ArrowUp` / `Home` / `End` wrapping across enabled visible radios, restoring keyboard focus even if an option click handler blurs pointer clicks.
- [`packages/ui/src/style.ts`](../../packages/ui/src/style.ts): Updated selected button, `data-aw-kind="choice"` radio-dot, `--aw-kind-knob`, and `@media (forced-colors: active)` selectors to match `[aria-checked="true"]` alongside `[aria-pressed="true"]`, and added `.aw-radio-row` inline wrap layout for radio sub-rows inside mixed control rows.
- Converted every `data-aw-kind="choice"` and Options single-choice set to `role="radiogroup"` / `role="radio"` + `aria-checked` + roving `tabindex` + arrow navigation:
  - [`packages/ui/src/panels/mode/panel.ts`](../../packages/ui/src/panels/mode/panel.ts): `Movement` (`Walk` / `Fly`) and `Fly speed presets` (nested cleanly inside their parent rows so `Craft` toggle and `/10` / `10×` steppers stay outside the `radiogroup`).
  - [`packages/ui/src/panels/craft/panel.ts`](../../packages/ui/src/panels/craft/panel.ts): `Craft tier` (`None` / `Suit` / `Flycycle` / `Ship`), keeping `Calm roll` as an `aria-pressed` toggle.
  - [`packages/ui/src/panels/options/panel.ts`](../../packages/ui/src/panels/options/panel.ts): `Graphics quality` (both 2-tier and 4-tier), `UI Scale`, `Movement Mode`, and `Keyboard Layout`, updating `[aria-checked="true"]` focus lookup in `showQualityRow()` while keeping all `[data-opt-toggle]` switches on `aria-pressed`.
  - [`apps/web/src/skeleton/bare-launchers.ts`](../../apps/web/src/skeleton/bare-launchers.ts) & [`apps/web/src/webmcp/capabilities.ts`](../../apps/web/src/webmcp/capabilities.ts): `Personal craft tier`, `Flight autopilot mode`, and `World tools` (`Dig` / `Draw` / `Build`), loading `wireRadioGroup` dynamically from `@arcward/ui` (`0 B` cold-boot static impact preserved) and reading `aria-checked="true"` alongside `aria-pressed` / `data-active` in WebMCP capability reporting.
- Tests:
  - Added [`packages/ui/src/radiogroup.test.ts`](../../packages/ui/src/radiogroup.test.ts) (Node suite).
  - Updated [`packages/ui/src/a11y.browser.test.ts`](../../packages/ui/src/a11y.browser.test.ts) to verify `[aria-checked]` booleans, roving `tabindex === 0` count per visible `radiogroup`, accessible group labels, and zero `[aria-pressed]` on `role="radio"` or `data-aw-kind="choice"`.
  - Updated [`packages/ui/src/mount.browser.test.ts`](../../packages/ui/src/mount.browser.test.ts), [`packages/ui/src/panels/mode/panel.browser.test.ts`](../../packages/ui/src/panels/mode/panel.browser.test.ts), [`packages/ui/src/panels/craft/panel.browser.test.ts`](../../packages/ui/src/panels/craft/panel.browser.test.ts), [`packages/ui/src/panels/options/panel.browser.test.ts`](../../packages/ui/src/panels/options/panel.browser.test.ts), and [`apps/web/src/skeleton/bare-launchers.browser.test.ts`](../../apps/web/src/skeleton/bare-launchers.browser.test.ts) with `radiogroup` / `radio` / `aria-checked` / arrow-key assertions.

## Checks

- Uncached full workspace + Chromium `pnpm check` on merged commit `3f1d89714`:
  - `pnpm check passed on 3f1d89714 in 101 s` (`0 cached, 7 total` node/lint/typecheck/build + `0 cached, 2 total` browser tasks)
  - `repo checks`: 19/19 passed (`2.5 s`)
  - `@arcward/ui:lint`: Checked 273 files (`374 ms`), `@arcward/ui:typecheck`: PASS, `@arcward/ui:test:node`: 67 passed (67) / 330 passed (330) (`1.84 s`)
  - `@arcward/ui:test:browser` (Chromium): 55 passed (55) / 306 passed (306) (`5.60 s`)
  - `@arcward/web:lint`: Checked 1176 files (`1247 ms`), `@arcward/web:typecheck`: PASS, `@arcward/web:build`: built in `8.00 s`, `@arcward/web:test:node`: 319 passed (319) / 1864 passed (1864) (`23.47 s`)
  - `@arcward/web:test:browser` (`chromium-isolated`): 108 passed (108) / 323 passed (323) (`49.95 s`); `vitest.copy.config.ts`: 22 passed | 1 skipped (23) / 72 passed | 2 skipped (74) (`11.86 s`)
- Prior off-GPU run (`1ad66d6b1`): `pnpm check passed on 1ad66d6b1 in 11 s` (`--browser=none`, `19/19` repo checks, `@arcward/web` 306 passed / 1,771 tests, `@arcward/ui` 67 passed / 329 tests on `cc15b0e7c`).
