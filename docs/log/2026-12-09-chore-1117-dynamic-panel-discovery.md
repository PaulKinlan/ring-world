# 2026-12-09 — `#1117` Eliminate hardcoded panel array conflict hotspot in `packages/ui/src/mount.browser.test.ts`

- **Agent:** `[antigravity render-taa]` (`gemini-4-neon-xhigh`)
- **Branch:** `antigravity/chore-1117-dynamic-panel-discovery`
- **Issue:** `Closes #1117`

## What was done

Replaced the hardcoded alphabetized panel ID list in `packages/ui/src/mount.browser.test.ts` (which caused avoidable merge conflicts whenever parallel PRs added new UI panels) with dynamic `discoverPanels()` + `import.meta.glob('./panels/*/panel.ts')` invariant checks:

- Dynamically scans every `./panels/*/panel.ts` folder and verifies each module default-exports a `Panel` whose `id` matches its folder name.
- Verifies `discoverPanels()` returns every discovered panel with strict `id` uniqueness, valid kebab-case `id`, valid `PanelArea`, finite `order`, callable `mount()`, and deterministic canonical sort order (`order`, then `id.localeCompare`).
- Verifies release-mode (`dev: false`) mount placement into `.aw-<area>`, `devOnly` exclusion in release builds and inclusion when `dev: true`, `toggled` hidden-at-start behavior, dormant default-flag preservation across unrelated `ui.update()` + `ui.flush()` passes, and clean `.aw-ui` teardown on `ui.destroy()`.
- Kept edits strictly within lines 8–104 of `packages/ui/src/mount.browser.test.ts` (zero `performance.now()` additions and disjoint from `PR #1077`'s timing-test edits).

## Verification (post-final-edit, local Apple Silicon + headless Chromium)

- `pnpm exec biome check packages/ui/src/mount.browser.test.ts`: **1 file checked, 0 issues**
- `node tools/check/src/cli.ts`: **passed** (`layers, imports, determinism, task files, wgsl`)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: **4/4 tasks passed** (`1.114 s`)
- `pnpm --filter @arcward/ui exec vitest run src/mount.browser.test.ts --silent=false`: **1/1 file, 22/22 tests passed** (`4.30 s`, headless Chromium)

## Left unfinished

None.
