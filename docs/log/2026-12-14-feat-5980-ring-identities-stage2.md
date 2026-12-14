# 2026-12-14 — deterministic ring identities, stage 2 (#5980)

- **Issue:** `#5980` (`Closes #5980`)
- **Contributor:** `[antigravity (light)]`
- **Branch:** `antigravity/feat-5980-ring-identities-stage2`

## Scope

Strictly inside `packages/worldgen/src/identity/**`, `tools/bench/src/gallery/**`, and this log (zero `packages/core` edits, zero `pnpm-lock.yaml` edits, zero committed PNG binaries).

## Plan

1. **Identity Engine Verification & Expansion (`packages/worldgen/src/identity/**`):**
   - Preserve descriptive/no-default-cost guarantees (`released addresses, saves, and goldens stay bit-identical`, default boot pays 0).
   - Verify & extend Stage 1 coverage (`drowned` + `garden` pilots) with full Stage 2 invariants (seam continuity, safe arrivals, reachable discovery, order-independent reproduction, within-family signature diversity) and evaluate/pilot remaining directions (`silent`, `fractured`, `twilight`) across multiple seeds each with a documented path.
2. **Pinned Identity Gallery & Blind Contact Sheet Runner (`tools/bench/src/gallery/**`):**
   - Add deterministic pinned identity scenes (comparable arrival viewpoints + a second sector per seed) and an unlabelled blind contact-sheet generator + matched-settings telemetry runner writing strictly to gitignored `.logs/bench/ring-identities/`.
3. **Stage 2 Live Metal 3 Capture & Blind `@verifier` Grouping:**
   - Capture Metal 3 unlabelled contact sheets + matched-settings generation, first-frame, memory, and visible-density numbers, collect `@verifier` blind grouping & cue descriptions before revealing the key, refine any confusing pairs, and run full `pnpm check --strict`.

## Measurements

_(Pending Stage 1 off-GPU checks and Stage 2 Metal 3 capture.)_
