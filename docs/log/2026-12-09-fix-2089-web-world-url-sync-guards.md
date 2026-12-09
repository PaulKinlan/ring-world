# Session Log — 2026-12-09 — Fix #2089 (`apps/web/src/{world.ts,url-sync.ts}` guards & tests)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Issue:** #2089 (`Closes #2089`)
**Branch:** `antigravity/fix-2089-web-world-url-sync-guards`

## What changed

Strictly inside `apps/web/src/{url-sync.ts,world.ts,url-sync.test.ts,world.test.ts}`:

1. **`apps/web/src/url-sync.ts` (`throttle`):**
   - Clamped finite `minIntervalMs` into `[0, 2_147_483_647]` (`MAX_TIMEOUT_MS`) and defaulted nullish `clock` to `realClock`.
   - Wrapped `clock.now()` via `safeClockNow()` and rebased `last` on backward clock jumps (`now < last`) so non-finite, throwing, or backward clocks never stall address-bar sync or pass `NaN` into `setTimeout`.
   - Isolated `write()`, `setTimeout()`, and `clearTimeout()` throws cleanly, clearing `timer = undefined` ahead of `clearTimeout()`.
2. **`apps/web/src/world.ts`:**
   - Guarded `sectorCounts(spec)` against degenerate/non-finite `circumferenceM`/`widthM`/`size` so `along >= 1` and `maxAbsJ >= 0` always (preventing `counts.along - 1 === -1` -> `encodeSector(-1, j)` `RangeError`).
   - Added `safeAbsSOnRing(pos, circumferenceM)` using component-wise tile-count wrapping when `absS(pos)` overflows float64 (`pos.ts0 = 1e308`), keeping the exact fast path on normal coords across `sectorOf()`, `timeForT()`, and `tAt()`.
   - Guarded `placeFromAddress()` against nullish/degenerate `spec`/`a`, overflowing `ax * 1000` / `ay * 1000`, and non-array `a.look`; guarded `addressFromView()` against extreme `rawYaw / DEG` overflow (`floorMod(Infinity, 360) = NaN`), non-array `view.look`, and non-finite `view.timeS`.
3. **`apps/web/src/url-sync.test.ts` & `world.test.ts`:**
   - Added regression tests covering all backward/NaN/throwing clock, degenerate ring, extreme `ts0 = 1e308`, and huge `x`/`y`/`yaw` paths.

## Verification

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web typecheck`: **PASS** (browser + node)
- `pnpm --filter @arcward/web exec biome check src/url-sync.ts src/world.ts src/url-sync.test.ts src/world.test.ts`: **PASS** (`4` files, `0` issues)
- `pnpm --filter @arcward/web exec vite build`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/url-sync.test.ts src/world.test.ts`: **PASS** (`2/2` files, `14/14` tests)
