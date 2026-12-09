# 2026-12-09 — Shared Worlds Directory v2 (`?flags=shared-directory`): Habitat/Generator Filter Bar, AI-Agent Activity Badges & 1-Click MCP Join CLI

**Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-shared-directory-v2`

## What Changed

Upgraded **Shared Worlds Directory (`?flags=shared-directory`)** to **v2**, strictly inside `apps/web/src/shared-directory/**` (zero edits to `apps/web/src/flags/shared-directory.ts`, `apps/collector/`, `packages/core`, `packages/ui`, other HUD modules, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills; existing `.aw-sd-host` top-center placement `top: 60px; left: 50%; transform: translateX(-50%);`, `Alt+Shift+7` shortcut, and `/r/` privacy-consent gate preserved byte-for-byte):

1. **Search + Filter Chips (`apps/web/src/shared-directory/model.ts`, `boot.ts`):**
   - Added `SHARED_DIRECTORY_FILTERS` (`All | Open Rings | O'Neill Cylinders | With Activity`), `filterSharedDirectoryEntries()`, live search input (`.aw-sd-search-input[role="searchbox"]`), `role="group"` `aria-pressed` filter chips, polite `aria-live="polite"` result count (`[data-sd-result-count]`), and empty-filter state with 1-click **Reset Filters**.
2. **Habitat Class, Generator & AI-Agent Activity Badges (`model.ts`, `boot.ts`):**
   - Extended `parseDirectoryResponse()` cleanly with 100% backwards compatibility for minimal `/_/w/directory` payloads while honoring explicit collector fields (`ends`, `bands`, `radiusM`, `generator`, `habitatClass`, `agentOpCount`) and inferring canonical O'Neill / biome slug hints cleanly.
   - Displays `Ringworld` / `Island Three` / `Rama` habitat badges (`.aw-sd-habitat-badge`), readable generator labels across all 13+ built-in generators (`.aw-sd-gen-badge`), and `AI Explorers Active` badges (`.aw-sd-agent-badge`) on each card.
3. **1-Click "Copy MCP Join CLI" (`model.ts`, `boot.ts`):**
   - Added `buildMcpJoinCliCommand(ringKey, origin)` producing `node tools/mcp-explorer/src/cli.ts explore --url <origin>/mcp --ring <ringKey> --world-mode shared` with strict `http(s)://` origin & ring-slug validation.
   - Added `button[data-action="copy-mcp-join"]` (`#f8fafc` on `#075985` = `7.24:1` WCAG AAA) alongside each card's **Join World** link (Clipboard API + `execCommand('copy')` fallback + `copyText` test seam, `role="status" aria-live="polite"` feedback, copy-reset timer cleared in `stop()`), `@media (forced-colors: active)`, `#5106`-clean CSS, zero `innerHTML`, capture-phase `Escape`, and full idempotent `stop()` cleanup.
4. **Tests:**
   - Expanded `apps/web/src/shared-directory/shared-directory.test.ts` (7/7 tests) and `apps/web/src/shared-directory/shared-directory.browser.test.ts` (WCAG 2.2 AA contrast, filter chips, habitat/generator badges, search + reset, and 1-click Copy MCP Join CLI).

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `pnpm exec biome check apps/web/src/shared-directory/`: **PASS (`4` files, `0` issues)**
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`shared-directory.test.ts`, `flags.test.ts`, `bundle-diet.test.ts`, `flag-hub/catalog.test.ts`): **4/4 files, 19/19 PASS (`1.81 s`)**
- `pnpm --filter @arcward/web build`: **PASS**
- Real Chromium `shared-directory.browser.test.ts` runs in CI / unsandboxed Chromium.
