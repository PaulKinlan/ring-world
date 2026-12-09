# 2026-12-09 — Deterministic Ring History, Calligraphic Glyph Script & Site Inscriptions (`#1266`, `worldgen-lore`)

- **Agent:** `[antigravity gemini-flash-next]` (swarm worker `light`)
- **Task / Issue:** `docs/tasks/worldgen-lore.md`, `Closes #1266` (`milestone: M4`, `wave: 17`)
- **Branch:** `antigravity/feat-worldgen-lore`

## What changed

1. **Types & closed concept catalog (`packages/worldgen/src/lore/types.ts`):**
   - Defined `RING_LORE_FLAG = 'ring-lore'`, the fixed 24-concept `LORE_CONCEPT_IDS` / `LoreConceptId`, `BUILDER_STYLE_FAMILIES` (`monolith`, `lattice`, `terraced`, `radial`), normalized `[0, 1]^2` `GlyphStroke`, `BuilderGlyph`, `HistoryEvent`, `RingHistory`, `SiteInscription`, and `DecodedInscription`.
2. **Deterministic calligraphic script (`packages/worldgen/src/lore/glyphs.ts`):**
   - `generateCultureGlyphs(cultureSeed, styleFamily)` deterministically builds 24 mutually distinct `[0, 1]^2` vector stroke recipes (`2–5` lines/arcs/dots, strictly finite and non-degenerate) tailored to the ring's `styleFamily` using pure arithmetic, `@arcward/detmath`, and `@arcward/rng`.
3. **Coherent ring history (`packages/worldgen/src/lore/history.ts`):**
   - `generateRingHistory(spec)` produces seed-deterministic culture seeds, ages, ordered milestones (`3–6` events monotonically ordered oldest-to-recent), and failure timelines coherent with `spec.condition`, `spec.light.kind`, and `spec.oceanFraction` (`pristine` never suffers breach/collapse; `plate-stall` appears only on `squares` rings; zero borrowed external names; zero `ringClass` branching).
4. **O(1) site inscriptions & progressive decoder (`packages/worldgen/src/lore/inscriptions.ts`):**
   - `generateSiteInscription(ctx, history, siteId, pos, opts?)` runs an O(1) seam-safe deterministic anchor-lattice query (or optional caller-supplied landmark list) yielding 2–5 glyphs referencing the nearest landmark/vault, quantized distance (`km`), and cardinal ring bearing (`spinward` / `antispin` / `north` / `south` / `local`).
   - `decodeInscription(inscription, decodedSet)` masks unknown concepts as `'?'` and reveals meanings monotonically as `decodedSet` grows.
5. **Additive barrel exports & goldens (`packages/worldgen/src/{lore/index.ts,index.ts}`, `golden/1-dev/lore.json`):**
   - Added alphabetical re-exports cleanly between `./life/tree-of-life/index.ts` and `./overview/inland-water.ts` in `packages/worldgen/src/index.ts`.
   - Added Node & Chromium golden tests (`lore.test.ts`, `golden.test.ts`, `golden.browser.test.ts`) + committed `golden/1-dev/lore.json`.

## Verification & measurements

- `pnpm -s biome check` on `@arcward/worldgen`: `147/147` files (`0` errors, `0` warnings).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`).
- `pnpm -s turbo run typecheck lint --affected`: `6/6` PASS (`@arcward/worldgen`, `@arcward/sim`, `@arcward/web`).
- `@arcward/worldgen` Node tests (`lore.test.ts` `3/3`, `golden.test.ts` `1/1`, full Node `34 passed | 1 skipped (35)`, `214 passed | 1 skipped (215)`):
  - `generateRingHistory`: **`55.67 us/call`** normalised (`factor 1.00`, budget `250 us` — `4.5x` headroom)
  - `generateSiteInscription`: **`3.02 us/call`** normalised (`factor 1.00`, budget `50 us` — `16x` headroom)
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/lore/golden.browser.test.ts`: **`1/1` PASS** (`1.09 s`).
- `pnpm --filter @arcward/web build`: `506` modules built in `424 ms`.
