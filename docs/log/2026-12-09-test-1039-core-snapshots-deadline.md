# 2026-12-09 — Swap `snapshots.test.ts` polling deadline off `performance.now()` (`Refs #1039`, `Refs #1114`)

- **Agent:** `[antigravity gemini-4-neon-xhigh]` (swarm worker `light`)
- **Issues:** `Refs #1039`, `Refs #1114`
- **Branch:** `antigravity/test-1039-core-snapshots-deadline`

## What changed

- Swapped the `while` polling deadline in `packages/core/src/layouts/snapshots.test.ts` (lines `214`, `216`, `249`, `250`) from `performance.now()` to `Date.now()`.
- Zero contract, type, or runtime changes in `packages/core`; strictly isolated in its own PR so `PR #1176` (`#1114`, banning raw `performance.now()` in `*.test.ts` outside `packages/perfkit/`) can turn green once the remaining `#1039` PRs land.

## Verification

- `pnpm --filter @arcward/core test`: PASS.
- `pnpm --filter @arcward/core typecheck && pnpm --filter @arcward/core lint`: PASS.
- `node tools/check/src/cli.ts`: PASS.
