# `pnpm logs activity` v2 (World Generator/Habitat Breakdowns, Agent/MCP Summary & Filters)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-logs-activity-v2`

## What Changed
Strictly inside `tools/logs/src/{activity.ts,activity.test.ts,args.ts,remote.ts,run.ts,index.ts}` and this log file (zero edits to `apps/collector/`, `apps/web/`, `tools/mcp-explorer/`, `packages/core`, or `pnpm-lock.yaml`):

1. **v2 Activity Parsing, Local Queries & Rich Operator Output (`tools/logs/src/activity.ts`):**
   - Extended `ActivityReport` and `ActivityWorldRow` with optional additive v2 fields (`generatorBreakdown`, `habitatBreakdown`, `agentSummary`, plus `generator`, `habitatType`, `habitatLabel`) matching `/admin/api/activity` v2 (`#3137`).
   - Kept `parseActivityReport` and `formatActivityReport` 100% backward-compatible with v1 `/admin/api/activity` payloads that omit v2 sections.
   - Upgraded `formatActivityReport` to render **AI & MCP Explorer summary** (`agentSharePct`, `providers[]`, `topAgents[]`), **Habitat breakdown**, **Generator breakdown**, and enriched **Active shared worlds** columns when present.
   - Added `filterActivityReport(report, { generator, habitat, since })` and enriched `queryLocalActivity` with deterministic generator/habitat metadata (supporting op `payload_json` hints) and `--since` SQL filtering.
2. **CLI Flag Wiring (`tools/logs/src/{args.ts,remote.ts,run.ts,index.ts}`):**
   - Added validated `--generator <id>` and `--habitat <open|oneill-option-a|oneill-option-b>` flags to `parseArgs` & `USAGE`, wired through both `runRemote` and `runOnce` alongside `--ring`, `--author`, `--since`, `--limit`, and `--json`.
3. **Unit Tests (`tools/logs/src/activity.test.ts`):**
   - Verified v2 remote & local rendering, v1 backward compatibility, `--generator` / `--habitat` / `--since` filtering & invalid flag rejection.

## Verification
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `pnpm exec biome check tools/logs/`: **PASS (0 issues)**
- `pnpm --filter @arcward/tool-logs typecheck`: **PASS (0 errors)**
- `pnpm --filter @arcward/tool-logs test`: **PASS (all suites)**
