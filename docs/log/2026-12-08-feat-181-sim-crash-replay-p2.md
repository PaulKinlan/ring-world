# 2026-12-08 · feat(sim,obs,web): runtime crash-replay wiring behind `?flags=crash-replay` (`Closes #181`, PR 2/2)

- **Tool / model:** Antigravity (Gemini 4 Neon)
- **Branch:** `antigravity/feat-181-sim-crash-replay-p2`
- **Issue:** `Closes #181` (PR 2/2 per `docs/tasks/sim-crash-replay.md`, building on PR #767 and `contract` PR #768)

## Changes

- `packages/sim/src/worker.ts` & `packages/sim/src/worker.test.ts`:
  - Instantiates one `InputRingBuffer` ONLY when `CRASH_REPLAY_FLAG` (`'crash-replay'`) is present in `init.flags` (zero allocations and zero hot-path overhead when off).
  - Resets anchor cleanly via `captureCrashReplayAnchor` on every discontinuity (`setRing`, `setTimeScale`, `setTime`, `teleport`, `setMode`, `setFlySpeed`, `debugHop`, `followPath`).
  - Records quantized per-tick deltas (`consumed` look deltas, `wheelAccum` delta, `InputState`) inside `tickOnce` at zero heap allocation, emits immediate `crashReplay` (`id: 0`) if `stepWorld` throws, and responds to `MainToSim` `'exportCrashReplay'` with `{ v: 1, type: 'crashReplay', id, encoded, byteLength }`.
- `packages/obs/src/hub.ts` & `packages/obs/src/hub.test.ts`:
  - Added `HubOptions.allowCrashReplayUpload` (defaults to `true` in `dev` and `*.workers.dev` previews, `false` in production per Option (a) of `docs/questions/2026-12-08-crash-replay-telemetry.md`) and `Hub.setCrashReplayProvider(...)`.
  - Attaches sanitized base64url `d.replay` (`<= 3,584 B`, respecting collector `MAX_DATA = 4096`) onto error records ONLY in dev/preview when telemetry is enabled and a provider is registered; strictly strips any `d.replay` field in production.
- `packages/obs/src/unclean-exit/watch.ts` & `packages/obs/src/unclean-exit/watch.test.ts`:
  - Added opt-in `attachCrashReplay?: boolean` (default `false`) and `getCrashReplay?: () => string | undefined` to `UncleanExitOptions`, plus sanitized base64url `replay?: string` on `UncleanExitMarker`. Zero storage writes or marker changes when disabled.
- `apps/web/src/flags/crash-replay.ts` & `apps/web/src/flags/crash-replay.test.ts`:
  - Feature flag `?flags=crash-replay` (zero boot cost when off): registers the `hub` crash-replay provider ONLY on `dev` / `localhost` / `*.workers.dev` with telemetry enabled (never on production hosts or when opted out), refreshes snapshots periodically, exposes `Shift+Alt+R` clipboard copy + `globalThis.__arcwardExportCrashReplay()`, and tears down all timers/listeners/providers cleanly on `stop()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/sim`: `typecheck` PASS, `lint` PASS (`71` files, `0` issues), `vitest --project node src/worker.test.ts src/replay/replay.test.ts` (**16/16** PASS)
- `@arcward/obs`: `typecheck` PASS, `lint` PASS (`0` issues), `vitest --project node` (**9/9** files, **68/68** tests PASS)
- `@arcward/web`: `typecheck` PASS, `lint` PASS (`0` issues), `vitest --project node src/flags/crash-replay.test.ts` (**3/3** PASS)
