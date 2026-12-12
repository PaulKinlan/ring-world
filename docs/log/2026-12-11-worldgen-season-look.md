# 2026-12-11 — `worldgen-season-look` (#5206)

- **Agent / Model:** Antigravity (`gemini-4-neon-high`)
- **Branch:** `antigravity/feat-5206-worldgen-season-look`
- **Task:** `docs/tasks/worldgen-season-look.md` (issue `#5206`, design `docs/design/62-the-land-through-the-year.md`)
- **Visible effect:** Pure library in `@arcward/worldgen` with no visible effect on its own (wired into the game later by `web-season-look` `#5211`).

## What was built

- [`packages/worldgen/src/ecology/season-look.ts`](../../packages/worldgen/src/ecology/season-look.ts):
  - `SeasonPlace`, `createSeasonPlace()`, `seasonPlaceInto(ctx, sNorm, uNorm, groundM, out)` (allocation-free wrapper over `climateInto` using a module-level `ClimateSample` scratch struct).
  - `seasonLookInto(cycle, timeS, place, out)` (pure, deterministic, allocation-free evaluation using `evalSeasonForcing` and `@arcward/detmath` only — zero host `Math.sin`/`Math.cos`/`Math.hypot`/`Math.exp`/`Math.pow`).
  - Staged with an isolated local mirror matching in-flight `PR #5215` (`contract-season-look` `#5204`, `packages/core/src/season-look.ts`) bit-for-bit; ready to swap to `@arcward/core` imports as soon as `#5215` lands on `main`.
- Exported `SeasonPlace`, `createSeasonPlace`, `seasonPlaceInto`, `seasonLookInto` from `packages/worldgen/src/ecology/index.ts` and `packages/worldgen/src/ecology/public.ts` (re-exported by `@arcward/worldgen`).
- [`packages/worldgen/src/ecology/season-look.test.ts`](../../packages/worldgen/src/ecology/season-look.test.ts) & [`packages/worldgen/golden/1-dev/season-look.json`](../../packages/worldgen/golden/1-dev/season-look.json):
  - Golden values for one ring per class (`bishop`, `great`, `orbital`, `small`, `tuned`) at 8 phases of the year (`GOLDEN_UPDATE=1` supported).
  - Verifies temperate progression (spring bloom -> summer green -> mid-autumn amber -> late-autumn shedding -> winter bare + snowy + lowered snow line), hot dry place (zero snow year-round, strong summer dryness), weak-season rings (within `0.05` of neutral across all phases and places), determinism, positive/negative year-end wrap, non-finite input safety, in-place mutation, and `measureBudget` `< 2 µs` budget.
- Recorded the chosen thresholds in `docs/design/62-the-land-through-the-year.md` ("As built (`worldgen-season-look`, #5206)").

## Thresholds chosen

| Quantity | Formula / Thresholds |
| --- | --- |
| Season strength | `0.60 * smoothstep(2.2, 6.5, tempAmpC) + 0.30 * smoothstep(0.14, 0.28, insAmp) + 0.10 * smoothstep(0.10, 0.22, wetAmp)` |
| Leaf lag | `pi / 6` rad (`30°`, 1/12 year) behind seasonal forcing so flush follows warming and drop follows cooling |
| Cold dormancy | `1 - smoothstep(4.0, 18.0, meanTempC - tempAmpC)` combined with lagged growth (`-0.70..0.20`) and lagged temp (`-1..10 °C`) |
| Autumn turn | `seasonStrength * coldDormancy * smoothstep(0.10, 0.85, -phaseCos) * smoothstep(-0.65, 0.15, -phaseSin) * smoothstep(0.05, 0.45, rawLeaf)` |
| Snow (choice SL1) | `seasonStrength * smoothstep(-1.0, 4.0, -localTempC) * smoothstep(0.12, 0.38, seasonalWetness)` (`+1 °C` onset, `-4 °C` full) |
| Grass dry | `seasonStrength * smoothstep(14.0, 30.0, localTempC) * smoothstep(0.15, 0.72, 1 - seasonalWetness) * (1 - snow)` |
| Spring bloom | `seasonStrength * smoothstep(0.15, 0.85, phaseCos) * smoothstep(-0.35, 0.35, phaseSin) * smoothstep(2.0, 10.0, localTempC) * (1 - smoothstep(26.0, 36.0, localTempC)) * smoothstep(0.10, 0.35, seasonalWetness)` |
| Snow line shift | `(tempDeltaC / 0.0065) * seasonStrength`, clamped to `±3000 m` |

## Measurements & verification

- `measureBudget` (`10_000` calls × 7 rounds, 2 warmups, Node): **`0.468 µs/call` raw (`0.366 µs/call` normalized, runner factor `1.37`)** — >4× faster than the `2.0 µs` budget.
- `season-look.test.ts`: `7/7` PASS (`77 ms`), `biome check` (`0` warnings), `@arcward/worldgen` `typecheck` PASS.
- `pnpm check --browser=none`: recorded on PR once completed; full `pnpm check` after swapping to `@arcward/core` when `PR #5215` merges.
