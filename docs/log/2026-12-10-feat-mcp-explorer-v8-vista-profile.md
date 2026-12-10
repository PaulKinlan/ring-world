# Log: MCP Explorer CLI v8 — `vista` & `profile` Commands

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-mcp-explorer-v8-vista-profile`
- **Scope:** Strictly `tools/mcp-explorer/**` + this log file (zero third-party dependencies; zero edits to `packages/core`, `apps/`, or `pnpm-lock.yaml`).

## What changed

1. **`tools/mcp-explorer/src/v8.ts`** (new):
   - `fetchLandmarkVista` + `formatLandmarkVista`: invokes Remote MCP v8's 18th tool `find_landmark_vista` (`--feature peak|shoreline|valley|ridge|option-b-seam`, `--count 1..5`, `--ends open|rim|caps`, `--bands <n>`, `--json`), and when `--jump [1..5]` is passed, immediately jumps & surveys the chosen vista via `observe_surroundings` (supporting `--world-mode private|shared`).
   - `fetchTerrainProfile` + `formatTerrainProfile`: reads Remote MCP v8's 6th resource `arcward://world/{ringKey}/terrain-profile` via `resources/read` and renders a compact terminal elevation summary, 12-slice ASCII elevation profile table, highest land peak, Option B `3L+3W` strip geometry digest, curated live render flags, and Share URL (`--json` supported).
2. **`tools/mcp-explorer/src/cli.ts`**:
   - Added `vista` and `profile` subcommands (`12 -> 14` CLI commands) plus `--feature`, `--count`, and `--jump [rank]` argument parsing & validation.
3. **`tools/mcp-explorer/src/v8.test.ts`** (new):
   - Unit + mock-RPC integration tests covering `vista`, `--jump`, `profile`, Option B `3L+3W` vs continuous Ringworld formatting, future-proof `registeredGeneratorsCount >= 20`, and strict error handling.

## Verification

- `node tools/check/src/cli.ts`: **PASS (17/17 repo checks, including `pr-quality-guards`)**
- `pnpm exec biome check tools/mcp-explorer/`: **PASS (17 files, 0 issues)**
- `pnpm exec tsc --noEmit --strict --target es2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --types node tools/mcp-explorer/src/cli.ts tools/mcp-explorer/src/v8.ts tools/mcp-explorer/src/v8.test.ts`: **PASS (0 errors)**
- `node --test tools/mcp-explorer/src/*.test.ts`: **PASS (14 suites, 35/35 tests, `361 ms`)**
