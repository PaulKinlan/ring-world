# 2026-12-10 — `pnpm logs activity` v3 Observatory Digest & CLI Join Commands

- **Tool / Model:** `[antigravity gemini-4-neon]` (`contracts` worker)
- **Branch:** `antigravity/feat-logs-activity-v3-observatory-digest`
- **Scope (`owns`):** `tools/logs/src/{activity-digest.ts,activity.ts,args.ts,run.ts,remote.ts,index.ts,activity.test.ts}` + this log file (zero third-party deps, zero edits outside `tools/logs/**`).

## What Changed

1. **M3/M4/M5/M6 Feature Activity Breakdown (`activity-digest.ts`, `activity.ts`):**
   - Added pure classifier `classifyActivityMilestone` and aggregator `buildMilestoneBreakdown` bucketing recent shared-world activity into **M3 Living World** (`fauna`/`ecology`/`caves`/`flora`), **M4 Shared Worlds & Transit** (`cairn`/`echo`/`marking`/`transit`/`relay`), **M5 Survival, Building & Digging** (`build`/`dig`/`shelter`/`hearth`/`survival`), and **M6 System Space, Orbital & MCP** (`orbital`/`launch`/`system-space`/`mcp`/`webmcp`).
   - Added newest pluggable generator slugs (`sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`) to `KNOWN_GENERATOR_SLUGS`.
2. **`--markdown` & `--join-cmd` Output Support (`args.ts`, `activity-digest.ts`, `activity.ts`, `run.ts`, `remote.ts`, `index.ts`):**
   - Added `--markdown` (GitHub-Flavored Markdown observatory digest with summary, M3–M6 feature table, active worlds table, and recent activity table) and `--join-cmd` (canonical `/w/<ringKey>?flags=shared-edits,live-presence` URLs and habitat-aware `tools/mcp-explorer` CLI join commands with Option B `--ends caps --bands 6 --avoid-windows`).
   - Enforced strict ring-key validation (`isStrictObservatoryRingKey`, rejecting `..`, `:`, slashes, and shell metacharacters) and CLI flag validation (rejecting `--markdown --json` and non-`activity` use).

## Verification

- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check tools/logs/`: 0 issues
- `tsc -p tools/logs/tsconfig.json --noEmit`: 0 errors
- `@arcward/tool-logs` Vitest: PASS
