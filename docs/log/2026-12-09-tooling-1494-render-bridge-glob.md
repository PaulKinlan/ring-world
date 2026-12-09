# 2026-12-09 — `tooling-1494-render-bridge-glob` (`#1494`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1494` (3/3 Dev-Flow Retrospective v2 tooling improvement)
- **Branch:** `antigravity/feat-1494-render-bridge-glob`

## What I Did

1. Added `apps/web/src/workers/render-bridges.ts` using `import.meta.glob<Record<string, unknown>>('../*/render-bridge.ts', { eager: true })` (`collectRenderWorkerBridgeAttachers` + `composeRenderWorkerBridges`) matching `packages/sim`, `packages/render`, and `apps/web/src/skeleton/flags.ts`.
   - Deterministically discovers and composes all `attachRenderBridge` / `attach*RenderBridge` adapters (`caves-lighting`, `fauna`, `system-space`, `transit`, `world-markings`, and future feature bridges) without manual edits to `apps/web/src/workers/render.ts`.
   - Throws clearly during collection if any `../*/render-bridge.ts` fails to export an attach function.
2. Simplified `apps/web/src/workers/render.ts` to call `composeRenderWorkerBridges(scope, worldgenHooks)` instead of manually importing and chaining individual feature `render-bridge.ts` modules.
3. Added `apps/web/src/workers/render-bridges.test.ts` verifying discovery of all 5 live render bridges, missing-export error guard, and clean preservation of `baseHooks` (`onInit`, `onRing`, `onPasses`).

## Verification

- `pnpm biome check --write apps/web/src/workers/`: PASS (`6/6`, `0` errors)
- `pnpm --filter @arcward/web typecheck`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: full Node suite PASS (including `src/workers/render-bridges.test.ts` `3/3`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo typecheck lint --affected`: PASS (`8/8` tasks)
- `pnpm --filter @arcward/web build`: PASS (`701 modules`, `1.98 s`)
