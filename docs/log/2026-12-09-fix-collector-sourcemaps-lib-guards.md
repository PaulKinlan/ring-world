# 2026-12-09 — Harden `apps/collector` sourcemaps & lib guards

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Scope:** `apps/collector/src/{sourcemaps/{vlq,map,frames,resolve,store,sourcemaps.test},lib/{body,fingerprint,privacy,rate-limit,lib.test}}.ts` (100% disjoint from all open PRs/claims).

## What changed

1. **`apps/collector/src/sourcemaps/{vlq,map,frames,resolve,store}.ts`**:
   - Guard non-string `input`/`mappings`/`raw`/`sourceRoot`/`json`/`file`/`rawLine`/`source`/`stack`/`pathname`/`scriptPathname`, invalid `index`, and nullish `map`/`opts`/`assets`.
   - Fix `resolveStack()` `opts.maxFrames = NaN` bypassing the frame cap (`seenFrames >= NaN` is always `false`), and isolate throwing `store.get()` calls per frame.
   - Fail closed (`true`) on non-string `isBlockedSourceMapPath()`.
2. **`apps/collector/src/lib/{body,fingerprint,privacy,rate-limit}.ts`**:
   - Clamp non-finite/negative `limit`, cancel oversized `Content-Length` bodies, skip null chunks, and always release `reader.releaseLock()` in `finally` in `readLimited()`.
   - Sanitize non-finite/negative `capacity`, `refillPerSecond`, and `maxKeys` in `RateLimiter` (closing `NaN` token bypass where `NaN < 1` is `false` and `capacity / 0` eviction division).
   - Guard non-string `message`/`stack`, `n <= 0` / `NaN` in `topFrames()`, and long lines (`> 4096`) in `fingerprint.ts`.
   - Guard non-string `text`/`address`/`key` and non-finite/negative `max`/`hexChars`/`depth` in `privacy.ts`.

## Checks run

- `node tools/check/src/cli.ts`: PASS.
- `tsc -p apps/collector/tsconfig.json --noEmit`: PASS.
- `biome check apps/collector/src/sourcemaps apps/collector/src/lib`: PASS (0 errors).
- Vitest `@arcward/collector` full suite: PASS.
