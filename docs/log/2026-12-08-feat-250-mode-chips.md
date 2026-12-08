# Session log — Live Altitude, Speed & Elevation Jump Chips in `@arcward/ui` Mode Panel (`#250`)

- **Date:** 2026-12-08
- **Agent:** `antigravity gemini-pro-next` (`player-controller`)
- **Issue:** Closes `#250`
- **Branch:** `antigravity/feat-250-mode-chips` (based on `origin/main` `d09afd0`)

## What changed

1. **`packages/ui/src/panels/mode/format.ts`** (new) & **`format.test.ts`** (new):
   - Pure zero-DOM helpers mirroring `@arcward/sim`'s fly-speed exponent bounds (`MIN_FLY_SPEED_LOG10 = 0`, `MAX_FLY_SPEED_LOG10 = 6`, `DEFAULT_FLY_SPEED_LOG10 = 1`): `clampFlySpeedLog10`, `stepFlySpeedLog10`, `formatModeSpeed`, `formatModeAltitude`, and `formatModeReadout`.
   - Formats walk mode as `<sector> · <alt>` (or whichever fields are available) and fly mode as `<speed> · h <alt> · <sector>` (falling back to the selected target speed exponent while hovering at `< 0.5 m/s`), returning `''` when empty so the chip stays hidden.
2. **`packages/ui/src/panels/mode/panel.ts`**:
   - Added a persistent inline readout chip (`<span class="aw-mode-readout" data-role="mode-readout" data-mode="..." aria-live="off">`) beside the `Walk | Fly` buttons, updated strictly in place via `setText`/`setAttr` without rebuilding DOM nodes or altering button indices `0`/`1`.
   - Added `/10` (`data-speed-step="-1"`) and `10×` (`data-speed-step="1"`) decade stepper buttons flanking the existing fly-speed preset chips (`10 m/s`..`1,000 km/s`). Clicking blurs focus so `Space` still ascends, steps the clamped exponent via `setFlySpeedLog10` when known (or when `adjustFlySpeedDecade` is omitted), and delegates relative decade steps to `adjustFlySpeedDecade(delta)` after manual wheel / keyboard (`[`, `]`, `-`, `=`) speed adjustments clear `selectedSpeedLog10` and `state.flySpeedLog10`.
   - Added the `Ridge 2 km` (`id: 'ridge-2km'`) elevation jump chip alongside the 6 existing hop presets (`ground`, `up-200m`, `up-5km`, `orbit-50km`, `fwd-10km`, `fwd-500km`).
   - Kept clean-view hiding automatic because the chip lives inside the existing `mode` panel under `.aw-clean`.
3. **`packages/ui/src/style.ts`**:
   - Appended `.aw-mode-readout` styling (`tabular-nums`, single-line ellipsis cap at `18rem`, walk-mode chip hidden on narrow viewports `@media (max-width: 520px)` to protect phone thumb zones).
4. **`packages/ui/src/types.ts`**:
   - Added optional `UiState` fields `altitudeM?: number`, `speedMps?: number`, and `flySpeedLog10?: number | undefined`.
   - Added `'ridge-2km'` to `DebugHopKind`.
   - Added optional `UiApi.adjustFlySpeedDecade?(delta: -1 | 1): void`.
5. **`apps/web/src/flags/ui-onboarding-and-privacy.ts`**:
   - Mapped `'ridge-2km'` to `{ kind: 'altitude', altM: 2_000 }`.
   - Clamped `setFlySpeedLog10` into `[MIN_SPEED_LOG10, MAX_SPEED_LOG10]` and synced `ui.update({ flySpeedLog10: clamped })`.
   - Wired `adjustFlySpeedDecade(delta)` to `app.adjustSpeed(delta * NOTCHES_PER_DECADE)`.
   - Derived seam-safe instantaneous `speedMps` from consecutive sim `view` events using `deltaPosS(lastViewPos, m.pos, spec.circumferenceM)` combined with `du` and `dh` (suppressed for `250 ms` after `debugHop` so async transport hops do not flash bogus velocity spikes) and forwarded `altitudeM: m.pos.h`.
6. **`packages/ui/src/panels/mode/panel.browser.test.ts`**:
   - Added `'ridge-2km'` to the verified hop chips, tested in-place `[data-role="mode-readout"]` DOM node reuse across walk/fly/speed/altitude transitions and `.aw-clean` containment under `toggleCleanView(true)`, and verified `/10` and `10×` decade stepping, blur, `[0, 6]` clamping, and relative delegation after a `wheel` event.

## Scope & disjointness

- Zero edits to `packages/core/**`, `packages/ui/src/{mount,format}.ts`, `perf-hud/`, `time/`, `ring-picker/`, `survey-readout/`, `touch-controls/`, or `mobile-menu/`.
- Zero new protocol message types (`@arcward/core` untouched).
- Cleanly aligned with `@arcward/sim`'s exported `MIN_SPEED_LOG10`, `MAX_SPEED_LOG10`, and `NOTCHES_PER_DECADE`.

## Checks & measurements

- `pnpm exec biome check` (7 touched code/test files): pass, 0 errors/warnings.
- `pnpm --filter @arcward/ui typecheck`: pass.
- `pnpm --filter @arcward/web typecheck`: pass.
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/ui exec vitest run --project node`: `7/7` files, `33/33` tests pass (`202 ms`; `src/panels/mode/format.test.ts` `4/4` in `11 ms`).
- `pnpm --filter @arcward/web build`: pass (`265 ms`).
- `pnpm --filter @arcward/ui exec vitest run src/panels/mode/panel.browser.test.ts src/mount.browser.test.ts`: `2/2` files, `22/22` tests pass (`4.02 s`; `mode/panel.browser.test.ts` `6/6` in `41 ms`; `ui panel mode: 0.0001 ms per frame` vs `0.2 ms` budget; `ui: 0.140 ms per update pass, 0.0093 ms per frame` vs `1.0 ms` budget).
- `pnpm --filter @arcward/ui exec vitest run src/a11y.browser.test.ts`: `3/3` tests pass (`188 ms`).
- `pnpm --filter @arcward/web exec vitest run src/flags/ui-onboarding-and-privacy.browser.test.ts`: `9/9` tests pass (`809 ms`).
