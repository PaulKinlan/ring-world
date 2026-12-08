# 2026-12-08 — Fix #680 (`apps/collector` sourcemap & admin security/edge-case guards)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #680 (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-680-collector-sourcemaps-admin-guards`

## What I did

Audited `apps/collector/src/{sourcemaps/**,routes/**,headers.ts,worker.ts,lib/access.ts}` and fixed six concrete security and edge-case bugs:

1. **`apps/collector/src/sourcemaps/store.ts` (`isBlockedSourceMapPath`)**:
   - Previously performed a single `decodeURIComponent` and prefix/suffix check without normalizing path segments, allowing bypasses via `//__sourcemaps__/...`, `/./__sourcemaps__/...`, `/assets/../__sourcemaps__/...`, `/assets/main.js.map/.`, backslashes, double-encoded `%255f%255fsourcemaps%255f%255f` / `%252emap`, or malformed `%` in an earlier segment.
   - Added bounded multi-pass decoding (`MAX_DECODE_PASSES = 3`, with per-segment fallback on malformed `%` sequences), backslash normalization, and segment resolution (`.`, `..`, empty segments) blocking any raw or resolved `__sourcemaps__` segment or resolved `.map` target (including trailing NUL bytes).
2. **`apps/collector/src/sourcemaps/store.ts` (`createAssetsMapStore`)**:
   - Guarded `opts.maxEntries` and `opts.maxMapBytes` with `Number.isFinite(...)` so `NaN`/`Infinity` cannot disable LRU eviction or streaming byte limits.
   - Cancelled `res.body` on `!res.ok` asset fetches to prevent leaked streams on Cloudflare Workers.
3. **`apps/collector/src/sourcemaps/frames.ts` (`parseStackFrame`)**:
   - Replaced quadratic backtracking `V8_FRAME` and `SM_FRAME` regexes with a bounded-length (`MAX_FRAME_LINE_LENGTH = 4096`) `O(n)` right-anchored parser preserving V8/SpiderMonkey/JSC stack-frame semantics and enforcing `Number.isSafeInteger` line/column numbers.
4. **`apps/collector/src/routes/admin-api.ts` (`parseTime`, `parseCursor`, `parseQuery`)**:
   - Validated finite / safe-integer bounds in `parseTime` and `offset` so overflowing durations (`999...s`), huge epoch numbers, and `offset=1e30` fail cleanly with `400 BadRequest` instead of `±Infinity` or unsafe integers.
   - Rejected empty cursor keys (`before=1700000000000,`) with `400 BadRequest`.
5. **`apps/collector/src/routes/dev-recent.ts` (`cell` / `formatUtc`)**:
   - Guarded `new Date(ms)` against non-finite or out-of-range numeric timestamps so corrupt D1 rows render their raw value instead of crashing `/_/dev/recent` with `RangeError: Invalid time value` (HTTP 500).
6. **`apps/collector/src/lib/access.ts` & `apps/collector/src/routes/admin-page.ts`**:
   - Cancelled `!res.ok` response bodies in `defaultFetchKeys` before throwing `AccessDenied`.
   - Parsed `/admin` inline `api()` responses via `res.text()` + guarded `JSON.parse()` so non-JSON gateway/Access HTML responses report a clean HTTP status error instead of throwing `SyntaxError`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/collector run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/collector run lint`: PASS (`biome check .`, 43 files, 0 issues)
- `pnpm --filter @arcward/collector test`: PASS (**10/10** files, **105/105** tests in `2.62 s`, including Miniflare worker suites and new #680 regression tests)
