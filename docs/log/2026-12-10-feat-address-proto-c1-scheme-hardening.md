# 2026-12-10 — `@arcward/address` Scheme, C1/Percent-Encoded Control-Char & Prototype Hardening (PR `#136`)

- **Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-address-proto-c1-scheme-hardening`
- **Owned files touched:**
  - `packages/address/src/address.ts`
  - `packages/address/src/names.ts`
  - `packages/address/src/address.edge.test.ts`
  - `docs/log/2026-12-10-feat-address-proto-c1-scheme-hardening.md`

## What changed & bugs fixed

1. **`packages/address/src/address.ts`:**
   - **Strict `http:`/`https:` origin stripping in `parseAddress()`:** Replaced permissive `/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i` with `/^https?:\/\/[^/?#]+/i` so `javascript://`, `file://`, `data://`, `ftp://`, and hostless `http:///` URLs are rejected instead of being silently stripped as valid origins (while keeping `http://host/r/...`, `https://host/w/...`, and protocol-relative `//host/r/...` & `//host/w/...` supported).
   - **C1 & percent-encoded control-character rejection:** Extended `hasControlChars()` to reject C1 controls (`0x80..0x9f`) alongside C0/DEL, and checked `hasControlChars()` on decoded ring, sector, and `<x>,<y>` segments after `decodeSegment()` so percent-encoded control characters (`%00`, `%0a`, `%7f`, `%c2%85`) are rejected cleanly instead of bypassing input validation.
   - **Own-property guards across `formatAddress()`, `isSharedAddress()`, and `toggleSharedAddress()`:** Added `ownProp()` (`Object.hasOwn`) for all address fields (`ring`, `shared`, `sector`, `x`, `y`, `t`, `look`, `alt`, `gen`, `overrides`, `flags`) and override fields (`ringClass`, `radiusM`, `widthM`, `light`, `dayLengthS`, `gravityG`, `oceanFraction`, `starClass`, `ends`, `bands`) so prototype-inherited properties cannot leak into canonical URLs or flip `/w/` shared mode.
2. **`packages/address/src/names.ts`:**
   - Wrapped `rand()` inside `try/catch` in `unitRand()` (and verified `typeof v === 'number'`) so a throwing custom RNG falls back cleanly to `0` instead of crashing `randomRingName()`.
3. **`packages/address/src/address.edge.test.ts`:**
   - Added regression tests covering non-`http(s)` scheme rejection, C1 and percent-encoded C0/DEL/C1 control characters across ring/sector/xy segments, prototype-inherited `WorldAddress` and `RingOverrides` fields across `formatAddress`/`isSharedAddress`/`toggleSharedAddress`, and throwing RNG fallback.

## Verification

- `pnpm exec biome check packages/address/src/`: **12 files, 0 issues**
- `pnpm exec tsc -p packages/address/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/address exec vitest run`: **5/5 files, 109/109 PASS (`1.04 s`; `featureName 1,000 names: 0.59 ms` vs `5 ms` budget)**
