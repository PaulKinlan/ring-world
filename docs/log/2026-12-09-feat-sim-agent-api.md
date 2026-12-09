# 2026-12-09 — Add pure-CPU MCP & WebMCP agent perception, local grid, and autopilot (`@arcward/sim` Phase 1A)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-sim-agent-api`
- **Scope (`packages/sim/src/agent-api/**` + generated `packages/sim/src/index.ts` + log; zero `packages/core` or lockfile edits):**
  - `packages/sim/src/agent-api/types.ts` — shared deterministic interfaces, closed surface/radar/actorKind enums, and rate/size bounds (`AGENT_API_VERSION`, `WEBMCP_FLAG`, `AgentSurroundings`, `AgentLocalGrid`, `AgentAutopilotState`, `AgentScoutCandidate`).
  - `packages/sim/src/agent-api/observe.ts` — Channel-1 structured spatial radar (`observeSurroundings`), forward slope/water/rim obstacle prober (`probeForwardStuckHint`), and goal-directed landmark/explorer/cascade ranking (`scoutCandidates`).
  - `packages/sim/src/agent-api/grid.ts` — Channel-2 ego-oriented quantized terrain/surface/walkability mini-map (`sampleLocalGrid`, default `17×17` odd grid rotated to `world.view.yaw` with `elevDeltaDm`, 1-char surface codes, walkability mask, and projected landmark/explorer overlays).
  - `packages/sim/src/agent-api/autopilot.ts` — deterministic sim-side steering controller (`createAutopilotState`, `stepAutopilot`, `runAutopilotSimulation`) driving real `InputState` + smooth look yaw through authoritative sim physics (never teleports), with proactive obstacle lookahead and 3-stage stuck recovery (`tangent_a` -> `tangent_b` -> `flank` -> clean `'stuck'`).
  - `packages/sim/src/agent-api/public.ts` + regenerated `packages/sim/src/index.ts` (`gen-exports`).
  - `packages/sim/src/agent-api/agent-api.test.ts` — comprehensive Node Vitest suite covering seam-wrap bearings, MP2 closed-vocabulary cairns/echo-stones, human vs AI agent badges, cliff/water stuck hints, ego-rotated `17×17` grids, real `@arcward/worldgen` budget measurement, real `stepWorld` autopilot arrival across `s = 0`, timeout bounds, and boxed-in 3-stage stuck termination.

## Verification

- `pnpm exec biome check packages/sim/src/agent-api packages/sim/src/index.ts` (`7` files, `0` issues): **PASS**
- `pnpm --filter @arcward/sim exec tsc -p tsconfig.json --noEmit`: **PASS**
- `node tools/check/src/cli.ts` (all 13 repo checks including `exports`, `layers`, `determinism`): **PASS**
- `pnpm --filter @arcward/sim exec vitest run --project node src/agent-api/agent-api.test.ts src/index.test.ts`: **2/2 files, 9/9 tests PASS** (`1.56 s`; real `@arcward/worldgen` `sampleLocalGrid 17×17` = **`1.158 ms/call`** vs `5 ms` real budget).
