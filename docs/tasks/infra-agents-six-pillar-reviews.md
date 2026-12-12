---
id: infra-agents-six-pillar-reviews
title: "Path-triggered 6-Pillar Quality Review Matrix and deterministic review checklist guards"
milestone: M4
wave: 34
package: tools/check
owns:
  - docs/decisions/2026-12-12-six-pillar-review-matrix.md
  - docs/ops/review-checklist.md
  - tools/check/src/pr-quality-guards.ts
  - tools/check/src/pr-quality-guards.test.ts
depends_on: []
critical_path: false
size: S
design: [08-performance-and-observability.md, 09-parallel-development.md, 30-accessibility.md, 33-visual-target.md, 40-security-and-agent-threat-model.md]
---

## Goal

Eliminate blind spots in visual subtlety, mobile/accessibility ergonomics, and architectural bloat during high-velocity multi-agent reviews (umbrella `#5420`, Wave B). Formalize a path-triggered 6-Pillar Quality Review Matrix — (1) Correctness, (2) Performance, (3) Security, (4) Visual Fidelity & Subtlety, (5) Accessibility & Mobile Ergonomics, and (6) Architecture & Anti-Bloat — in a `proposed` decision record and concise `docs/ops/review-checklist.md`, and add deterministic path-to-pillar routing + extended static PR quality guards in `tools/check/src/pr-quality-guards.ts`.

## Consumes

- `tools/check/src/pr-quality-guards.ts` (`checkPrQualityGuards`, existing `LEGACY_*` allowlists)
- `tools/check/src/snapshot.ts` (`readSnapshotText`, `readSnapshotStrippedCode`)
- `docs/decisions/0000-template.md` and `tools/check/src/decisions.ts` (Rule 4 decision header lint: `Status: proposed`)
- `docs/design/30-accessibility.md`, `docs/design/33-visual-target.md`, `docs/design/40-security-and-agent-threat-model.md`

## Produces

- `docs/decisions/2026-12-12-six-pillar-review-matrix.md`:
  - Decision record (`Status: proposed`, following `0000-template.md`) defining the 6 pillars, path triggers, pass/fail criteria, and how reviewers select only applicable pillars per PR
- `docs/ops/review-checklist.md`:
  - Actionable per-pillar review runbook with concrete checks (e.g. Pillar 4: serene-world subtlety, no garish billboards/clutter, sky/horizon tone balance; Pillar 5: `>= 44×44` tap targets, `0.875rem` base HUD type, forced-colors `ButtonFace`/`ButtonText`, `390×844` above-the-fold layout, reduced-motion & keyboard/screen-reader parity; Pillar 6: single-responsibility modules, zero duplicated registries, lazy-load isolation)
- `tools/check/src/pr-quality-guards.ts`:
  - `ReviewPillar = 'correctness' | 'performance' | 'security' | 'visual-fidelity' | 'a11y-mobile' | 'architecture-bloat'`
  - `pillarsForPaths(paths: readonly string[]): ReviewPillar[]` — deterministic path-trigger classifier mapping changed repo files to mandatory review pillars (`packages/render/**` / `assets/**` -> includes `visual-fidelity` & `performance`; `packages/ui/**` / `apps/web/src/**` -> includes `a11y-mobile`; `apps/collector/**` / `packages/mcp/**` -> includes `security`; all code PRs -> `correctness` + `architecture-bloat`)
  - `formatReviewMatrixPrompt(paths: readonly string[]): string` — emits a compact Markdown checklist block for reviewers/PR templates
  - Keeps all 5 existing `checkPrQualityGuards` static checks passing with zero allowlist expansion
- `tools/check/src/pr-quality-guards.test.ts`:
  - Unit tests covering `pillarsForPaths`, `formatReviewMatrixPrompt`, and regression coverage for all existing `checkPrQualityGuards` checks

## Steps

1. Read `docs/decisions/0000-template.md` and `tools/check/src/pr-quality-guards.ts` to align exact conventions and avoid duplicating existing checks.
2. Write unit tests first in `tools/check/src/pr-quality-guards.test.ts` verifying:
   - Path triggers across `packages/render/src/sky/pass.ts`, `apps/web/src/hud/boot.ts`, `packages/ui/src/drawer.ts`, `apps/collector/src/router.ts`, `packages/worldgen/src/terrain/height.ts`, and `docs/design/33-visual-target.md`.
   - `formatReviewMatrixPrompt` returns deterministic pillar headings and concrete verification cues with zero duplicate items.
   - Existing `checkPrQualityGuards` guards (cloud pass-order collisions, `applySharedColorViewport`, `encode()` `performance.now()`, `ring.gen`, worldgen non-PoT wrap, forced-colors buttons) pass on synthetic valid fixtures and catch synthetic regressions.
3. Implement `pillarsForPaths` and `formatReviewMatrixPrompt` in `tools/check/src/pr-quality-guards.ts`.
4. Author `docs/decisions/2026-12-12-six-pillar-review-matrix.md` (`Status: proposed`) and `docs/ops/review-checklist.md`.
5. Run `pnpm --filter @arcward/tool-check test`, `node tools/check/src/cli.ts`, and `pnpm check --strict`.

## Definition of done

- `docs/decisions/2026-12-12-six-pillar-review-matrix.md` passes `checkDecisions` (`Status: proposed`) and `docs/ops/review-checklist.md` documents all 6 pillars with concrete pass/fail checks.
- `pillarsForPaths` and `formatReviewMatrixPrompt` are exported from `tools/check/src/pr-quality-guards.ts` and fully unit-tested in `pr-quality-guards.test.ts`.
- Zero expansion of any `LEGACY_*` allowlist in `pr-quality-guards.ts`.
- `pnpm --filter @arcward/tool-check test` and `pnpm check --strict` pass; work logged in `docs/log/YYYY-MM-DD-infra-agents-six-pillar-reviews.md`.

## Out of scope

- Modifying root `AGENTS.md` (unrequested `AGENTS.md` edits wait for Paul / planning agent).
- Static bundle/LOC/flag-count/dead-code ratchets (`infra-check-anti-bloat-ratchets`).
- Automated visual screenshot capture (`infra-visual-pr-diff-gallery`, Wave 35).
