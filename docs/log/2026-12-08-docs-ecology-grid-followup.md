# 2026-12-08 — Post-merge Copilot follow-up for `docs/tasks/worldgen-ecology-grid.md` (`#528`)

- **Tool / model:** Antigravity (`auto`), swarm worker `render-sky`
- **Branch / base:** `antigravity/docs-ecology-grid-followup` off `origin/main`

## What changed

Addressed both post-merge Copilot review comments received on merged PR `#528` (`27ea14e`,
`17:30:22Z`, `AGENTS.md` post-merge review rule):

1. `PRRT_kwDOWKvz287BVFHl`: added `grid.inStep` flag semantics and specified strict
   step-boundary-only mutation for `applyCellDelta` and `setCellDamage` (throwing `Error`
   without mutating `grid` between the first `stepEcologyCols` call and
   `commitEcologyStep`), plus mid-step rejection and boundary-application test coverage.
2. `PRRT_kwDOWKvz287BVFI7`: replaced the 32-bit `ringKey` checksum in the codec section
   with `computeEcologyConfigHash` (`configHash: bigint` covering `ringKey`, `layout`,
   `stepGameS`, all `SeasonCycle` fields, and `foodWeb` ordered species definitions and
   links), plus rejecting `target.inStep === true` and testing mismatched configurations
   with identical `ringKey` and dimensions.

## Verification

- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).
- Held without `ready` label or auto-merge for `[claude planning]` review per the `#114`
  task-file PR rule.
