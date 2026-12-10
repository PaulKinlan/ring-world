# 2026-12-10 — Harden `tools/surfaces` Bounded Downloads, Unreadable-File Verification & CLI Parsing (#126)

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`, Arcward overnight swarm)
**Branch:** `antigravity/feat-tools-surfaces-hardening`
**Scope:** Strictly `tools/surfaces/{pack,pack.test}.ts` + this log file (completing 100% of disjoint `tools/**` outside `tools/models/**`; zero edits to `assets/`, `packages/core`, `tools/models/**`, `pnpm-lock.yaml`, or prior logs).

## Summary of Changes

1. **Bounded, timeout-guarded source downloads (`tools/surfaces/pack.ts`):**
   - Exported `MAX_SURFACE_DOWNLOAD_BYTES` (`256 MiB`), `SURFACE_DOWNLOAD_TIMEOUT_MS` (`60_000` ms), and `downloadBoundedBytes(url, fetchFn, maxBytes, timeoutMs)` wired into `ensureSourceDownloaded`.
   - Validates `http:`/`https:` scheme and rejects ASCII control characters; enforces an `AbortController` timeout (`try/finally clearTimeout`), cancels `res.body` before throwing on non-OK HTTP responses, and enforces both `Content-Length` pre-check and streaming `res.body.getReader()` byte capping with immediate `reader.cancel()` on overflow and `finally` cleanup.
2. **Prototype-safe & crash-safe manifest verification (`verifyPackedLibrary`):**
   - Rejected array manifests and replaced raw property access with `isPlainRecord` + `Object.hasOwn` (`ownProp`) across `manifest`, `surfaces`, `tiers`, `bc`/`fallback` refs, and `totals`.
   - Wrapped `readFileSync(full)` in `try/catch` so directory targets (`EISDIR`) or unreadable entries report structured error strings instead of crashing `verifyPackedLibrary`.
3. **Path containment, option validation, `-0` normalization & CLI parser (`pack.ts`):**
   - Contained `resolveCachedSourcePaths` and `writeAndRef` via `resolveContainedPath`, guarded `packLibrary` against nullish/array options or blank `cacheDir`/`outDir`, normalized `-0 -> 0` in `round2`/`round4`, and exported `parsePackCliArgs` rejecting missing/flag values on `--cache`/`--out` and unknown flags.
4. **Regression tests (`tools/surfaces/pack.test.ts`):**
   - Verified directory-as-file `EISDIR` non-crash reporting, array manifest rejection, `downloadBoundedBytes` protocol/control-char/HTTP-error/Content-Length/streaming-overflow stream cancellation, `packLibrary` input validation, and `parsePackCliArgs`.

## Verification

- `./node_modules/.bin/biome check tools/surfaces/`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p tools/surfaces/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS**
- `node --test tools/surfaces/pack.test.ts`: **14/14 PASS (4 suites, 0 failed)**
