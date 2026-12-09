# 2026-12-09 — Add Workspace Simulation & Worldgen Deps to `@arcward/collector`

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Branch:** `antigravity/deps-collector-mcp-workspace`

## What changed

Added internal workspace dependencies required for the Remote Headless MCP Server (`apps/collector/src/mcp/**`, `docs/design/37-mcp-webmcp-and-shared-worlds.md`) in their own isolated `dependencies` PR per `AGENTS.md`:

- `apps/collector/package.json`: added `@arcward/ringspec`, `@arcward/worldgen`, and `@arcward/sim` (`workspace:*`; all strictly lower layers than `@arcward/collector` layer 7).
- `pnpm-lock.yaml`: updated only `importers.apps/collector.dependencies` (+9 lines; zero external npm packages added, zero Linux optional binaries modified).

## Verification

- `pnpm install --frozen-lockfile --offline`: PASS (`Lockfile is up to date, resolution step is skipped`)
- `node tools/check/src/cli.ts`: PASS (all 14 checks incl. `layers`, `imports`, `lockfile`, `content-manifest`)
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: PASS (`0` errors)
- `pnpm --filter @arcward/collector test`: PASS (`16/16` files, `170/170` tests, `6.15 s`)
