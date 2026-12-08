# 2026-12-08: fix #71 address accept open class and star names (Antigravity, Gemini 4 Neon High)

- Updated `packages/address/src/address.ts` to replace the fixed `RING_CLASSES` and `STAR_CLASSES` lists with `/^[a-z][a-z0-9-]*$/` validation (`className()`), matching `@arcward/content`'s schema pattern and decision `2026-12-08-open-ring-classes`, while leaving `LIGHT_KINDS` fixed (`squares`, `orbital`, `artificial`). Unknown well-formed class/star names now pass through to `@arcward/ringspec`, which corrects them and reports the correction.
- Updated and expanded `packages/address/src/address.test.ts` to cover open well-formed `?class=` and `?star=` names (including round-tripping), dropping malformed names (`''`, `'1ring'`, `'-ring'`, `'Great'`, `'my_ring'`, `'my%20ring'`, `'ring!'`), and exercising custom names in the 20k random round-trip test.
- Verification:
  - `pnpm test address`: 4 test files, 77 tests passed in 399 ms (including 20k random round-trip test with custom class/star names).
  - `pnpm --filter @arcward/address typecheck && pnpm --filter @arcward/address lint`: clean (`Checked 12 files in 5ms. No fixes applied.`).
  - `TURBO_SCM_BASE=origin/main pnpm check`: passed (`repo checks passed: layers, imports, determinism, task files`; 12/12 affected Turbo tasks across `@arcward/address`, `@arcward/sim`, `@arcward/ui`, `@arcward/web`).
