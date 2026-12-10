# 2026-12-10 — Remote MCP Server v11 Parity (`26/26` WASM Generators, Hosted `/health` Build Metadata, Defaulted Option B & Signed `/w/` URLs)

Tool/model: `[antigravity gemini-4-neon]` (swarm worker `contracts`).

## What changed

Brought the live Worker `/mcp` server (`apps/collector/src/mcp/**`) to 100% parity with `#3699` (`GET /health`), `#3695` (`26/26` 100% WASM generators), `#3760` (signed `/w/<ring>/<sector>/<x>,<y>` coordinates), `#3779` (WebMCP v10), and `#3820` (MCP Connect v8), preserving exact 20 tools / 7 resources / 5 prompts backwards compatibility:

1. **`26/26` curated WASM generator profiles & signed-coordinate `/w/` helpers (`apps/collector/src/mcp/catalog.ts`):**
   - Added `CURATED_MCP_GENERATOR_PROFILES` covering **100% (`26/26`)** of built-in `@arcward/worldgen` WASM generators (incl. `bioluminescent-fjords-v1`, `redwood-calderas-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`) with prototype-safe `hasCuratedMcpGeneratorProfile` (`Object.hasOwn`) + deterministic neutral `27+` fallback via `resolveMcpGeneratorProfile`.
   - Enriched `WorldGeneratorCatalogEntry` in `buildWorldGeneratorCatalog()` with additive `wasmAccelerated`, `curated`, `archetype`, and `recommendedRenderFlags`.
   - Exported `extractSafeSharedWorldCoordinateTail` & `buildSignedSharedWorldJoinUrl` preserving canonical signed decimal `/<sector>/<x>,<y>` coordinates (e.g. `-2.5,1` and `-127.501,-11.763`) while strictly rejecting `..`, `--`, control chars, `> 48` chars, and `> 2` segments.
2. **Full `26/26` render-flag recommendations & defaulted Option B consistency (`apps/collector/src/mcp/vista-profile.ts`):**
   - Upgraded `recommendRenderFlagsForSpec` to source curated biome flags from `resolveMcpGeneratorProfile` across all `26/26` generators.
   - Wired `resolveHabitatBands(spec)` into `findLandmarkVista` & `buildWorldTerrainProfile` so defaulted `oneill-banded-v1` (omitted `bands`) reports `bands: 6` consistently.
3. **Hosted build/commit metadata & worldgen summary (`apps/collector/src/mcp/handler.ts`, `resources-prompts.ts`):**
   - Wired `resolveBuildMetadata(request, env)` from `../routes/health.ts` into `GET /mcp` discovery (`healthEndpoint: '/health'`, `build: { commit, shortCommit, commitUrl, branch, builtAt }`, `worldgen: { registeredGeneratorsCount, curatedProfileCount, allRegisteredCurated, wasmAcceleratedCount }`) and `initialize` `serverInfo.build`.
   - Updated resource template descriptions in `resources-prompts.ts` to `26+` WASM world generators.
4. **Tests (`apps/collector/src/mcp/world-activity.test.ts`):**
   - Added v11 coverage verifying `26/26` curated WASM generators + prototype safety + `27+` fallback, signed-coordinate `/w/` preservation & traversal/`--` rejection, and hosted build/commit metadata on both `GET /mcp` and JSON-RPC `initialize`.

## Verification

- `node tools/check/src/cli.ts`: `17/17 PASS`
- `pnpm exec biome check apps/collector/src/mcp/`: `25 files`, `0` issues
- `pnpm exec tsc -p apps/collector/tsconfig.json --noEmit`: `0` errors
- `pnpm --filter @arcward/collector exec vitest run src/mcp/` (live `workerd` + real D1 E2E): `9/9` files, `46/46` tests PASS (`7.79 s`)
