# 2026-12-10 — Physical Artifacts Web Hardening: Shared `/w/` Permalinks, Safe Origins, OPFS Cap, Vacuum Silence, Clean View & Action/Render-Bridge Guards

**Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-artifacts-web-hardening`
**Scope:** Strictly `apps/web/src/artifacts/{permalink.ts,store.ts,render-bridge.ts,boot.ts,store.test.ts,boot.test.ts}` + this log. Zero edits to `packages/core`, `packages/sim/`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **Shared `/w/` permalinks, strict `http(s)` origins, prototype-safe chime labels & bounded query parsing (`apps/web/src/artifacts/permalink.ts`)**
   - Added optional `shared?: boolean` to `BuildArtifactPermalinkOptions` and forwarded it to `formatAddress` so shared-world artifacts preserve canonical `/w/<ring>/...` URLs.
   - Added `parseSafeHttpOrigin` validating `opts.origin` strictly to `http:` / `https:` URLs (falling back cleanly to the canonical relative path on `'javascript:...'`, `'file://...'`, `'ftp://...'`, `'null'`, or malformed strings).
   - Guarded `formatChimeLabel` with `Object.hasOwn` against prototype keys (`'toString'`/`'constructor'`).
   - Exported `MAX_ARTIFACT_SEARCH_LENGTH = 4_096` guarding `parseArtifactPermalinkParam` against non-strings and oversized search strings.

2. **OPFS size cap, IDB own-property unwrap & input guards (`apps/web/src/artifacts/store.ts`)**
   - Exported `MAX_ARTIFACT_SNAPSHOT_BYTES = 512 * 1024` rejecting oversized OPFS text payloads cleanly (`reason: 'parse-error'`) before `JSON.parse`.
   - Replaced `'snapshot' in raw` with `!Array.isArray(raw) && Object.hasOwn(raw, 'snapshot')` during IndexedDB reads.
   - Guarded `load()` against non-string `ringKey` and `save()` against nullish/non-object snapshots.

3. **Clean View `body.aw-clean` hotkey parity, vacuum chime silence, `/w/` copy-permalink & own-property guards (`apps/web/src/artifacts/boot.ts`, `render-bridge.ts`)**
   - Added `(doc as Document | undefined)?.body?.classList?.contains?.('aw-clean')` to `shouldIgnoreArtifactHotkey`.
   - Silenced audible wind chimes and soundscape caption cues on airless/vacuum rings (`atmosphere.density <= 0.005`) in `publish()`.
   - Forwarded `overrides: app.address?.overrides` and `shared: app.address?.shared` into `buildArtifactPermalink` during `copy-permalink`.
   - Hardened `onAction` (`PHYSICAL_ARTIFACTS_ACTION_EVENT`) against arrays and prototype-inherited properties (`Object.hasOwn`), requiring non-empty string `id` before `remove`/`track-waypoint`/`copy-permalink`.
   - Hardened `isFiniteRingPos` and `sanitizeArtifactRenderItems` (`render-bridge.ts`) with `Object.hasOwn` across every field and capped `id` at 64 chars.

4. **Unit Verification (`store.test.ts`, `boot.test.ts`)**
   - Added tests covering OPFS size cap, `/w/` shared permalinks + `overrides` passthrough, unsafe origin rejection (`javascript:`, `file:`, `ftp:`, `null`), prototype-key safety in `formatChimeLabel`, `onAction`, and `sanitizeArtifactRenderItems`, `body.aw-clean` hotkey blocking, and airless vacuum chime silence.

## Verification

- `biome check apps/web/src/artifacts/`: **7 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/artifacts/ src/skeleton/bundle-diet.test.ts`): **3/3 files, 13/13 PASS (`1.30 s`)**
- `vite build` (`apps/web`): **PASS (`2,168` modules, `1.18 s`)**
