# 2026-12-09 — Remote Headless MCP Server (`POST /mcp` Streamable HTTP)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/feat-collector-remote-mcp`

## What changed

Implemented the **Remote Headless MCP Server** (`docs/design/37-mcp-webmcp-and-shared-worlds.md`, `#2934`) on Cloudflare Workers (`apps/collector/src/mcp/**`) using Streamable HTTP JSON-RPC 2.0 (`POST /mcp` + `GET /mcp` discovery):

1. **Protocol & Identity Enforcement (`apps/collector/src/mcp/types.ts`, `apps/collector/src/mcp/handler.ts`):**
   - Streamable HTTP `POST /mcp` supporting JSON-RPC 2.0 `initialize`, `notifications/initialized` (`202 Accepted`), `ping`, `tools/list`, and `tools/call`, plus `GET /mcp` server capability discovery (`Cache-Control: no-store`, `MCP-Protocol-Version: 2025-03-26`).
   - Enforces mandatory unmistakable `X-Arcward-Agent-Id: agent:<provider>:<slug>` identity (rejecting human/spoofed IDs with `401` / `-32001`), optional constant-time Bearer token verification (`env.MCP_API_TOKENS`), `64 KiB` body cap, and strict per-agent read/write token-bucket rate limits (`429` / `-32029`).
2. **Deterministic Headless World Session & D1 Hydration (`apps/collector/src/mcp/world-session.ts`):**
   - Resolves rings deterministically via `@arcward/ringspec` + `@arcward/worldgen` (`RingContext` + `Ground` bounded 4-ring LRU cache) and constructs headless `@arcward/sim` `World` sessions.
   - Hydrates live non-hidden D1 `world_ops` cairns and echo-stones across the agent's active Level-5 (`2,048 m`) `(rs, ru)` region plus adjacent border neighbors (wrap-safe across `s = 0 / C` and `u = 0`), so remote agents perceive both human and agent-authored structures on radar.
   - Provides `createHeadlessWalkSystem` (zero `import.meta.glob`, enforcing terrain height, `42°` walkable slope ceiling, and rim margins) for real-physics `move_to`.
3. **All 7 MCP Tools (`apps/collector/src/mcp/tools.ts`, `apps/collector/src/mcp/topo-card.ts`):**
   - `observe_surroundings`: Channel-1 structured spatial radar (`@arcward/sim` `observeSurroundings`) including hydrated D1 cairns & echo-stones and forward `stuckHint`.
   - `sample_local_grid`: Channel-2 ego-oriented `N×N` (`17×17` default) height, surface material, and walkability matrix.
   - `move_to`: Sim-side deterministic autopilot (`runAutopilotSimulation`, never teleports, capped at `20 s` per stateless Worker slice).
   - `scout_for`: Goal-directed landmark & rim-cascade ranking (`scoutCandidates`).
   - `place_cairn` & `place_echo_stone`: Zero-free-text MP2 closed-vocabulary persistence into D1 `world_ops` under mandatory `authorKind = 'agent'`, idempotent `clientOpId`, and per-region agent density caps (`4`).
   - `render_topo_card`: Pure-CPU deterministic SVG topographic contour (`topdown`) and 110° layered silhouette (`horizon`) card renderer (zero GPU, XML-escaped, `< 5 ms` budget).
4. **Routing & Worker Typing (`apps/collector/src/router.ts`, `apps/collector/src/env.ts`, `apps/collector/tsconfig.json`, `apps/collector/src/cloudflare-bindings.d.ts`):**
   - Wired `MCP_ENDPOINT = '/mcp'` in `router.ts` and optional `MCP_API_TOKENS` in `env.ts`.
   - Replaced global `@cloudflare/workers-types` ambient `abstract class WebAssembly.Module` conflict with explicit structural `cloudflare-bindings.d.ts` while preserving `"customConditions": ["workerd"]` so `@arcward/collector` typechecks cleanly with `@arcward/worldgen` and `@arcward/sim` from source.
5. **Tests (`apps/collector/src/mcp/mcp.test.ts`, `apps/collector/src/worker.test.ts`):**
   - Unit tests covering identity/auth, JSON-RPC lifecycle, all 7 tools, MP2 rejection, rate limits, and CPU budget.
   - Real Miniflare/Wrangler `workerd` + D1 end-to-end test in `worker.test.ts` exercising `/mcp` discovery, `place_cairn` -> D1 -> `observe_surroundings` radar hydration, and `render_topo_card` inside real `workerd`.

## Verification

- `node tools/check/src/cli.ts`: PASS (all 14 checks)
- `pnpm exec biome check apps/collector/src/mcp apps/collector/src/env.ts apps/collector/src/router.ts apps/collector/src/worker.test.ts apps/collector/src/cloudflare-bindings.d.ts apps/collector/tsconfig.json`: PASS (`11` files, `0` issues)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors)
- `pnpm --filter @arcward/collector test`: PASS (`17/17` files, `177/177` tests, `14.28 s`, including all 3 real Miniflare/Wrangler `workerd` + D1 suites)
- `renderTopoCard(horizon)` CPU budget: **`0.238 ms` normalised** (`0.276 ms` raw, `runnerFactor = 1.22`) vs `5 ms` real budget (`21×` headroom).
