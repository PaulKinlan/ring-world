# 2026-12-08: Use JIT-warmed spaced median for touch pointermove budget test (#571)

- **Agent:** `[antigravity render-terrain hydrogen-l-tf-xhigh]`
- **Issue:** `#571`
- **Branch:** `antigravity/fix-571-touch-budget-median`

## What changed

- **`packages/input/src/touch.browser.test.ts` (`describe('budget')`):**
  - Replaced the single cold `1,000`-event dispatch timing check with `5` JIT warmup rounds followed by `20` timed rounds separated by `15 ms` yields (`await new Promise((resolve) => setTimeout(resolve, 15))`), matching the sibling budget pattern in `packages/input/src/input.browser.test.ts:759-786`.
  - Preserved the `2 ms` real budget comment and `10x` (`< 20 ms`) CI assertion (`expect(median).toBeLessThan(20)`) under `AGENTS.md` rule 9, and logged `median` / `min` / `max` across the `20` rounds.

## Verification

- `pnpm --filter @arcward/input lint`: pass (`biome check .`, `13` files, `0` errors/warnings)
- `pnpm --filter @arcward/input typecheck`: pass (`tsc --noEmit -p tsconfig.json`)
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/input test`: **5/5 files, 79/79 pass** (`2.25 s` post-merge incl. `#562`, `chromium-isolated`: `touch.browser.test.ts` `21/21` `497 ms`, `input.browser.test.ts` `39/39` `1114 ms`; `[touch budget] 1,000 touch pointermove events, median 0.675 ms, min 0.585 ms, max 0.940 ms over 20 runs`)
- `pnpm --filter @arcward/input exec vitest run src/touch.browser.test.ts --reporter=verbose`: **21/21 pass** (`1.42 s` post-merge, `[touch budget] 1,000 touch pointermove events, median 0.770 ms, min 0.645 ms, max 0.965 ms over 20 runs`)
