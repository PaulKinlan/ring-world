# 2026-12-16 — Modularize `apps/web/src/webmcp/tools.ts` (#7115, Refs #5374)

- **Owner:** `[antigravity worker]`
- **Task:** #7115 (`Refs #5374`)

## Changes

Split `apps/web/src/webmcp/tools.ts` (`1,383` LOC) into acyclic, cohesive `<= 600` LOC submodules under `apps/web/src/webmcp/tools/` preserving 100% export parity, tool schemas, rate-limiting, pause/abort guards, and sim/render behavior:

- `apps/web/src/webmcp/tools/common.ts` — shared types, session guards, rate limiting, `teleportSim`, `requestProbe`, `captureHandle`, and `dispose`.
- `apps/web/src/webmcp/tools/observe-tools.ts` — perception, grid sampling, scouting, frame capture, reticle probing, environment telemetry, and session capabilities tool bindings.
- `apps/web/src/webmcp/tools/navigation-tools.ts` — `move_to`, `set_locomotion`, `plan_route`, and `navigate_habitat` tool bindings.
- `apps/web/src/webmcp/tools/discovery-tools.ts` — generator catalog/preview/compare, expedition brief, scenic circuit, landmark vista, terrain profile, orbital launch, and transit/caves tool bindings.
- `apps/web/src/webmcp/tools.ts` — `<= 600` LOC entry assembling `bindings`, `defineCapability`, `toWebMcpTools`, and re-exporting `createWebMcpTools`, `WebMcpToolsRuntime`, and `WebMcpToolBundle`.
- `apps/web/src/webmcp/tools-barrel.test.ts` — structural parity, `<= 600` LOC bound, acyclic import DAG, and zero `performance.now()` regression test.
- `tools/check/src/ratchets/god-files-allowlist.json` — removed `"apps/web/src/webmcp/tools.ts": 1383` (`-1,383` cap LOC).

## Checks

- Targeted `@arcward/web` Node tests (`src/webmcp/`): verified 100% pass.
- Full Stage-1 `pnpm check --strict --browser=none` (`0` Chromium): recorded on the PR.
