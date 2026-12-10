# 2026-12-10 — Harden `tools/logs`, `tools/trace` & `tools/new-package` (#124)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-tools-logs-trace-new-package-hardening`

## Summary

Hardened `tools/{logs,trace,new-package}/src/**` (100% file-disjoint from `tools/models/src/**`):

1. **`tools/logs/src/{remote,args}.ts`:**
   - `remote.ts`: added `16 MiB` `MAX_REMOTE_RESPONSE_BYTES` streaming response cap (`readRemoteBodyBounded`) with `Content-Length` pre-check and stream cancellation on overflow/error; cancelled response body streams before throwing on `3xx`/`401`/`403` Access rejections; used `Object.hasOwn` on `safeEnv`, `body.error`, and `body.budget`.
   - `args.ts`: guarded non-string `text`, non-finite `now`, and `Object.hasOwn(UNITS, ...)` in `parseSince`; used `Object.hasOwn` for `ARCWARD_ADMIN_URL` and `ARCWARD_LOGS_DB`; guarded `Array.isArray(argv)` before `argv.includes('--db')`.
2. **`tools/trace/src/{args,record}.ts`:**
   - `args.ts`: enforced `Object.hasOwn` on `safeEnv` (`ARCWARD_BASE`, `ARCWARD_CHROMIUM`, `INIT_CWD`) and rejected empty/whitespace `--scene`/`--out`/`--chrome`/`--categories` values.
   - `record.ts`: unlinked partial trace files on `pipeline(...)` write failures (when `err.code !== 'EEXIST'`), guarded nullish/array `hooks`, validated `args.preset` via `isPreset`, clamped `navTimeoutMs` to `(0, 2_147_483_647]`, and guarded `Array.isArray(args.chromeArgs)` in `launchOptions`.
3. **`tools/new-package/src/new-package.ts`:**
   - Guarded non-array `argv` in `parseNewPackageArgs`; validated `o`, `o.root`, and `o.name`; switched sibling manifest scan to `readdirSync(..., { withFileTypes: true })` with `Object.hasOwn` & non-null object check; stripped all ASCII control chars (`\x00-\x1f`, `\x7f`) from `purpose`.

## Verification

- `./node_modules/.bin/biome check` (`8` touched files): **0 issues**
- `./node_modules/.bin/tsc --noEmit` (`tools/new-package`, `tools/trace`, `tools/logs`): **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tools/new-package`: **1/1 file, 2/2 PASS (`125 ms`)**
- `tools/logs`: **9/9 files, 77/77 PASS (`280 ms`)**
- `tools/trace`: **4/4 files, 28/28 PASS (`6.46 s`, including real Chromium CDP trace E2E!)**
