# 2026-12-09 — Multiplayer Phase-3 Web Client Shared Edits & Rollback Bridge (`?flags=shared-edits`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-web-shared-edits`

## Summary (`docs/design/37-mcp-webmcp-and-shared-worlds.md`)
Implements the Phase-3 browser client bridge & rollback HUD for shared-world digging and building strictly inside `apps/web/src/shared-edits/**` and `apps/web/src/flags/shared-edits.ts` (zero `packages/core`, lockfile, or `flag-hub` edits; cold-boot-diet safe):

- `apps/web/src/shared-edits/types.ts`: bit-exact 32 m volume chunk & Level-5 2,048 m region math (`chunkAndRegionForPos`) matching `@arcward/collector` `shared-edits/validate.ts`, client-side validation (`dig` radius `[0.2, 3.0] m`, closed build `partKind`/`material` catalogs, `agent:<provider>:<slug>` anti-spoofing), `/w/` pathname guard (`isSharedWorldPathname`), and collision-free `Alt+Shift+X` `#5106` hotkey guard (`shouldToggleSharedEditsHud`).
- `apps/web/src/shared-edits/client.ts`: `SharedEditsClient`:
  - Strict `/r/` zero-network silence (`fetch` never called on untouched `/r/` worlds).
  - Optimistic local delta overlay with idempotent `clientOpId`, server ack promotion, instant automatic rollback on `403` (`protected_zone` / `forbidden_owner`) and `409` (`conflict`), and capped exponential backoff on transient `429`/`5xx`.
  - 32 m chunk delta polling with `hideAgents` filtering + cursor rewind on re-enable.
  - Local `undoLastLocalOp()` and 1-action `rollbackAuthorEdits()`.
- `apps/web/src/shared-edits/boot.ts`: `attachSharedEdits(app, opts?)` bridging `arcward:shared-edits-op`, `arcward:shared-edits-status`, `arcward:shared-edits-delta`, `app.onRingChange`, and a compact WCAG 2.2 AA zero-`innerHTML` `#5106`-compliant HUD pill & collapsible drawer (`Alt+Shift+X`, `Escape` closes, hidden in Clean View, ref-counted `<style>` teardown).
- `apps/web/src/flags/shared-edits.ts`: cold-boot-diet-safe lazy flag auto-discovered by Flag Hub & `skeleton/flags.ts`.
- `apps/web/src/shared-edits/shared-edits.test.ts` & `apps/web/src/shared-edits/shared-edits.browser.test.ts`: comprehensive Node + Chromium DOM test suites.

## Verification
- `pnpm exec biome check apps/web/src/shared-edits/ apps/web/src/flags/shared-edits.ts`: 6 files, 0 issues.
- `node tools/check/src/cli.ts`: 14/14 repo checks PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`).
- `pnpm --filter @arcward/web exec tsc --noEmit` (`tsconfig.json` & `tsconfig.node.json`): PASS (`0` errors).
- `pnpm --filter @arcward/web exec vitest run --project node src/shared-edits/shared-edits.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts`: **3/3 files, 12/12 tests PASS** (`4.98 s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/shared-edits/shared-edits.browser.test.ts`: **1/1 file, 1/1 test PASS** (`41 ms`).
- `pnpm --filter @arcward/web exec vite build`: PASS (`1,024` modules, `2.30 s`).
