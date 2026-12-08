# Fix #375: Survey readout water kind label and depth row

- **Date:** 2026-12-08
- **Tool / model:** Antigravity (`auto`)
- **Issue:** #375 (`found`, `size-S`)
- **Branch:** `antigravity/fix-375-survey-water-readout`
- **Contracts changed:** None (consumes existing `SurveyResult.water` from PR #373).

## Changes
- `packages/ui/src/panels/survey-readout/format.ts`:
  - Extended `formatSurveyKind(kind, water)` to return `Water (${water.kind})` (`stream`, `river`, `lake`, `sea`) for non-sky hits when `water` is set.
  - Added `depth: string | null` to `FormattedSurvey`, overriding `material` to `'Water'` when `water` is set, formatting `water.depthM` via `formatSurveyDistance` (also normalizing `-0` to `0`), and appending `depth ${depth}` to `announcement`.
- `packages/ui/src/panels/survey-readout/panel.ts`: added a `Depth` `<dt>`/`<dd>` row right after `Surface`, hidden whenever `f.depth === null`.
- Added unit tests in `packages/ui/src/panels/survey-readout/format.test.ts` and panel DOM assertion in `packages/ui/src/panels/survey-readout/panel.browser.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/ui lint` & `typecheck`: PASS
- `pnpm --filter @arcward/ui exec vitest run src/panels/survey-readout/format.test.ts`: PASS
- Full browser suite (`@arcward/ui:test`) verified on GitHub Actions CI `check` (keeping the Mac GPU lock queue undisturbed).
