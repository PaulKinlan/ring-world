# 2026-12-09 — Harden `apps/web` quick-jump, cairns bridge/permalink, and transit audio/bridge guards

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Scope:** `apps/web/src/quick-jump/{boot,target,target.test}.ts`, `apps/web/src/cairns/{render-bridge,permalink,render-bridge.test}.ts`, and `apps/web/src/transit/{audio,render-bridge,audio.test}.ts` (100% disjoint from PRs `#1778`, `#1915`, `#2020`, and all other open PRs/claims).

## What changed

1. **`apps/web/src/quick-jump/{boot,target}.ts`**:
   - Guard `prefersReducedMotion()` missing `?.matches` and throwing `matchMedia()`; isolate `document.querySelector()` and honor `.aw-ui[hidden]` in modal/clean-view checks.
   - Fix backward-clock hover throttle lockout in `evaluateAt()` (`elapsed >= 0 && elapsed < hoverThrottleMs`).
   - Guard nullish `app`/`opts`/`spec`/`ctx`/`pos`/`dir`/`target`, subnormal `circumferenceM` (`tiles <= 0`), prototype-safe `Object.hasOwn(MATERIAL_NAMES, ...)`, and isolate every `stop()` teardown step.
2. **`apps/web/src/cairns/{render-bridge,permalink}.ts`**:
   - Deduplicate `bindPort(port)` (`if (activePort === port) return;`) and guard nullish `baseHooks`/`ev`/`passes`/`opts` & throwing `ringKey()`.
   - Guard nullish `opts` & non-string `search` in `permalink.ts`.
3. **`apps/web/src/transit/{audio,render-bridge}.ts`**:
   - Guard missing `spec.atmosphere` in `computeSlabThicknessM()` / `computeTransitAirDensity()`, nullish `opts`/`from`/`to`/`pos`/`input`/`station`, and isolate `createCtxFn`/`creator`/`resume`/`close`/`nowFn`/`dispatchDocEvent`/`handle.*` & every `stop()` step.
   - Deduplicate `bindPort(port)` and guard nullish `baseHooks`/`ev`/`passes` & throwing `ringKey()` in `transit/render-bridge.ts`.

## Checks run

- `node tools/check/src/cli.ts`: PASS.
- `tsc` (`apps/web/tsconfig.json` + `apps/web/tsconfig.node.json`): PASS.
- `biome check` across all 9 touched files: PASS (0 errors).
- `vite build`: PASS.
- Vitest `@arcward/web` (`src/quick-jump/target.test.ts`, `src/cairns/render-bridge.test.ts`, `src/transit/audio.test.ts`): PASS.
