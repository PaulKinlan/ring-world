# First-Minute Arrival & Playability Benchmark (#5981)

- **Date:** 2026-12-14
- **Issue:** `#5981`
- **Owner:** `@render-post` (`[antigravity gemini-4-hydrogen]`)
- **Design / Feedback Refs:** [First-time player feedback (2026-12-11)](../reviews/2026-12-11-first-time-player-feedback.md), `#5979`, `#5993`, `#5994`

## Scope

Implemented a Layer-8 first-minute arrival and playability benchmark strictly inside `tools/bench/src/first-minute/**` (zero `@arcward/*` workspace imports, zero edits to `tools/bench/package.json` or production hot paths):

1. **`types.ts` & `signals.ts`:**
   - Evaluates the 5 arrival signals inside a `60 s` window:
     - `firstFrame` (non-blank canvas luminance range `>= 0.04` and std-dev `>= 0.008`, catching `no-adapter`, `shell-timeout`, `blank-canvas`, `page-error`).
     - `firstPlayableMovement` (strips automatic arrival camera motion, separates `inputAtMs` and `responseLatencyMs`, catches `no-effective-input`).
     - `visibleLandmark` (projects First Light target into viewport + verifies decoded PNG ROI contrast, catching `occluded-landmark`, `off-screen-target`, `target-too-small`, `no-target-generated`).
     - `reachableDiscovery` (starting walk movement only, catches `steep-slope-blocked`, `water-or-chasm-blocked`, `too-far-in-60s`, `movement-stalled`, `non-starting-capability-used`).
     - `firstInteraction` (requires a real gameplay acknowledgement; explicitly ignores menu opens and classifies menu-only runs as `menu-only-no-gameplay-ack`).
   - Missing or failed events keep `latencyMs: null` (never fabricated as `60,000 ms`) and remain in the denominator of `successFraction`.
2. **`cohort.ts` & `runner.ts`:**
   - Fixed cohort matrix (`FIRST_MINUTE_SAMPLES`) separating `default-launch` (`/`), `random-arrival`, `deep-link`, `gallery-ref` (`#5994`), `cold` vs `warm` cache, `desktop` (`1440x900@2x` keyboard) vs `phone` (`390x844@3x` touch, labeled `emulated: true`), `repeats: 3` noise baseline, and two explicit negative controls (`control-occluded-landmark`, `control-no-effective-input`).
   - Reuses `browserLaunchOptions`, `startBenchServer`, and `decodePng` without injecting hero cameras or unlocking travel.
3. **`stats.ts`, `report.ts` & `cli.ts`:**
   - Computes per-cohort `p50Ms`, `p95Ms`, `iqrMs`, `successFraction`, failure breakdown, IQR-derived proposed regression thresholds, worst-3 arrival diagnoses linked to `#4827`–`#4834` / `#5979`, `#5993` feature-cost separation, Markdown table output, and `escapeHtml`-sanitized HTML output.

## Verification

### Off-GPU Checks (`--browser=none`)

- Pending full `pnpm check --strict --browser=none` run after commit.

### Live Metal 3 Baseline Matrix

- Pending `[chromium-slot]` live desktop + emulated phone baseline run (`node tools/bench/src/first-minute/cli.ts`) and full `pnpm check --strict`.
