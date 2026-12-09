# 2026-12-09 — Fix `?flags=ring-minimap` × `PERFORMANCE` HUD Overlap

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-ring-minimap-perf-overlap`
- **Files changed (`apps/web/src/ring-minimap/**` + log):**
  - `apps/web/src/ring-minimap/boot.ts`
  - `apps/web/src/ring-minimap/ring-minimap.test.ts`
  - `apps/web/src/ring-minimap/ring-minimap.browser.test.ts`

## Problem Found Live on Chrome Apple Metal 3 (`origin/main@6c62391a`)
`?flags=ring-minimap` (`#2641`) positioned `.aw-rm-root` at `top: 170px; right: 14px;`, sitting directly on top of the expanded `PERFORMANCE` HUD (`218×298 px` overlap), obscuring all `THREADS` and GPU pass timings.

## Fix
- Moved `.aw-rm-root` in `apps/web/src/ring-minimap/boot.ts` to `top: 112px; right: 372px;` (just left of the `PERFORMANCE` HUD and cleanly below `COMPASS`, `?` `controls-guide`, and `first-light`), clearing `PERFORMANCE`, `PRIVACY`, `COMPASS`, `first-light`, `audio-captions`, `RING`, `TIME`, and the center ring arch.
- Updated CSS & computed-style assertions in `ring-minimap.test.ts` and `ring-minimap.browser.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`15/15` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/ring-minimap/`: PASS (`4` files, `0` issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (`0` errors)
- `@arcward/web` Node Vitest `src/ring-minimap/`: **1/1 file, 4/4 PASS (`448 ms`)**
- `@arcward/web` Chromium `chromium-isolated` `src/ring-minimap/ring-minimap.browser.test.ts`: **1/1 file, 1/1 PASS (`12 ms`)**
- `vite build apps/web`: PASS (`1,523` modules, `2.01 s`)
- Live Chrome Apple Metal 3 Playwright audit (screenshots inspected by eye):
  - `/?flags=ring-minimap&t=0.35` (`1440×900`): **`9/9` panels, `0` overlaps, `0` errors**
  - `/?flags=living-explore,ring-minimap&t=0.35` (`1440×900`): **`16/16` panels, `0` overlaps, `0` errors**
