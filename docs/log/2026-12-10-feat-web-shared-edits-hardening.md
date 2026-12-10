# Client-Side Shared-Edits & World Sync Hardening (`?flags=shared-edits`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-web-shared-edits-hardening`
- **Scope:** `apps/web/src/shared-edits/{types.ts,client.ts,boot.ts,shared-edits.test.ts,shared-edits.browser.test.ts}`

## Summary

Hardened the client-side `?flags=shared-edits` module to match the hardened Cloudflare Worker backend (`#3892` + `c15a5198`) and live bare-`/` top-center HUD layout (`#3790`):

1. **Client-Side Coordinate & Region Bounds Parity (`types.ts`):**
   - Aligned `parseRingPos` with `apps/collector/src/shared-edits/validate.ts`: enforces signed int32 `ts0` (`[-0x80000000, 0x7fffffff]`) and finite physical bounds (`|s| <= 1e6`, `|u| <= 1e10`, `|h| <= 1e7`) with `-0` normalization.
   - Exported `SHARED_EDIT_MAX_REGION_COORD = 1_000_000_000` and validated both derived and explicit `chunkX/chunkY/chunkZ/rs/ru` before optimistic apply or network transmission.
2. **Defaulted O'Neill Option B `3L+3W` & Prototype-Key Safety (`types.ts`):**
   - Normalized `spec.generator.trim().toLowerCase()` and treated non-finite/omitted `bands` on `ends === 'caps'` + `oneill-banded-v1` as `6` strips (`3L+3W`) while preserving explicit Option A (`bands < 2 -> 0`) and open rings (`0`).
   - Replaced bare `in`/property accesses with `Object.hasOwn` across `classifySharedEditCategory`, `filterSharedEditEntries`, `parseSharedWorldSyncFeedback`, and `validateClientSharedEditOp`.
3. **Resilient Sync Backoff & Malformed Response Isolation (`client.ts`):**
   - Added `405` and `415` to `isPermanentRejectStatus` so unsupported-method/content-type responses roll back immediately instead of burning 6 exponential retries.
   - Added numeric `Retry-After` header support (clamped to `[baseBackoffMs, MAX_BACKOFF_MS]`) on `429`/`5xx` retries.
   - Guarded `pullChunk` against out-of-bounds chunk coordinates, `null`/primitive items inside `data.ops`, and non-finite `createdAt` values (preventing unhandled `TypeError` console noise).
4. **Top-Center `.aw-live-presence` & `.aw-mcpc-trigger` Yield Parity (`boot.ts`):**
   - Added `.aw-live-presence:not([hidden])` and `.aw-mcpc-trigger:not([hidden])` into `.aw-se-root`'s equal-specificity `:where(body:has(...))` top-center yield stack (`108px -> 152px -> 196px`, zero `!important`), guaranteeing `0 px` overlap when Live Presence or MCP Connect pills are visible.

## Verification

- `biome check apps/web/src/shared-edits/`: PASS (0 issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/shared-edits/` + `src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`src/shared-edits/shared-edits.browser.test.ts`): PASS
- `vite build apps/web`: PASS
