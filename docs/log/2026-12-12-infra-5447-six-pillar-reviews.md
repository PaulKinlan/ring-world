# Infra Wave 34 (`#5447`): Path-Triggered 6-Pillar Quality Review Matrix & Checklist Guards

- **Issue:** `#5447` (`Refs #5420`)
- **Branch:** `antigravity/infra-5447-six-pillar-reviews` (synced with `origin/main` @ `18f7965b8`)
- **Owns:** `docs/decisions/2026-12-12-six-pillar-review-matrix.md`, `docs/ops/review-checklist.md`, `tools/check/src/pr-quality-guards.ts`, `tools/check/src/pr-quality-guards.test.ts`, `docs/log/2026-12-12-infra-5447-six-pillar-reviews.md`

## Summary

1. **`docs/decisions/2026-12-12-six-pillar-review-matrix.md` (`Status: proposed`):**
   - Formalizes the path-triggered 6-Pillar Review Matrix (`correctness`, `performance`, `security`, `visual-fidelity`, `a11y-mobile`, `architecture-bloat`) while preserving the non-negotiable `#5351` invariant that **Correctness**, **Performance**, and **Security** verdicts remain mandatory on every PR's current head (even docs-only PRs).
2. **`docs/ops/review-checklist.md`:**
   - Documents concrete pass/fail checks per pillar grounded in `30-accessibility.md` (`>= 44x44` tap targets, `0.875rem` base HUD type, `390x844` above-the-fold layout, forced-colors `ButtonFace`/`ButtonText` & `:focus-visible` `Highlight`, `prefers-reduced-motion`, keyboard/AT parity), `33-visual-target.md` (serene-world restraint, light/tone continuity, no garish billboards or seams), and `40-security-and-agent-threat-model.md` (trust-boundary validation, XSS safety, cross-player MCP isolation).
3. **`tools/check/src/pr-quality-guards.ts` (`1102` LOC, reduced below `1109` frozen cap):**
   - Exported `ReviewPillar`, `pillarsForPaths(paths)`, and `formatReviewMatrixPrompt(paths)` with path normalization (Windows `\`, `./`, duplicates) and exact prefix matching (`packages/render/`, `assets/`, `*.wgsl`, `33-visual-target.md` / `34-rendering-architecture.md`, `packages/ui/`, `apps/web/src/`, `apps/web/index.html`, `30-accessibility.md`, plus code/config paths for `architecture-bloat`).
   - Compacted `LEGACY_MISSING_VIEWPORT_PASSES` with `buildRenderPassAllowlist()` preserving 1:1 parity across all `125` pre-existing entries (verified via `assert.deepStrictEqual` against `origin/main`) with zero allowlist expansion.
4. **`tools/check/src/pr-quality-guards.test.ts` (`14/14` PASS):**
   - Covers path triggers across render, assets/WGSL, web HUD, UI drawer, collector/MCP, worldgen, visual-target docs, docs-only PRs, Windows paths, shuffled order, near-miss prefixes, formatted prompt deduplication, and synthetic clean + failing regression suites for all 5 `checkPrQualityGuards` static checks.

## Sample Output (`formatReviewMatrixPrompt(['packages/render/src/sky/pass.ts', 'apps/web/src/hud/boot.ts'])`)

Emits headings `1. Correctness`, `2. Performance` (GPU timing/cold-boot cues), `3. Security`, `4. Visual Fidelity & Subtlety`, `5. Accessibility & Mobile Ergonomics` (`44x44`, `0.875rem`, `390x844`, `ButtonFace`/`ButtonText`, `prefers-reduced-motion`), and `6. Architecture & Anti-Bloat` with zero duplicate sections.

## Verification

- `pnpm --filter @arcward/tool-check typecheck`: PASS
- `pnpm --filter @arcward/tool-check lint` (`biome check .`, `65` files): PASS
- `pnpm --filter @arcward/tool-check test`: **`19/19` test files, `148/148` tests PASS** (`10.80s`; `pr-quality-guards.test.ts` `14/14` in `12 ms`)
- Final `pnpm install --frozen-lockfile --prefer-offline && TURBO_FORCE=true pnpm check --strict` recorded on PR receipt comment.
