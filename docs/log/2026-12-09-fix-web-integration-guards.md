# 2026-12-09 — Harden `apps/web/src/integration` guards

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Scope:** `apps/web/src/integration/{detmath-seed,explore-api,mobile-layout-api,quality-api,touch-api,start-view-client,start-view-worker,shader-debug-overlay,{detmath-seed,explore-api,quality-api,touch-api}.test}.ts` (100% disjoint from all open PRs/claims).

## What changed

1. **`detmath-seed.ts`**: guards nullish `loadAndStart`/`scope`/`ev`, isolates per-message `dispatchEvent` throws during replay (closing `MessagePort`s so ports never leak), and isolates `removeEventListener` during dispose.
2. **`explore-api.ts`**, **`mobile-layout-api.ts`**, **`quality-api.ts`**, **`touch-api.ts`**: guards nullish `app`/`app.flags`/`spec`/`out`/`waypoint`/sim payloads, rejects non-finite poses in `offView`/`readViewSnapshot`, isolates `mounted.update()`/`readLiveView()`/per-listener `dispose()`, and guards `doc?.pointerLockElement` in `touchUiApi()`.
3. **`start-view-client.ts` & `start-view-worker.ts`**: guards explicit `null` `opts`, validates worker `res.view?.pos`/`res.view?.look` before accepting, isolates `cleanup()` & `obs.event()` throws, and guards nullish `scope`/`ev?.data` in `startStartViewWorker()`.
4. **`shader-debug-overlay.ts`**: guards nullish `probe`/`samples`/`opts` & non-finite `p50`/`p95`/`budgetMs`, fixes `hoverThrottleMs = NaN` & backward-clock lockout, checks `document.activeElement` + Clean View on hotkeys, and isolates every teardown step.

## Checks run

- `node tools/check/src/cli.ts`: PASS.
- `tsc` (`apps/web/tsconfig.json` + `apps/web/tsconfig.node.json`): PASS.
- `biome check` across all 12 touched files: PASS (0 errors).
- Vitest `@arcward/web` `src/integration/{detmath-seed,explore-api,mobile-layout-api,quality-api,touch-api}.test.ts`: PASS.
- `vite build`: PASS.
