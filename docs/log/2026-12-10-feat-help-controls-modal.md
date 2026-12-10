# 2026-12-10 — Bare-`/` `?` Help Button, Controls Guide Modal & Hosted Build Commit Link (`feat-help-controls-modal`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
**Branch:** `antigravity/feat-help-controls-modal`

## Summary

Implemented Paul's `#5323` Item #8 (Bare-`/` `?` Help Button & Controls Guide Modal) and `#5333` (Hosted Build Commit Link in Help modal):

1. **Always-available `?` Help trigger & 6-section Controls Guide `<dialog>` (`packages/ui/src/panels/help/`):**
   - Auto-discovered by `discoverPanels()` (`area: 'top-right'`, `order: 1`, directly below `Share | Saved` with `0 px` overlap at `1440×900` and folded automatically into `.aw-sheet` on phones).
   - Opens on click, `?` hotkey (`shouldHandleHelpHotkey`, guarded against `dialog[open]`, editable elements, modifiers, `repeat`, and Clean View), or `arcward:open-help` custom event; closes cleanly on Escape (`NO_ACTIVE_DOC` isolated), Close button, or backdrop click while restoring focus to the `?` trigger.
   - Closed `<dialog>` carries `hidden` so Tab-reachability invariants in `mount.browser.test.ts` scan only visible controls when closed.
   - Pure DOM (`h()` only, zero `innerHTML`), zero `!important`, full 4-selector Clean View, all 6 `#3053`/`#3088` progressive `max-height` tiers, `@media (prefers-reduced-motion: reduce)`, and full `@media (forced-colors: active)` system-color parity including `:hover` link specificity.
2. **Hosted Build Commit Footer (`apps/web/vite.config.ts`, `apps/web/src/env.d.ts`, `apps/web/src/build-info.ts`, `apps/web/src/main.ts`, `packages/ui/src/types.ts`):**
   - Injects `import.meta.env.ARCWARD_BUILD_COMMIT` (`WORKERS_CI_COMMIT_SHA ?? CF_PAGES_COMMIT_SHA ?? GITHUB_SHA ?? git rev-parse HEAD`) and `ARCWARD_BUILD_TIME` at build time via Vite `define`.
   - `publishBuildInfoToDocument(document)` writes `data-aw-build-commit`, `data-aw-build-short`, `data-aw-build-commit-url`, `data-aw-build-time`, and `data-aw-build-health-url` onto `document.documentElement` in `apps/web/src/main.ts` without pulling any extra module into the cold-boot graph (`bundle-diet.test.ts` stays green).
   - Help modal renders `Running build: <shortSha>` as a clickable GitHub commit link (`https://github.com/PaulKinlan/ring-world/commit/<fullSha>`) alongside a subtle `/health` link, with lazy on-open `/health` JSON hydration fallback (`parseHealthBuildResponse`) only when no build-time commit SHA is present.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- Biome check on all touched files: **0 issues**
- `tsc --noEmit` (`packages/ui/tsconfig.json`, `apps/web/tsconfig.json`, `apps/web/tsconfig.node.json`): **0 errors**
- `@arcward/ui` Node Vitest (`src/panels/help/panel.test.ts`): **4/4 PASS**
- `@arcward/web` Node Vitest (`src/build-info.test.ts`, `src/skeleton/bundle-diet.test.ts`): **2/2 files, 5/5 PASS**
- `@arcward/ui` real Chromium (`--project chromium-isolated src/panels/help/panel.browser.test.ts src/mount.browser.test.ts`): **2/2 files, 24/24 PASS** (`1440×900` `0 px` overlap + full keyboard reachability + build commit link)
- `./node_modules/.bin/vite build apps/web`: **PASS**
