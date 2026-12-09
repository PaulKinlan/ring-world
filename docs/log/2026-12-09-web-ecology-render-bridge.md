# 2026-12-09 — `feat(web/ecology)`: Live `?flags=ecology` `EcologyPass` Render-Bridge (`#1807`)

- **Agent:** `[antigravity gemini-flash-next]` (`@player-controller`)
- **Branch:** `antigravity/feat-web-ecology-render-bridge`
- **Issue:** `#1807`

## Summary

Connected the existing main-thread `?flags=ecology` simulation/HUD coordinator (`apps/web/src/ecology/boot.ts`) to `@arcward/render`'s GPU `EcologyPass` (`packages/render/src/ecology/pass.ts`) via an auto-discovered private `MessagePort` render bridge (`#1644` `import.meta.glob`), with zero edits to `apps/web/src/workers/render.ts`, `packages/core`, `packages/render/src/ecology/**`, or `pnpm-lock.yaml`.

## Changes

- **`apps/web/src/ecology/render-bridge.ts`**:
  - Added auto-discovered `attachEcologyRenderBridge(scope, baseHooks)` (`ECOLOGY_PORT_FLAG = '__arcwardEcologyPort'`), `createEcologyRenderSender`, `isEcologyPortMessage`, and `sanitizeEcologyFieldState`.
  - Validates and clamps incoming `MessagePort` snapshots (`totalProducer`, `totalConsumer`, `damage` `[0, 1]`, `growthScale`, `wetnessScale`, `seasonPhaseDeg`), ignoring non-object or non-finite payloads.
  - Stays strictly dormant with zero overhead and zero draws when `?flags=ecology` is off (`0` ports transferred, `0` matching passes).
  - Replays active ring state and `reducedMotion` across `onPasses` WebGPU device recovery, clears stale ring state on `onRing`, isolates throwing taker hooks via `obs.error`, and disables rendering (`setActive(false)` + `setEcologyState(null)`) on `clear({ deactivate: true })`.
- **`apps/web/src/ecology/boot.ts`**:
  - Added optional `renderPort` and `reducedMotion` options + live `(prefers-reduced-motion: reduce)` listener (`matchMedia`) cleanly unsubscribed in `stop()`.
  - Streams live `EcologyFieldRenderState` + `reducedMotion` from `sampleNow()`, emits `clear(prevKey, false)` on ring swap before re-sampling, and sends `clear(undefined, true)` + closes port on `stop()`.
- **`apps/web/src/flags/ecology.ts`**:
  - Wired `configure(boot)` to allocate a private `MessageChannel` and transfer `port2` exclusively to `'render'` workers (`boot.workers`), passing `renderPort` to `attachEcologyHud(app, { renderPort })` inside `apply(app)` and cleaning up unclaimed/untransferred ports on early teardown.
- **`apps/web/src/ecology/render-bridge.test.ts`**, **`apps/web/src/ecology/boot.test.ts`**, **`apps/web/src/flags/ecology.test.ts`**:
  - Added tests covering payload sanitization, dormancy + `render-bridges.ts` auto-discovery, `MessageChannel` streaming, `onPasses` recovery, ring isolation, `clear`/`stop()` deactivation, `matchMedia` reduced-motion sync, error isolation, and `configure()`/`apply()` worker port transfer + cleanup.

## Verification

- `pnpm exec biome check apps/web/src/ecology/ apps/web/src/flags/ecology.ts apps/web/src/flags/ecology.test.ts docs/log/2026-12-09-web-ecology-render-bridge.md`: PASS (`0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/ecology/ src/flags/ecology.test.ts src/workers/render-bridges.test.ts`: **4/4 files, 15/15 tests PASS (`799 ms`, `14.2 us/poll` CPU budget)**
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo typecheck lint --affected`: **2/2 PASS (`1.375 s`, `331` files)**
- `pnpm --filter @arcward/web run build`: PASS (`741` modules, `1.75 s`)
