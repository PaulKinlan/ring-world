# 2026-12-10 — MCP Connect v8 Parity (26/26 WASM Generators, WebMCP v10 Tool, Signed `/w/` Coordinates, Lazy `/health` & Bare-`/` HUD Fix)

Tool/model: `[antigravity gemini-4-neon]` (swarm worker `contracts`).

## What changed

Brought `?flags=mcp-connect` strictly inside `apps/web/src/mcp-connect/` to 100% parity with `#3699` (`GET /health`), `#3695` (`26/26` 100% WASM generators), `#3725` (wider bare-`/` `.aw-p-share` bar), `#3760` (signed `/w/<ring>/<sector>/<x>,<y>` coordinates), and `#3779` (WebMCP v10 `arcward_get_session_capabilities`):

1. **`26/26` WASM generators, signed `/w/` URLs & strict `/health` helper (`apps/web/src/mcp-connect/model.ts`):**
   - Added `'arcward_get_session_capabilities'` (21st WebMCP v10 tool) to `WEBMCP_TOOL_NAMES` and updated `MCP_RESOURCE_DIRECTORY` to `26+` WASM-accelerated world generators.
   - Added prototype-safe `BUILTIN_WASM_WORLD_GENERATORS` & `isKnownBuiltInWorldGenerator(id)` (`Object.hasOwn`, covering all 26 built-in generators incl. `bioluminescent-fjords-v1` & `redwood-calderas-v1` with clean `27+` custom fallback).
   - Added `extractSafeWorldCoordinateTail(pathname)` preserving canonical signed decimal `/<sector>/<x>,<y>` coordinates (e.g. `-2.5,1` and `-127.501,-11.763`) in `buildSharedWorldRelativeUrl` while blocking `..`, `--`, control chars, `> 48` chars, and `> 2` segments.
   - Added strict `parseMcpConnectHealth` + bounded-timeout non-throwing `fetchMcpConnectHealth`, and enriched `buildExplorerPrompt` with hosted build/commit metadata (`Hosted Build: <shortCommit> · <env> (<origin>/health)`) and `arcward_get_session_capabilities`.
2. **Lazy zero-network-at-boot `/health` badge & bare-`/` HUD-collision fix (`apps/web/src/mcp-connect/boot.ts`):**
   - Moved `button.aw-mcpc-trigger` from `top: 12px; right: 176px` (which collided with the wider `#3725` `320 px` `.aw-p-share` bar) to top-center below `.aw-p-compass` (`top: 60px; left: 50%; transform: translateX(-50%)`) with `:where(body:has(...))` downward yield rules (`108px`, `152px`) for `.aw-oneill-pill`, `.aw-first-light`, `.aw-webmcp-pill`, `.aw-live-presence`, `.aw-sd-host`, and `.aw-se-root`.
   - Passed `win?.location?.pathname` into `buildSharedWorldRelativeUrl`.
   - Lazily loads `GET /health` ONLY on modal `open()` (zero network at attach/boot on private `/r/` worlds, aborts cleanly on `stop()`), rendering `[data-hosted-health]` (`Build <shortCommit> · <env>` or `26 WASM generators`) inside the modal header.
3. **Tests (`mcp-connect.test.ts`, `mcp-connect.browser.test.ts`):**
   - Added Node & real Chromium `1440×900` tests verifying `26/26` generator coverage + `27+` fallback, signed-coordinate `/w/` preservation + traversal/`--` rejection, strict `/health` parsing + offline fallback + lazy zero-network-at-boot fetch, `21`-tool WebMCP v10 directory, and `0 px` overlap against `[data-panel="compass"]`, wider `320 px` `[data-panel="share"]`, and `.aw-p-perf-hud`.

## Verification

- `node tools/check/src/cli.ts`: `17/17 PASS`
- `pnpm exec biome check apps/web/src/mcp-connect/`: `4 files`, `0` issues
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0` errors
- `pnpm --filter @arcward/web exec vitest run --project node src/mcp-connect/mcp-connect.test.ts src/skeleton/bundle-diet.test.ts`: `2/2` files, `12/12` PASS (`1.11 s`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/mcp-connect/mcp-connect.browser.test.ts`: `1/1` file, `1/1` Chromium `1440×900` PASS (`129 ms`)
- `pnpm --filter @arcward/web build`: `2,145` modules built in `1.39 s`
