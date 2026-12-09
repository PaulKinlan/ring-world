---
id: worldgen-lore
title: "Deterministic ring history, builder culture, procedural glyph script, and site inscriptions"
milestone: M4
wave: 17
package: packages/worldgen
owns:
  - packages/worldgen/src/lore/**
  - packages/worldgen/golden/1-dev/lore.json
depends_on:
  - core-contracts
  - rng
  - detmath
  - ringspec
  - worldgen-notable-features
critical_path: false
size: M
design:
  - 03-procedural-generation.md
  - 20-core-loop.md
  - 28-lore-and-discovery.md
  - 30-accessibility.md
---

## Goal

Generate a consistent, deterministic builder history, visual procedural glyph script, and per-site inscription data for every ring (plan `2026-12-09-future-milestones.md` Wave M4-D, `docs/design/28-lore-and-discovery.md`) inside `packages/worldgen/src/lore/**` behind `?flags=ring-lore`. From `RingSpec.seed`, `condition`, `light`, and `age`, every ring produces a coherent builder culture, failure timeline, and deterministic 24-concept glyph alphabet (water, station, rim, plates, breach, spinward, danger, return, etc.) so every ruin, sign, and buried vault on the same ring tells one consistent story—and repeated player surveys decode vocabulary words cleanly without ever hardcoding Niven names or blocking on Paul's `LO1` authored-thread choice.

## Consumes

- From `@arcward/core` (existing, zero changes): `Condition`, `LightScheme`, `RingPos`, `RingSpec`, `Seed`.
- From `@arcward/detmath` (existing): `clamp`, `dcos`, `dsin`, `smoothstep` (no banned `Math.*` calls).
- From `@arcward/rng` (existing): `Pcg32`, `deriveSeed`, `hash2`, `seed32`, `toUnit`.
- From `@arcward/worldgen` (existing): `RingContext` (`packages/worldgen/src/context/ring-context.ts`).
- From `@arcward/perfkit` (existing devDep): `measureBudget`.
- **Original-setting rule (`28-lore-and-discovery.md`):** Strictly original procedural concepts and terms throughout; zero borrowed book names, species, or lore.

## Produces

- Exported from `packages/worldgen/src/lore/index.ts` and additively re-exported from `packages/worldgen/src/index.ts`:
  - `RING_LORE_FLAG = 'ring-lore'`
  - `LoreConceptId`: fixed union of 24 universal ring-engineering concepts (`'water' | 'station' | 'rim' | 'plates' | 'sun' | 'breach' | 'spinward' | 'antispin' | 'north' | 'south' | 'depth' | 'foundation' | 'danger' | 'repair' | 'machine' | 'garden' | 'sea' | 'river' | 'vault' | 'gate' | 'signal' | 'origin' | 'fall' | 'quiet'`).
  - `BuilderGlyph`: deterministic visual vector stroke recipe (`readonly GlyphStroke[]` in normalized `[0, 1]^2` unit box, `2–5` clean geometric primitives—lines/arcs/dots—derived from the ring's culture symmetry family so every glyph on a ring shares one unmistakable calligraphic style and renders crisply in SVG or WebGPU decals).
  - `RingHistory`:
    - `cultureSeed: number`, `styleFamily: 'monolith' | 'lattice' | 'terraced' | 'radial'`
    - `ageBillionsY: number` (consistent with `condition` and native evolution depth in `12-living-world.md`)
    - `events: readonly HistoryEvent[]` (3–6 ordered ring-wide milestones, e.g. construction, garden zenith, plate stall / return-pump failure / sea drainage / breach, last maintenance cycle)
    - `glyphs: Readonly<Record<LoreConceptId, BuilderGlyph>>`
  - `SiteInscription`: deterministic short 2–5 glyph sequence + structured semantic payload (e.g. `['station', 'spinward', 'depth']` with quantized distance/bearing hint toward the nearest notable landmark or undercroft vault) plus per-concept decode confidence helper `decodeInscription(inscription, decodedSet)`.
  - `generateRingHistory(spec: RingSpec): RingHistory`
  - `generateSiteInscription(ctx: RingContext, history: RingHistory, siteId: string, pos: RingPos): SiteInscription`

## Steps

1. Write unit & golden tests first (`packages/worldgen/src/lore/lore.test.ts` and `golden.test.ts`):
   - Determinism & `golden/1-dev/lore.json` across all 5 presets (`bishop`, `small`, `tuned`, `orbital`, `great`) and open custom `ringClass` specs.
   - All 24 `LoreConceptId` glyphs have distinct non-empty normalized strokes strictly inside `[0, 1]^2` (zero `NaN`, zero degenerate zero-length strokes).
   - Coherence: `pristine` rings never generate catastrophic breach/collapse events; `failing`/`wrecked` rings always record at least one infrastructure failure consistent with `spec.light.kind` (e.g. shadow-plate stall only when `light.kind === 'squares'`).
   - Progressive decoding: `decodeInscription` masks unknown concepts cleanly (`?`) and reveals exact meaning monotonically as `decodedSet` grows.
   - CPU budget via `measureBudget` (`@arcward/perfkit`): `generateRingHistory` `< 0.25 ms` real (`2.5 ms` CI 10x cap); `generateSiteInscription` `< 0.05 ms` real (`0.5 ms` CI 10x cap).
2. Implement `packages/worldgen/src/lore/{types,glyphs,history,inscriptions,index}.ts` using `@arcward/detmath` only and commit `packages/worldgen/golden/1-dev/lore.json`.
3. Add additive re-exports in `packages/worldgen/src/index.ts` and verify full `@arcward/worldgen` Node + browser suites.

## Definition of done

- `node tools/check/src/cli.ts` passes (`layers, imports, determinism, task files, wgsl`).
- `@arcward/worldgen` `typecheck`, `lint`, and Node + Chromium tests pass with committed `golden/1-dev/lore.json`.
- `generateRingHistory < 0.25 ms` and `generateSiteInscription < 0.05 ms` verified via `measureBudget` and logged in `docs/log/YYYY-MM-DD-worldgen-lore.md`.
- Pure Layer 4 library (no visible UI/render change yet; zero default world regression); zero `packages/core` or `pnpm-lock.yaml` edits.

## Out of scope

- Authored cross-ring mystery fragments (awaiting Paul's `LO1` answer in `docs/questions/2026-12-09-survival-mode-and-tone.md`).
- Atlas script-decoder UI panel (`ui-script-decoder`, Wave M4-D) and 3D ruin inscription projection decals (`render-inscriptions`, Wave M4-D).
