# 2026-12-08 — Fix #886: Raise `pr.yml` job timeout from 15 to 20 minutes

- **Tool / Model:** Antigravity (Gemini 4 Neon) (`@bank-lip`)
- **Issue:** Closes #886
- **Branch:** `antigravity/fix-886-pr-ci-timeout`

## Change

- Bumped `.github/workflows/pr.yml:14` `timeout-minutes` from `15` to `20`, matching `.github/workflows/main.yml:12`, so PRs touching all three GPU-heavy packages (`@arcward/render`, `@arcward/web`, `@arcward/tool-bench`) under `pnpm check --concurrency=3` on SwiftShader are no longer killed cleanly at 15 minutes right before `@arcward/render:test` finishes.

## Verification

- `node tools/check/src/cli.ts`: PASS
- Verified `.github/workflows/pr.yml` syntax and parity with `.github/workflows/main.yml`.
