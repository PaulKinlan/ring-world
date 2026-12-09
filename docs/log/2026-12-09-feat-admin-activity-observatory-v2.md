# Admin Live Activity & MCP Observatory v2 (`GET /admin/api/activity` & `/admin#activity`)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-admin-activity-observatory-v2`

## What Changed
Strictly inside `apps/collector/src/routes/admin-activity.{ts,test.ts}`, `apps/collector/src/routes/admin-page.{ts,test.ts}`, and this log file (zero edits to `apps/collector/src/mcp/`, `wrangler.jsonc`, `packages/core`, `apps/web/`, `tools/`, or `pnpm-lock.yaml`):

1. **World Generator & Habitat Breakdown (`apps/collector/src/routes/admin-activity.ts`):**
   - Added `resolveActivityWorldMetadata`, `classifyActivityHabitat`, and `extractAgentProvider` with deterministic mapping across curated O'Neill presets (`island-three-banded` -> `oneill-banded-v1` / `O'Neill Option B`, `island-three`/`rama` -> `oneill-habitat-v1` / `O'Neill Option A`), registered `@arcward/worldgen` generator slugs, optional op `payload_json` hints (`generator`, `ends`, `bands`), and safe `@arcward/ringspec` defaults when metadata is absent.
   - Enriched every `AdminActivityWorldRow` with additive `generator`, `habitatType` (`open | oneill-option-a | oneill-option-b`), and `habitatLabel` (`Open Ringworld | O'Neill Option A | O'Neill Option B`).
   - Added additive `generatorBreakdown`, `habitatBreakdown`, and `agentSummary` (`totalAgentOps`, `distinctAgents`, `agentSharePct`, `agentActiveWorlds`, `providers[]`, `topAgents[]`) to `AdminActivityResponse` while preserving 100% backward compatibility with existing `summary`, `activeWorlds`, and `entries` shapes (`pnpm logs activity` safe).
2. **`/admin#activity` UI v2 (`apps/collector/src/routes/admin-page.ts`):**
   - Added **Agent & MCP Explorer Activity Summary** panel (AI share %, distinct agents, agent-active worlds, provider table, and top active AI/MCP agents table).
   - Added side-by-side **Habitat Breakdown** and **World Generator Breakdown** tables + `Generator` and `Habitat` badge columns on **Active Shared Worlds**.
   - Added instant client-side **Live world-slug / generator / author search** (`activitySearch`, `filterActivityRecords`) with `aria-live="polite"` match counts.
   - Added **1-Click Copy `pnpm logs activity` command** bar (`buildLogsActivityCommand`, `data-activity-copy-cmd`, Clipboard API -> `execCommand('copy')` textarea fallback with `finally` cleanup, shell-injection-safe ring validation, and `aria-live="polite"` confirmation).
   - Preserved zero `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` and added `:focus-visible` outlines for WCAG 2.2 AA compliance.
3. **Unit Tests (`admin-activity.test.ts`, `admin-page.test.ts`):**
   - Verified World Generator & Habitat breakdowns, Agent/MCP Explorer provider + top-agent aggregations, safe metadata defaults, inline `<script type="module">` syntax parsing (`new Script`), XSS escaping, `buildLogsActivityCommand` injection filtering, and `filterActivityRecords`.

## Verification
- `node tools/check/src/cli.ts`: **PASS (16/16)**
- `pnpm exec biome check apps/collector/src/routes/admin-activity.ts apps/collector/src/routes/admin-activity.test.ts apps/collector/src/routes/admin-page.ts apps/collector/src/routes/admin-page.test.ts`: **PASS (4 files, 0 issues)**
- `pnpm --filter @arcward/collector exec tsc --noEmit -p tsconfig.json`: **PASS (0 errors)**
- `pnpm --filter @arcward/collector exec vitest run src/routes/admin-activity.test.ts src/routes/admin-page.test.ts src/admin-access.test.ts`: **PASS (3/3 files, 31/31 tests)**
