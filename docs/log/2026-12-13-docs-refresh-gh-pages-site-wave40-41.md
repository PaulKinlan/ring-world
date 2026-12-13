# 2026-12-13 — Refresh Static GitHub Pages Homepage (`main:/docs`) for Waves 38–41

- **Tool / Model:** `[antigravity gemini-4-neon-high]`
- **Branch:** `antigravity/docs-refresh-gh-pages-site-wave40-41`
- **Scope:** Curated Architecture, Research, and Home highlights in `tools/site/{pages-home,pages-research}.ts` + regenerated deterministic static outputs in `docs/{index,architecture,research,decisions}/index.html` (`0 B` client JS, zero GitHub Actions).

## What changed

1. **`tools/site/pages-home.ts`** (`547 <= 600` LOC):
   - Featured newly landed Design 71 (Offline Nano Banana 3 PBR Asset Forge), Design 72 (Spore-Style Procedural Uniqueness + Pillar 1A `#5671` `MorphologyGenome`), and Design 73 (Wave 41 Lean Zero-Dep Build & Worktree Architecture) across Home and Architecture specs.
   - Added the landed 4-level WebGPU Toroidal Terrain Material Clipmap (`-52.5%` on steep cliffs, `-30.1%` coastal, `0.059 ms/frame` amortized compute baking, `17/17` parity, `#5623`) and the Design 72 / 73 Living Uniqueness & Lean Tooling section (highlighting `MorphologyGenome`, `-52.7 kB` gz virtual flag manifest cold-boot diet to `110.7 kB`, and Wave 41 zero-dep build architecture).
2. **`tools/site/pages-research.ts`** (`339 <= 600` LOC):
   - Updated bare `/` cold-boot gzip KPI from `159.6 kB` to **`110.7 kB`** (`<= 115 kB` ratchet, `+0 B` client JS from `docs/`).
   - Added landed Toroidal Terrain Clipmap (`-52.5% / -30.1%`) and Bare `/` Virtual Flag Manifest (`-52.7 kB` manifest / `-30.6%` net) wins to the Design 64 ABBAABBA Hill-Climbing Scoreboard.
   - Added Design 70 §2.6 3-way **Fixed-Width `v128` SIMD vs. Relaxed SIMD** determinism policy (`0` Relaxed SIMD for cross-browser `0-ULP` parity) and Wave 38 empirical benchmark suite coverage (`sim`, `audio`, `render`, `math/light/ringspec`, `collector`).
3. **Regenerated Static Pages (`docs/{index,architecture,research,decisions}/index.html`)**:
   - Rebuilt via `node tools/site/build.ts` (`154` accepted decisions, `71` design docs, `6` changelog entries).

## Verification (Zero Chromium)

- `node tools/site/build.ts --check`: PASS (byte-identical match)
- `node --test tools/site/build.test.ts`: PASS (`6/6` tests in `179 ms`, zero `<script>`, zero inline styles, zero broken relative links, zero local path leaks)
- `TURBO_FORCE=true pnpm check --strict --browser=none`: recorded on committed HEAD.
