# 2026-12-10 — PR #148: Core `@arcward/web` Shared World, Shared Directory & Shared Edits Hardening

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-web-shared-world-directory-edits-hardening`
- **Owned Scope:**
  - `apps/web/src/shared-world/{types,boot,client,store-bridge,shared-world.test}.ts`
  - `apps/web/src/shared-directory/{model,boot,shared-directory.test}.ts`
  - `apps/web/src/shared-edits/{types,client,boot,shared-edits.test}.ts`

## Summary of Fixes & Hardening

1. **`apps/web/src/shared-world/{types,boot,client,store-bridge}.ts`**:
   - Exported overflow-safe `wrapSharedWorldAbsS(pos, circumferenceM)` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`) and guarded array `spec`/`pos` across habitat & region helpers.
   - Enforced `http:`/`https:` origin validation in `normalizeOrigin`, `!Array.isArray(opts)` in `boot.ts` & `client.ts`, `!Array.isArray` + `Object.hasOwn` on `enqueueOp` and JSON ack/error/page responses, safe optional chaining `res.headers?.get?.('retry-after')` on 429 retries, and bounded FIFO `#seenSeqs` / `#seenClientOpIds` sets (`MAX_SEEN_IDS = 10_000`).
   - Hardened `store-bridge.ts` with `Object.hasOwn` across remote op payloads and sparse `Vec3` arrays, `try/catch`-isolated `store.save(...)`, and isolated `stop()` unsubscribes.
2. **`apps/web/src/shared-directory/{model,boot}.ts`**:
   - Hardened `parseDirectoryResponse` and `inferHabitatAndGenerator` with `!Array.isArray` + `Object.hasOwn` and capped parsed entries at `MAX_DIRECTORY_LIMIT * 4`; expanded `isSafeRelativeUrl` to reject all C0/DEL/C1 control chars.
   - Fixed `fetchSharedDirectory` `NaN` limit bug (`?limit=NaN` -> `DEFAULT_DIRECTORY_LIMIT`), validated endpoint protocol/relative URL, cancelled unconsumed error response bodies (`res.body?.cancel?.()`), and fixed `formatRelativeActivity` returning `"NaNd ago"` on non-finite `nowMs`.
   - Added `safeOpts` guard (zero raw `opts.` leaks), 5-selector Clean View parity + `100dvw` clamps in CSS, validated `setFilter`, isolated `dispatchStatus`/DOM/`app.onRingChange` hooks, and nulled all DOM element refs in `stop()`.
3. **`apps/web/src/shared-edits/{types,client,boot}.ts`**:
   - Exported overflow-safe `wrapSharedEditAbsS` and hardened `chunkAndRegionForPos`, `filterSharedEditEntries`, `buildSharedEditsSummaryText`, and `isSharedEditsCleanViewActive`.
   - Added `safeOpts` guards (zero raw `opts.` leaks), `http:`/`https:` `normalizeOrigin`, `MAX_POLL_MS = 3_600_000` 32-bit `setInterval` cap, `Object.hasOwn` across JSON responses, bounded `#seenSeqs` (`MAX_SEEN_SEQS = 10_000`), and non-string `authorId` guard in `rollbackAuthorEdits`.
   - Completed 5-selector Clean View parity + `box-sizing: border-box` + `100dvw`/`100dvh` clamps in `SHARED_EDITS_HUD_CSS` and isolated all `win`/`doc`/`app` hook registrations in `boot.ts`.

## Verification

- `./node_modules/.bin/biome check` on all 12 touched files: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/shared-world/`, `src/shared-directory/`, `src/shared-edits/`, `src/skeleton/bundle-diet.test.ts`): **5/5 files, 39/39 PASS (`1.03 s`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules)**
