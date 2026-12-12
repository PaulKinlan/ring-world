# 2026-12-11 — `#5234` Replace hardcoded 528-byte mock frame uniform buffers with `FRAME_UNIFORMS_BYTES`

**Tool / model:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
**Issue:** `#5234` (`Closes #5234`)
**Branch:** `antigravity/fix-5234-mock-frame-uniforms-bytes`

## What changed

Replaced every hardcoded `size: 528` mock `frameUniforms` GPU buffer literal in `@arcward/render` Node tests with `FRAME_UNIFORMS_BYTES` from `@arcward/core` (now `560` bytes after `#5204` / `PR #5215`):

- `packages/render/src/clouds/lifecycle.test.ts` (line 132)
- `packages/render/src/models/pass.test.ts` (line 197)
- `packages/render/src/models/wasm.test.ts` (line 119 — bonus third occurrence found by repo-wide grep)

Confirmed zero remaining hardcoded `528`-byte mock `frameUniforms` literals in any `*.test.ts` file across the repository, and zero overlap with `PR #5191` (`renderer.test.ts`) or `#5207` (`frame/uniforms.ts`).

## Checks run

- `pnpm exec biome check` on all 3 edited test files — PASS
- `pnpm --filter @arcward/render typecheck` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/lifecycle.test.ts src/models/pass.test.ts src/models/wasm.test.ts` — PASS
- `pnpm check --browser=none` — PASS
