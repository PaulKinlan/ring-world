# 2026-12-08 — `render-craft` PR 2/2 (`Refs #331`)

- **Tool / model:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/feat-331-render-craft-p2`
- **Pull request:** `#880` (`Refs #331`, spec `docs/tasks/render-craft.md`)

## What was done

Completed `render-craft` **PR 2/2** within the strict `owns` scope (`packages/render/src/craft/**`, `packages/render/src/frame/renderer.ts`, `packages/render/src/worker.ts`, `apps/web/src/craft/bridge.ts`) after `PR #857` (PR 1/2) and `PR #830` (`contract` `setCraftState`) landed on `main`:

1. **Shared zero-allocation craft telemetry copy (`packages/render/src/craft/pass.ts`):**
   - Exported `MutableCraftTelemetry`, `defaultCraftTelemetry()`, and `copyCraftTelemetry(dst, src)` (with `isCraftTier(src.tier) ? src.tier : 'none'` validation) so `CraftPass.setCraftState` and `Renderer.setCraftState` share one allocation-free copy helper.
2. **`Renderer.setCraftState` (`packages/render/src/frame/renderer.ts`):**
   - Added `setCraftState(state: CraftTelemetry): void`, storing the latest state in pre-allocated `#craftState` (`#hasCraftState`) and forwarding immediately to active `CraftPass` instances.
   - Re-applies `#craftState` inside `#initPasses(gen)` so states arriving before async pass initialization or across GPU device loss recovery (`#onLost -> #setup -> #initPasses`) apply cleanly without rebuilding passes; safely no-ops after `destroy()`.
3. **Render worker handling (`packages/render/src/worker.ts`):**
   - Handled `MainToRender` `case 'setCraftState'` in `apply(m)` forwarding to `r.setCraftState(m)`.
   - Coalesced pre-ready `'setCraftState'` messages in `early` (preserving chronological order relative to `setRing`) so slow GPU startup stays bounded while always delivering the latest craft snapshot on `ready`.
4. **Main-thread telemetry bridge (`apps/web/src/craft/bridge.ts`):**
   - Forwarded `MainToRender` `'setCraftState'` messages from `publishCraftTelemetry(app, telemetry)` via `app.render?.send(toSetCraftStateMessage(telemetry))` strictly while `handlers.has(app)` (`?flags=craft` registered), keeping default pages off-flag at zero worker messages and zero extra bytes.
5. **Unit & WebGPU integration tests (`packages/render/src/craft/{wiring.test,pass.browser.test}.ts`):**
   - Added `wiring.test.ts` (`2/2` PASS) verifying deferred pre-`setRing` `Renderer.setCraftState`, live tier transitions (`flycycle -> ship`), post-`destroy()` safety, and `startRenderWorker` pre-ready `early` coalescing + live forwarding.
   - Extended `pass.browser.test.ts` (`2/2` PASS) with a real WebGPU test verifying pre-`setRing` `Renderer.setCraftState` deferral and live `Renderer.setCraftState` updates (`flycycle -> ship` bottom-rim pixels with `0` center sightline diffs).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm lint`: PASS (`0` errors)
- `pnpm turbo run typecheck --affected`: PASS (`2/2`: `@arcward/render`, `@arcward/web`)
- `pnpm --filter @arcward/render exec vitest run --project node`: `87/87` files, `519/519` tests PASS (`src/craft/wiring.test.ts` `2/2`, `src/craft/craft.test.ts` `7/7`, `src/worker.test.ts` `1/1`)
- `pnpm --filter @arcward/web exec vitest run --project node`: `35/35` files, `212/212` tests PASS
- `pnpm --filter @arcward/web build`: PASS (`1.01 s`, `0` errors)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft/pass.browser.test.ts src/frame/renderer.browser.test.ts src/frame/worker.browser.test.ts`: `3/3` files, `11/11` tests PASS (`6.46 s`; `craft/pass.browser.test.ts` `2/2` `44 ms`, `renderer.browser.test.ts` `8/8` `242 ms`, `worker.browser.test.ts` `1/1` `5.18 s`, `apple · metal-3`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/craft.browser.test.ts`: `1/1` file, `2/2` tests PASS (`1.60 s`; `554 ms`)
- `node --experimental-strip-types tools/bench/gpu-checks/render-craft.ts --headless --no-shots` (`apple · metal-3`, `0` console/page errors):
  - Flash-check (`2 s` boost ignition+cutoff): `0.25 Hz` (`reversals=1, peak=0.97, end=0.03, limit <= 3.0 Hz`) PASS
  - Coalesced scenarios (`suit-boost`, `flycycle-water`, `flycycle-land`, `ship-mach`, `ship-vacuum`): `gpu.craft` `0.000 / 0.000 ms` (`p50/p95`) on both `laptop (1920x1080)` (`<= 0.15 ms`) and `hero (2560x1440)` (`<= 0.20 ms`)
  - Standalone `ship-mach-standalone`: `0.308 / 0.312 ms` laptop (`<= 0.45 ms`), `0.522 / 0.522 ms` hero
- Live Cloudflare Preview (`?flags=craft` `Foot -> Suit -> Flycycle -> Ship`): pending Workers deploy after push.
