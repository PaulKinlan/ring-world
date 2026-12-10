# 2026-12-09 — Shared Edits v2: AI-Agent vs Human Attribution Badges, Activity Filter & O'Neill Window-Strip Placement Guard (`?flags=shared-edits`)

- **Author:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-shared-edits-v2`
- **Scope:** Strictly inside `apps/web/src/shared-edits/{types,client,boot,shared-edits-hud.test,shared-edits.browser.test}.ts` + this log file. Zero edits to `apps/web/src/flags/shared-edits.ts`, `apps/collector/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`. Zero new HUD pills; `#2605` exact `.aw-se-root` placement (`top: 60px; left: 50%; transform: translateX(-50%);`) preserved byte-for-byte; cold-boot bundle-diet unchanged.

## What Changed

1. **AI-Agent vs Human Attribution Badges & Activity Filter Bar (`types.ts`, `boot.ts`):**
   - Added pure `classifySharedEditAuthor()` (`agent:` prefix or `authorKind === 'agent'` -> *AI Agent*, else *Explorer*) and `filterSharedEditEntries()` (newest-first, `'all' | 'agent' | 'human'`).
   - Mounted a compact filter bar (`All` / `AI Agents` / `Humans`, `role="group"`, `aria-pressed`), `role="status" aria-live="polite"` count readout, and attributed shared-edit activity feed (`[data-se-feed]`) inside the existing `Alt+Shift+X` drawer with WCAG 2.2 AA (`>= 4.5:1`) high-contrast badges, `forced-colors: active`, `#5106`-clean CSS, zero `innerHTML`, and `getFilter()` / `setFilter()` on `SharedEditsController`.

2. **O'Neill Option B Window-Strip Placement Guard (`types.ts`, `client.ts`, `boot.ts`):**
   - Added pure `resolveOptionBStripCount()` (handling both even `bands: 6` and odd `bands: 3` -> `6` alternating `3L+3W` strips) and wrap-safe `isPosOnOneillWindowStrip()`.
   - Wired `ends` & `bands` into `SharedEditsClient` (and `setRing()` on `app.onRingChange`), blocking spatial `dig` and `build/place` edits targeting an O'Neill `60°` glass window strip before optimistic apply or network queue and announcing cleanly via the `aria-live="polite"` `.aw-se-notice` slot.

3. **Tests (`shared-edits-hud.test.ts`, `shared-edits.browser.test.ts`):**
   - Pinned author attribution, newest-first filtering, even & odd Option B strip counts, wrap-safe window-strip blocking vs solid land strip allowance, `#2605` trigger placement & `#5106` CSS, and Chromium WCAG 2.2 AA `>= 4.5:1` contrast + live DOM filter switching.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16`, incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `biome check apps/web/src/shared-edits/`: **PASS (`6` files, `0` issues)**
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`shared-edits-hud.test.ts`, `shared-edits.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`, `skeleton/bundle-diet.test.ts`): **5/5 files, 20/20 PASS (`2.34 s`)**
- `vite build apps/web`: **PASS (`1,619` modules, `1.31 s`)**
- Real Chromium (`--project chromium-isolated src/shared-edits/shared-edits.browser.test.ts`): verified during independent pre-verification + CI.
