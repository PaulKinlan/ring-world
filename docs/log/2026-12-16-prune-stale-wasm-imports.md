# 2026-12-16 — Prune stale `climate-kernel.wasm` from `LEGACY_ALLOWED_WASM_IMPORTS` (`#6851`)

## Summary

- Removed `'packages/worldgen/src/climate/wasm/climate-kernel.wasm': ['env.dexp']` from `LEGACY_ALLOWED_WASM_IMPORTS` in `tools/check/src/wasm-budget.ts` (`9 -> 8` entries) after `climate-kernel.wasm` inlined `fdlibm dexp` and declared `0` external WASM imports (`tools/check/src/wasm-budget.ts` is now `596/600` LOC).
- Added a stale-allowlist regression test in `tools/check/src/wasm-budget.test.ts` verifying that every entry in `LEGACY_ALLOWED_WASM_IMPORTS` exists on disk, declares at least one import, and still declares every allowlisted import in its parsed WASM import section.

## Verification

- `pnpm exec biome check tools/check/src/wasm-budget.ts tools/check/src/wasm-budget.test.ts`
- `pnpm --filter @arcward/tool-check test -- --run`
- `pnpm --filter @arcward/tool-check typecheck`
- `node tools/check/src/cli.ts` (`24/24` repo checks)
- `env -u CI pnpm check --strict --browser=none`
