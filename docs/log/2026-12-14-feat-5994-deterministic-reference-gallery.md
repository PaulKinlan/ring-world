# 2026-12-14 — Wave 46 / Audit A04: Deterministic 24-World Reference Gallery (`#5994`)

- **Issue:** `#5994` (`Closes #5994`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/feat-5994-deterministic-reference-gallery`

## Scope

Strictly inside `tools/bench/src/gallery/**` (`types.ts`, `manifest.ts`, `manifest-shared.ts`, `manifest-worlds-a.ts`, `manifest-worlds-b.ts`, `resolve.ts`, `validate.ts`, `diff.ts`, `report.ts`, `report-helpers.ts`, `runner.ts`, `cli.ts`, `index.ts`, `gallery.test.ts`) and this log. Preserved all 7 existing `tools/bench/scenes/ref-*.ts` views and `tools/bench/package.json` untouched.

## What Was Built

1. **24 Distinct Deterministic Worlds (`manifest.ts`):**
   - Each of the 24 curated worlds has a unique `ringName` and unique `ringKey` (covering `small`, `tuned`, `great`, `orbital`, `closedCylinder`, `bandedCylinder`, `deepCylinder`, and `topopolis` across `ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `topopolis-v1`, and `terrainVersion: 1 | 2`).
   - All coordinates, elevations (`terrainHeightM`), water depths (`waterDepthM`), province styles, cave entrances (`starwell-rift-cave-mouth`, `deep-sanctum-cave-chamber`), and hero landmarks (`elder-monolith-ruins`) were verified against `@arcward/worldgen` before locking expectations.
   - Covers all 9 `#5994` contrast categories (`small-cylinders`, `great-rings`, `dense-forest`, `open-desert`, `bare-ridge`, `coast-water-submerged`, `caves`, `ruins-habitation`, `atmosphere-weather-life`) plus `ordinary-arrival` (`sable-horizon-arrival`) and `difficult-regression` (`cinder-ridge-difficult`).
   - Organized into opt-in subsets (`pilot` = 3, `quick` = 6, `full` = 24), plus `--id` and `--tags` selection, while keeping the 7 legacy `ref-*` baselines preserved cleanly in `PRESERVED_REFERENCE_VIEWS`.
2. **Independent World, Blank-Frame, Baseline & Render Gates (`resolve.ts`, `validate.ts`, `diff.ts`):**
   - `resolveGalleryEntryFacts` & `verifyGalleryEntryFacts` verify canonical address round-trip (`formatGalleryAddress` <-> `parseGalleryPlayableUrl`), `ringKey`, `ringClass`, `generator`, `terrainVersion`, province, elevation bounds, water/submerged expectations, camera pose, and nearby cave/landmark bearing/distance **before** comparing pixels (`world-drift` failure).
   - Wraps `compareGalleryImages` and `inspectUniformFrame` to surface distinct `'blank-frame'`, `'missing-baseline'` (never auto-written on compare), `'visual-regression'`, and `'unsupported-adapter'` failures.
   - Separates `software` vs `hardware` adapters strictly and requires `--update --reason "<explanation>"` for intentional baseline replacement (`manifest.json` provenance tracking).
3. **Contact Sheet, Diff Cards & CLI (`report.ts`, `runner.ts`, `cli.ts`):**
   - Generates `.logs/bench/gallery/<mode>/report.json`, `summary.md`, and `index.html` containing a tag-grouped contact sheet, per-view before/after/diff panels, playable links, exact rerun commands, coverage matrix, and expected vs observed facts.

## Commands

```bash
# Validate manifest uniqueness, 24 distinct worlds, all 9 coverage axes & world facts (0 Chromium)
node tools/bench/src/gallery/cli.ts --check

# List pilot / quick / full subsets
node tools/bench/src/gallery/cli.ts --list --subset pilot
node tools/bench/src/gallery/cli.ts --list --subset full

# Capture or compare (keeps baselines untouched on compare)
node tools/bench/src/gallery/cli.ts --subset pilot --mode hardware
node tools/bench/src/gallery/cli.ts --id starwell-rift-cave-mouth --mode hardware

# Intentional baseline replacement (requires non-empty --reason)
node tools/bench/src/gallery/cli.ts --id amber-hollow-great-arch --mode hardware --update --reason "Reviewed sky scatter update"
```

## Verification

- `node tools/bench/src/gallery/cli.ts --check`: `valid=true`, `entries=24`, `distinctWorlds=24`, `preservedRefs=7`, `9/9` coverage axes `PASS`.
- `pnpm --filter @arcward/tool-bench lint`, `typecheck`, `test:node` (`24/24` files, `152/152` tests, incl. `src/gallery/gallery.test.ts` `10/10` tests).
- **Stage 2 Live Apple Metal 3 Hardware Pilot (`apple · metal-3`, `isSoftwareAdapter=false`, artifacts under gitignored `.logs/bench/gallery/hardware/`):**
  - Switched `withPlaywrightCapturer` (`runner.ts`) from Vite dev `startBenchServer` to `startPrebundledBenchServer` with a fresh `context.newPage()` per capture after observing an initial Vite dev-mode `Failed to fetch dynamically imported module` failure on multi-view replay (`silver-spindle-closed-cyl`).
  - Baseline capture (`--subset pilot --mode hardware --update --reason "..."`): `passed=3, failed=0, missing=0, skipped=21`.
  - Replay compare (`--subset pilot --mode hardware`): `passed=3, failed=0, missing=0, skipped=21` in `11.5 s`:
    - `amber-hollow-great-arch` (`amber-hollow`, `great`): `pass`, `diff=0.01%`, first frame `148 ms`.
    - `silver-spindle-closed-cyl` (`silver-spindle`, `closedCylinder`): `pass`, `diff=0.00%`, first frame `117 ms`.
    - `starwell-rift-cave-mouth` (`starwell-rift`, `great`, `terrainVersion=2`): `pass`, `diff=1.34%`, first frame `142 ms`.
  - Single-ID compare (`--id starwell-rift-cave-mouth --mode hardware`): `passed=1, failed=0, missing=0, skipped=23` in `5.7 s` (first frame `140 ms`).
- Final exact-head strict receipt (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) recorded on PR `#6019`.
