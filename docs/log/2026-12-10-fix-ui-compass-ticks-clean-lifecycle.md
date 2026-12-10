# 2026-12-10 — fix(ui/compass): guard sub-degree tick infinite loop/OOM, float drift, offset overflow & panel Clean View/lifecycle

Tool/model: `antigravity gemini-4-neon` (`m2-world`)

## What was found

Auditing the bare-`/` Spinward Compass Tape panel (`packages/ui/src/panels/compass/`):

1. **Sub-degree infinite loop & OOM in `buildCompassTicks` (`format.ts`):**
   - `buildCompassTicks(1e-20)` looped forever because `-180 + 1e-20 === -180` in IEEE-754 float64.
   - `buildCompassTicks(0.0001)` allocated 7.2M tick objects (OOM).
   - Incremental `raw += stepDeg` accumulated floating-point drift on fractional steps (missing exact `45°`/`540°` ticks).
   - `MAJOR_LABELS[wrapped]` used bare bracket lookup without `Object.hasOwn`.
2. **Overflow in `compassTapeOffsetPx` (`format.ts`):**
   - Extreme finite `pxPerDeg` (e.g., `1e308`) caused `(h + 180) * px` to overflow to `Infinity`, returning `-Infinity` and writing invalid `translate3d(-Infinitypx, 0, 0)` CSS transforms.
3. **Clean View, ref-counted head style & lifecycle hardening (`panel.ts`):**
   - `panel.ts` injected an inline `<style>` tag inside each mounted panel root without `destroy()` cleanup and only checked `.aw-ui.aw-clean` (missing `[hidden]`, `html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `@media (prefers-reduced-motion: reduce)`, and full `forced-colors` surface rules).
   - `syncHeading` accessed `state.address.look?.[0]` without guarding nullish `state.address` or non-array `look`.

## What was changed

- `packages/ui/src/panels/compass/format.ts`:
  - Exported `COMPASS_MIN_STEP_DEG = 1` and `COMPASS_MAX_TICKS = 721`.
  - Replaced incremental `raw += stepDeg` with bounded integer-indexed stepping (`-180 + i * stepDeg`), rejecting `stepDeg < COMPASS_MIN_STEP_DEG`, normalizing `-0 -> 0`, and using `Object.hasOwn(MAJOR_LABELS, wrapped)`.
  - Guarded non-finite `offset` in `compassTapeOffsetPx` with fallback to default `COMPASS_PX_PER_DEG` / `COMPASS_VIEW_WIDTH_PX`.
- `packages/ui/src/panels/compass/panel.ts`:
  - Exported `COMPASS_STYLE_ID` and `COMPASS_CSS` with ref-counted `<style>` injection in `document.head`, zero `!important`, full 5-selector Clean View + `[hidden]`, `@media (prefers-reduced-motion: reduce)`, and trailing `@media (forced-colors: active)`.
  - Guarded malformed `state.address` / non-array `look` in `syncHeading` and added idempotent `destroy()` with post-destroy `render()` no-op.
- `packages/ui/src/panels/compass/format.test.ts` & `packages/ui/src/panels/compass/panel.test.ts`:
  - Added regression tests covering `1e-20` / `0.0001` sub-degree guards, `1°` (`721` ticks) and `7.5°` drift-free stepping, overflow fallback, CSS contract, ref-counted head styles, malformed `address`/`look`, and `destroy()`.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/compass/`: 0 issues.
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors.
- `node tools/check/src/cli.ts`: 17/17 PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project node`: full `@arcward/ui` Node suite PASS.
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/compass/panel.browser.test.ts`: real Chromium PASS.
