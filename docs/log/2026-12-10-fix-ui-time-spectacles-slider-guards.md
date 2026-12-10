# 2026-12-10 — fix(ui/time): guard sparse/malformed spectacles, cap count, clamp speed slider overflow & release pointer capture on destroy

Tool/model: `antigravity gemini-4-neon` (`m2-world`)

## What was found

Auditing the bare-`/` Time panel (`packages/ui/src/panels/time/panel.ts`):

1. **Sparse/malformed `spectacles` slot-index mismatch & throw (`syncSpectacles`):**
   - Nullish or malformed entries ahead of valid spectacles caused `spectacleButtons[i]` / `spectacleTargets[slot]` index misalignment (`slot = i` vs `spectacleButtons.push(btn)`).
   - Non-string `item.label` threw `TypeError` on `item.label.toLowerCase()`, non-array `items` or all-invalid lists left an empty `.aw-time-spectacles` container visible, and oversized spectacle arrays had no cap.
2. **Speed slider overflow accidentally pausing the game (`speed` `input` handler):**
   - Out-of-range slider values (e.g., `speed.value = "999"`) passed `10 ** 999 = Infinity` through `sliderToScale`, which `sanitizeTimeScale` mapped to `0` (pausing simulation) instead of clamping to `[0, 5]` (`1x..100,000x`).
3. **Sub-epsilon `wrapDayFraction` & mid-drag `destroy()` pointer capture:**
   - `wrapDayFraction` could return `-0` or `1` on sub-epsilon negative inputs; `destroy()` cleared `dragging` without releasing active pointer capture, and `render()` did not optional-chain `state.ring?.spectacles`.

## What was changed

- `packages/ui/src/panels/time/panel.ts`:
  - Exported `MAX_TIME_SPECTACLES = 12` and added `filterValidSpectacles()` validating array shape, non-empty string `kind`/`label`, and bounded length, keeping `spectacleButtons`/`spectacleTargets` contiguous and hiding `.aw-time-spectacles` whenever empty.
  - Clamped `speed` input values to `[0, 5]` before `sliderToScale`.
  - Hardened `wrapDayFraction` (`wrapped >= 1 || wrapped === 0 ? 0 : wrapped`), optional-chained `state.ring?.spectacles`, and released active pointer capture in `destroy()`.
- `packages/ui/src/panels/time/panel.test.ts`:
  - Added regression tests covering sparse/malformed spectacles, `MAX_TIME_SPECTACLES` capping, all-invalid hiding, `speed.value = "999" / "-5"` clamping, `-1e-18` wrapping without `-0`, and mid-drag `destroy()` pointer-capture release.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/time/`: 0 issues.
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project node`: full `@arcward/ui` Node suite PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/time/panel.browser.test.ts`: real Chromium PASS.
