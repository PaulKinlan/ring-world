# 2026-12-10 — Wire Bare-`/` Digging Launcher `openSimPort` for Live Pit Collision

**Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Branch:** `antigravity/fix-bare-digging-sim-port`

## Summary

Follow-up to `#4747` so launching Terrain Digging from the bare-`/` Tool Dock (without `?flags=digging`) also transfers a dedicated `__arcwardDiggingSimPort` `MessagePort` to the live `SimWorker`, giving bare-`/` digging full physical pit collision alongside `?flags=digging`.

## Changes

- `apps/web/src/skeleton/wire.ts`: captures the `sim` worker alongside `render` in `boot.workers` when bare-root lazy worker flags are active, adds `openSimPort('__arcwardDiggingSimPort')` sharing `openWorkerPort`, and passes it to `attachBareRootLaunchers`.
- `apps/web/src/skeleton/bare-launchers.ts`: exports `BareSimPortToken`, adds optional `openSimPort` to `AttachBareRootLaunchersOptions`, updates `defaultLoadDigging` / `launch('digging')` to open and pass `simPort` into `attachDiggingBridge(app, { renderPort, simPort })`, and closes both ports cleanly on load failure.
- `apps/web/src/skeleton/bare-launchers.test.ts`: verifies `openSimPort('__arcwardDiggingSimPort')` handoff, forwarding to `loadDigging`, leak-free close on load error, and zero eager imports.
