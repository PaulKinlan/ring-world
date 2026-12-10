# Remote MCP Server v8 (`find_landmark_vista` 18th Tool + `terrain-profile` 6th Resource + 20-Generator Parity)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-mcp-v8-vista-profile`

## What Changed
Strictly inside `apps/collector/src/mcp/**` and this log file (zero edits to `wrangler.jsonc`, `packages/core`, `apps/web/`, `tools/`, or `pnpm-lock.yaml`):

1. **18th MCP Tool `find_landmark_vista` (`vista-profile.ts`, `types.ts`, `tools.ts`):**
   - Pure-CPU, read-only, idempotent scenic viewpoint finder across all `20+` live registered `@arcward/worldgen` generators (including `badlands-hoodoos-v1`, `glacial-lagoons-v1`, `salt-flats-v1`, `cloud-forest-v1`, `oneill-banded-v1`).
   - Supports `{ ringKey?, generatorId?, feature? ('peak'|'shoreline'|'valley'|'ridge'|'option-b-seam'), ends? ('open'|'rim'|'caps'), bands? (1..12), count? (1..5, default 3) }`.
   - Normalizes O'Neill Option B even (`6`) & odd (`3`) bands -> `3L+3W` so every vista perch stays strictly on solid Land Strips (`stripKind !== 'window'`), with `option-b-seam` perching on the Land Strip rim facing the adjacent 60° glass star-window, and strictly clamps `cameraAltM <= 0.85 * R` on closed cylinders.
   - Returns ranked viewpoints with `{ rank, label, feature, pos, lookHeadingDeg, groundM, cameraAltM, localReliefM, stripKind, shareUrl }`.
2. **6th MCP Resource / 4th Resource Template `arcward://world/{ringKey}/terrain-profile` (`vista-profile.ts`, `resources-prompts.ts`):**
   - Returns structured JSON geographic cross-section digest (`generatorId`, `registeredGeneratorsCount >= 20`, `habitatClass`, `dimensions`, `elevationStats` min/max/mean/relief/ocean%/land%, `highestPeak` on solid land, `optionBStrips`, 12-slice `crossSection`, curated `recommendedRenderFlags`, and `shareUrl`).
3. **Tests (`vista-profile.test.ts` + updated count assertions):**
   - Verified `18` tools, `6` resources/templates (`2` static + `4` templates), `5` prompts, `20+` live generators, deterministic open-ring/`badlands-hoodoos-v1`/`glacial-lagoons-v1` vistas, Option B even (`6`) & odd (`3`) Land-Strip + `0.85 * R` enforcement, `terrain-profile` reads, and `-32602` validation errors.

## Verification
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `pnpm exec biome check apps/collector/src/mcp/`: **PASS (0 issues)**
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: **PASS (0 errors)**
- `pnpm --filter @arcward/collector exec vitest run src/mcp/vista-profile.test.ts src/mcp/scenic-circuit.test.ts src/mcp/compare-brief.test.ts src/mcp/resources-prompts.test.ts src/mcp/mcp-v4.test.ts src/mcp/mcp.test.ts src/mcp/world-activity.test.ts`: **PASS**
