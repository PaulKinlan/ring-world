# 2026-12-09 — Harden `@arcward/web` thermals & workers guards

Agent: Antigravity (`render-taa`, `hydrogen-l-tf-high`)
Branch: `antigravity/fix-web-thermals-and-workers-guards` (from `origin/main@fea022f8`, Refs `#1644`)

## Scope & Changes

Hardened `apps/web/src/thermals/` (layering defensive runtime/UI guards onto `#2006` without modifying shared `apps/web/src/keyboard-guards.ts`, `survival/`, or `chord-drive/`) and `apps/web/src/workers/`:

- `apps/web/src/thermals/boot.ts`:
  - `shouldIgnoreThermalsHotkey`: added `e.isComposing` guard, Shadow DOM `e.composedPath()[0]` editable target inspection alongside `e.target` & `doc.activeElement`, separate `[aria-modal="true"]:not([hidden])` modal guard, and `try/catch` around `doc.querySelector` / `.aw-clean` access.
  - `attachRingThermals`: added `safeObsEvent` helper around telemetry calls (`thermals.source.enter`, `thermals.hud.toggle`), wrapped `doc.dispatchEvent` in `safeCall`, wrapped `collectThermalColumns(...)` in `try/catch` (`columns.length = 0` fallback), added `!m || typeof m !== 'object' || !Number.isFinite(...)` guards in `offView` and `offRepairs`, and added `if (!stopped)` guard inside the `setInterval` callback.
- `apps/web/src/workers/render-bridges.ts`:
  - Rejected arrays (`!Array.isArray(...)`) for `modules` and individual `mod` entries in `collectRenderWorkerBridgeAttachers`, and for `baseHooks` and returned `next` hooks in `composeRenderWorkerBridges`.
- `apps/web/src/workers/render.ts`:
  - Guarded `const view = worker?.renderer?.view; return view ? absS(view) : 0;` inside `getFocusS`.
- `apps/web/src/thermals/boot.test.ts` & `apps/web/src/workers/render-bridges.test.ts`:
  - Added Node regression tests for IME `isComposing`, Shadow DOM `composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, throwing `querySelector` / `dispatchEvent` / `collectThermalColumns`, malformed `sim.on('view' | 'repairedMask')` messages, stopped `setInterval` tick safety, and array-shaped bridge modules/entries/hooks rejection (`0` raw `performance.now()`).

## Verification

- `pnpm exec biome check --write apps/web/src/thermals/boot.ts apps/web/src/thermals/boot.test.ts apps/web/src/workers/render-bridges.ts apps/web/src/workers/render-bridges.test.ts apps/web/src/workers/render.ts`: passed (`5` files checked, `0` fixes/errors).
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): passed.
- `pnpm --filter @arcward/web exec vitest run src/thermals src/workers --project node`: `2/2` files, `10/10` tests passed (`render-bridges.test.ts` `4`, `thermals/boot.test.ts` `6`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `127/127` files, `617/617` tests passed.
- `pnpm --filter @arcward/web build`: built cleanly in `858ms`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`.
