# 2026-12-09 — Fix `?flags=ring-atlas` top-center overlap under O'Neill & first-light bars

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-ring-atlas-oneill-overlap`
- **Scope:** `apps/web/src/ring-atlas/{boot,ring-atlas.browser.test}.ts` + this log file

## Problem found during live Chrome Apple Metal 3 showcase audit
On `origin/main` (`b5c7195e`), opening `/?flags=oneill-cylinder,ring-atlas&preset=island-three-banded` mounted `.aw-atlas-trigger` at `top: 60px; left: 50%; transform: translateX(-50%); z-index: 14`, which placed it directly underneath `.aw-oneill-pill` (`top: 64px..100px; left: 50%; z-index: 25`) — a **`156×28 px` overlap** that completely buried the `Atlas · 0 (Alt+Shift+Z)` trigger and blocked pointer clicks from opening the Ring Atlas dialog. The same `top: 60px..92px` collision occurred with `.aw-first-light` (`top: 64px..102px; left: 50%; z-index: 23`) when pairing `?flags=living-explore,ring-atlas`.

## Fix
- **`apps/web/src/ring-atlas/boot.ts`**: Added CSS `:has()` rules preserving the exact standalone `top: 60px` anchor when neither top-center bar is visible, while yielding `.aw-atlas-trigger` to `top: 108px` whenever `.aw-oneill-pill:not([hidden])` or `.aw-first-light:not([hidden])` is visible (`6–8 px` vertical clearance).
- **`apps/web/src/ring-atlas/ring-atlas.browser.test.ts`**: Pinned computed-style transitions (`60px` standalone -> `108px` with visible `.aw-oneill-pill` or `.aw-first-light` -> `60px` once `[hidden]`).

## Verification
- `node tools/check/src/cli.ts`: **16/16 checks PASS** (`layers`, `imports`, `determinism`, `task files`, `wgsl`, `lockfile`, `decisions`, `models`, `perf-now`, `exports`, `wasm-budget`, `no-innerhtml`, `no-aw-ui-hidden`, `ui-hygiene`, `content-manifest`, `test-hygiene`).
- `./node_modules/.bin/biome check apps/web/src/ring-atlas/`: **4 files, 0 issues**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **0 errors**.
- `@arcward/web` Node Vitest (`src/ring-atlas/`, `src/skeleton/bundle-diet.test.ts`, `src/skeleton/flags.test.ts`): **3/3 files, 12/12 PASS (`1.09 s`)**.
- `@arcward/web` real Chromium Vitest (`--project chromium-isolated src/ring-atlas/ring-atlas.browser.test.ts`): **1/1 PASS (`33 ms`)**.
- `./node_modules/.bin/vite build apps/web`: **1,679 modules built cleanly**.
- **Live Chrome Apple Metal 3 visual verification (`1440×900`, inspected by eye, `0` console/page/WebGPU errors):**
  - `/?flags=oneill-cylinder,ring-atlas&preset=island-three-banded`: `11/11` panels, **`0` overlaps**, `ring-atlas` cleanly centered at `t: 108..140` below `.aw-oneill-pill` (`t: 64..100`), click opens `dialog.aw-atlas-dialog` (`opened: true`).
  - `/?flags=living-explore,ring-atlas`: `18/18` visible HUD panels, **`0` overlaps**, `ring-atlas` cleanly centered at `t: 108..140` below `.aw-first-light` (`t: 64..102`), `60 fps`.
