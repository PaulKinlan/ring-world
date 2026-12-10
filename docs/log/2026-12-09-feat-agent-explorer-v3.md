# 2026-12-09 — Agent Explorer v3 (`?flags=agent-explorer`): Mission Personas, Live Perception Readout & 1-Click MCP Mission Prompt Copy

**Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-agent-explorer-v3`

## What Changed

Upgraded **Agent Explorer (`?flags=agent-explorer`)** to **v3**, strictly inside `apps/web/src/agent-explorer/**` (zero edits to `apps/web/src/flags/agent-explorer.ts`, `packages/core`, `packages/ui`, other HUD modules, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills; existing bottom-center `.aw-ae-root` trigger/drawer placement preserved byte-for-byte):

1. **4 Selectable Exploration Personas (`apps/web/src/agent-explorer/personas.ts`, `types.ts`, `engine.ts`, `boot.ts`):**
   - Added `Scenic Surveyor`, `Coastal Scout`, `O'Neill Strip Patrol`, and `High Soarer` inside `.aw-ae-drawer` (`role="group"`, `aria-pressed` toggle chips).
   - Each persona tunes waypoint cadence (`maxDurationS`), waypoint hop scale, preferred altitude band (respecting the `0.85 * R` closed-cylinder ceiling and keeping ground companions safely grounded), target routing preferences (coastal shelf probes for `Coastal Scout`, Land Strip centerline corridors for `O'Neill Strip Patrol`, thermal overlook climbs for `High Soarer`), and generator-aware commentary across all 11 built-in generators (`listWorldGenerators()` parity) plus `karst-towers-v1`, `braided-delta-v1`, and unknown-ID fallback.
   - Normalized both even (`bands: 6`) and odd (`bands: 3`) Option B band counts identically (`3` Land + `3` Window = `6` strips, capped safely at 12 pairs).
2. **Live Perception Readout (`What the Agent Sees`):**
   - Added a compact 2-column metric card (`[data-ae-perception="readout"]`) inside `.aw-ae-drawer` displaying Generator & Biome (`[data-ae-metric="biome"]`), Altitude & Gravity (`[data-ae-metric="altitude"]`), Option B Land-Strip status & avoided window-strip count (`[data-ae-metric="strip"]`, tracked live via `avoidedWindowStrips`), Next Waypoint distance & bearing (`[data-ae-metric="waypoint"]`), and live intent (`[data-ae-metric="intent"]`, `role="status" aria-live="polite"`).
3. **1-Click "Copy MCP Mission Prompt" (`personas.ts`, `boot.ts`):**
   - Added `buildMcpMissionPrompt()`, controller methods `getMcpMissionPrompt()` & `copyMcpMissionPrompt()`, and `button[data-action="copy-mcp-prompt"]` (`#f8fafc` on `#0369a1` = `5.68:1` WCAG 2.2 AA) with Clipboard API + `execCommand('copy')` fallback + `copyText` test seam, polite live status confirmation (`[data-ae-copy-status]`), `@media (forced-colors: active)`, `#5106`-clean CSS, zero `innerHTML`, capture-phase `Escape`, and full idempotent `stop()` cleanup (including copy-status reset timer).
4. **Tests:**
   - Expanded `apps/web/src/agent-explorer/agent-explorer.test.ts` (all 4 personas, 11+ generator commentary parity, even/odd Option B strip counting, `avoidedWindowStrips`, live perception readout, and MCP prompt copy).
   - Added `apps/web/src/agent-explorer/agent-explorer-v3.browser.test.ts` (real Chromium WCAG 2.2 AA contrast, persona toggle, readout, Copy MCP Prompt button, Clean View hiding, Escape, and `stop()` cleanup).

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `pnpm exec biome check apps/web/src/agent-explorer/`: **PASS (`7` files, `0` errors, `0` warnings)**
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`agent-explorer.test.ts`, `flags.test.ts`, `bundle-diet.test.ts`, `flag-hub/catalog.test.ts`): **4/4 files, 19/19 PASS (`1.82 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`1,675` modules, `1.46 s`)**
- Real Chromium `agent-explorer-v3.browser.test.ts` runs in CI / unsandboxed Chromium.
