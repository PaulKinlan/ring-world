# 2026-12-14 Fix `#6206` — Standalone Vitest / Package Runs vs Parallel GVS Install

**Author:** `[antigravity player-controller]`
**Issue:** `#6206` (`bug`, `size-S`, `found`)
**Branch:** `antigravity/fix-6206-vitest-playwright-install-race`

## Goal

Prevent standalone Vitest browser runs and standalone package `pnpm test` / `pnpm test:browser` / `pnpm build` commands from racing against concurrent `pnpm install` runs mutating the shared Global Virtual Store (`enableGlobalVirtualStore`).

## Investigation (In Progress)

- Auditing `tools/check/src/pkg-run.ts`, `tools/check/src/dag/runner.ts`, `tools/check/src/gvs-install.ts`, `packages/testkit/src/provider.ts`, and `docs/ops/worktree-install.md`.
- Baseline target constraints: no root `package.json` or `pnpm-lock.yaml` edits (`No infrastructure changes here`), keep `packages/testkit` at Layer 0, and stay within god-file LOC ratchets.
