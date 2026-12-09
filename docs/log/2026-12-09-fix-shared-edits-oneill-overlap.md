# 2026-12-09 — Fix `?flags=shared-edits` top-center overlap under O'Neill & first-light bars

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-shared-edits-oneill-overlap`
- **Scope:** `apps/web/src/shared-edits/{boot,shared-edits.browser.test}.ts` + this log file

## Problem found during live Chrome Apple Metal 3 showcase audit
On `origin/main` (`db6859d4`, `1440×900`), opening `/?flags=oneill-cylinder,field-guide,fast-travel,shared-edits&preset=island-three-banded` mounted `.aw-se-root` at `top: 60px; left: 50%; transform: translateX(-50%); z-index: 14`, placing it directly underneath `.aw-oneill-pill` (`top: 64..100px; z-index: 25`) — a **`176×28 px` overlap** that completely buried the `shared-edits` pill. The same collision occurs with `.aw-first-light` (`top: 64..102px; z-index: 23`) when paired with `?flags=living-explore`.

## Fix
- **`apps/web/src/shared-edits/boot.ts`**: Preserves standalone `top: 60px` unchanged while yielding `.aw-se-root` to `top: 108px` whenever `.aw-oneill-pill:not([hidden])` or `.aw-first-light:not([hidden])` is visible (`6–8 px` clearance).
- **`apps/web/src/shared-edits/shared-edits.browser.test.ts`**: Pins computed-style transitions (`60px -> 108px -> 60px`) for both `.aw-oneill-pill` and `.aw-first-light`.

## Verification
- `node tools/check/src/cli.ts`: **16/16 checks PASS**.
- `./node_modules/.bin/biome check apps/web/src/shared-edits/`: **6 files, 0 issues**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **0 errors**.
- `@arcward/web` Node Vitest (`src/shared-edits/`, `src/skeleton/bundle-diet.test.ts`, `src/skeleton/flags.test.ts`): **4/4 files, 15/15 PASS**.
- `@arcward/web` real Chromium Vitest (`--project chromium-isolated src/shared-edits/shared-edits.browser.test.ts`): **1/1 PASS (`45 ms`)**.
- `./node_modules/.bin/vite build apps/web`: **1,722 modules built cleanly**.
