# 2026-12-09 — In-Browser WebMCP (`?flags=webmcp`, Lens 4 Phase 1B)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-web-webmcp`

## Summary
Wires Arcward's Lens 4 Phase 1A deterministic agent perception & physics autopilot (`packages/sim/src/agent-api/`) into the live browser tab behind opt-in `?flags=webmcp` (`0` bytes / `0` GPU overhead on bare `/`, zero `packages/core` edits):

- `apps/web/src/flags/webmcp.ts`: lazy-loaded `WEBMCP_FLAG = 'webmcp'` with no `configure()` hook and clean `stopped` + `ctrl.stop()` teardown.
- `apps/web/src/webmcp/types.ts`: W3C WebMCP (`navigator.modelContext`) structural types, strict rate-limit constants (`<= 2 req/s` spatial queries, `<= 1 req / 3 s` frame capture, `<= 30 s` `move_to`), and typed response contracts.
- `apps/web/src/webmcp/shadow-world.ts`: lazily caches `ringContext` + `groundFor` + `waterAt` per active `RingSpec` (invalidated on `app.onRingChange`), syncs a lightweight main-thread `@arcward/sim` `World` from `app.readLiveView()` / `app.readCurrentView()`, and runs real-physics `stepAutopilot` + `stepWorld` to emit sampled `PathKeyframe[]` trajectories for smooth `followPath` playback (never teleporting).
- `apps/web/src/webmcp/tools.ts`: implements all 7 bounded tools:
  1. `arcward_observe_surroundings` (`<= 2 req/s`)
  2. `arcward_sample_local_grid` (`<= 2 req/s`, odd `5..33`, default `17×17`)
  3. `arcward_scout_for` (`<= 2 req/s`)
  4. `arcward_move_to` (`1` concurrent, `<= 30 s`, real physics + stuck recovery -> `followPath`)
  5. `arcward_set_locomotion` (`walk`/`fly`, `craftTier`, smooth `0.25 s` look slew via `followPath`)
  6. `arcward_capture_view` (`<= 1 req / 3 s`, `maxDim` `128..1024`, reusing `createWorkerFrameCapture`)
  7. `arcward_probe_reticle` (`<= 2 req/s`, `probeShaderDebug` / `shaderDebugProbe`)
- `apps/web/src/webmcp/boot.ts`: feature-detects `navigator.modelContext` (supporting `registerTool(def, { signal })`, disposer handles, and `unregisterTool`), mounts a `#5106`-clean Human Sovereignty **Pause / Take Over** status pill (`Alt+Shift+M`, `0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`, `body:has(.aw-ui.aw-clean)`), emits `obs` telemetry (`webmcp.attach`, `webmcp.call`, `webmcp.pause`, `webmcp.blocked`, `webmcp.ratelimit`), and cleans up completely on `stop()`.
- `apps/web/src/webmcp/webmcp.test.ts`: deterministic unit & integration suite covering all 7 tools, W3C registration/teardown, rate limits, Pause / Take Over sovereignty, hotkey guards, and zero `/` overhead.

## Verification
- `node tools/check/src/cli.ts`: PASS (all 13 repo checks incl. `no-innerhtml`, `no-aw-ui-hidden`, `perf-now`, `layers`, `imports`)
- `pnpm exec biome check apps/web/src/webmcp/ apps/web/src/flags/webmcp.ts`: PASS (`6` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/ src/flag-hub/catalog.test.ts`: **2/2 files, 7/7 tests PASS** (`1.93 s`)
- `pnpm --filter @arcward/web build`: PASS (`1.13 s`)
