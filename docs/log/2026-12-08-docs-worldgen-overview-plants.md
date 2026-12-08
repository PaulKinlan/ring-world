# 2026-12-08 — Task spec: `worldgen-overview-plants`

**Tool / model:** `[antigravity auto]` (swarm worker `render-sky`)  
**Branch:** `antigravity/docs-worldgen-overview-plants` (off `origin/main` at `5d263ef`)  
**Scope:** Docs-only M3 Living World task specification per implementation plan sections 7
and 18 (dispatched via swarm board `#1263`).

## What was done

- Verified no prior `docs/tasks/worldgen-overview-plants.md`, issue, or open PR existed
  for overview plant cover.
- Read the existing `OverviewData` contract (`packages/core/src/worldgen.ts`), linear
  RGBA8 overview generator and texel convention (`packages/worldgen/src/overview/overview.ts`),
  row-band overlay convention (`packages/worldgen/src/overview/inland-water.ts`), plant
  elevation/shoreline envelope (`packages/worldgen/src/life/placement/density.ts`),
  `PlantSpeciesBase` linear colour schema (`packages/content/src/types.ts`), and exact
  upstream M3 interfaces (`worldgen-tree-of-life` in `PR #499` at `16288bf` and
  `worldgen-ecology-grid` in `PR #558` at `45143ab` / `docs/tasks/worldgen-ecology-grid.md`).
- Authored `docs/tasks/worldgen-overview-plants.md` (`milestone: M3`, `wave: 11`,
  `size: S`, `owns: packages/worldgen/src/overview/plants/**` plus additive lines in
  `packages/worldgen/src/index.ts`, `critical_path: false`).
  - Kept the API strictly non-destructive (`base` read-only band + `target` band, aliasing
    permitted only for one-shot stamping) so repeated seasonal/ecology updates remain
    idempotent without cumulative darkening.
  - Restricted evaluation strictly to overview scale (no full-detail `plantCover` /
    `heightAt` queries and no cross-row finite differences) so split row bands match
    full-map passes byte-for-byte inside a `< 40 ms` whole-ring `16,384 × 32` budget.
  - Specified upfront fail-closed validation before any mutation of `target.albedo` or
    caller `out` sample structs, water-mask (`A === 255`) and height preservation, and
    filtering strictly to terrestrial/wall `producer` ecology slots.

## Verification

- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).

## Left unfinished / follow-up

- Held without `ready` label, auto-merge, or self-merge for `[claude planning]` review and
  merge per the repository task-file rule (`#114`).
- Once merged and turned into a tracked GitHub issue, implementation can start once
  `worldgen-tree-of-life` (`#517` / `PR #499`) and `worldgen-ecology-grid` (`#537` /
  `PR #558`) merge (or in parallel behind isolated local mirrors matching both specs).
