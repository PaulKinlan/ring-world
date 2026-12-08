# 2026-12-08 — Task spec: `worldgen-tree-of-life` (M3)

- **Tool / model:** Antigravity (`gemini-pro-next`, `@render-trees`)
- **Branch:** `antigravity/docs-worldgen-tree-of-life` (branched from `origin/main` `ae0d2ba`)
- **Scope:** Docs-only PR authoring the approved M3 living-world task spec [`docs/tasks/worldgen-tree-of-life.md`](../tasks/worldgen-tree-of-life.md) per `docs/plan/2026-12-08-implementation-plan.md` line 706 and `docs/design/12-living-world.md`.

## Notes & alignment with repo conventions

- Placed ownership under `packages/worldgen/src/life/tree-of-life/**` (plus additive export lines in `packages/worldgen/src/index.ts`) to match the existing repository layout (`packages/worldgen/src/life/placement/` and `packages/worldgen/src/life/shapes/`).
- Kept Layer 4 boundaries intact (`packages/worldgen/AGENTS.md`): emits deterministic `uint32` `nameSeed` values instead of importing `@arcward/address`, uses `@arcward/detmath` + `@arcward/rng` strictly (no host `Math.*` transcendentals), and derives pigments/traits continuously from `RingSpec.star.colorRGB`, `luminositySun`, `gravityG`, `oceanFraction`, `light`, and `condition` without switching on `ringClass` or `starClass` ids (`decision 2026-12-08-open-ring-classes`).
- Accounted for `RingSpec.strangeness` not yet existing in `@arcward/core` by deriving a deterministic fallback via `deriveSeed(spec.seed, 'biosphere:strangeness')` (plus optional override) until a separate additive `contract` PR lands per `2026-12-08-province-strangeness-per-ring` and `2026-12-08-life-strangeness-per-ring`.
- Checked Euler-buckling gravity scaling figures from `docs/design/12-living-world.md` (`h / h0 = (g / g0)^(-1/3)`): `0.3^(-1/3) = 1.4938` (`~1.49x`), `1.0^(-1/3) = 1.0000`, `1.5^(-1/3) = 0.8736` (`~0.87x`).
- Verified existing `PlantSpecies` (`TreeSpecies | GroundcoverSpecies`) schema in `packages/content/src/types.ts` so generated terrestrial producer flora feeds straight into `growTree` without breaking M1 contracts or goldens (default runtime stays untouched; `?flags=tree-of-life` gates follow-up worker/render activation).

## Verification

- `node tools/check/src/cli.ts` — passed (`repo checks passed: layers, imports, determinism, task files, wgsl`).
