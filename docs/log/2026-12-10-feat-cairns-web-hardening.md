# 2026-12-10 — Signal Cairns Web Hardening: Shared `/w/` Permalinks, Safe Origins, OPFS Cap, Clean View & Action Guards

**Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-cairns-web-hardening`
**Scope:** Strictly `apps/web/src/cairns/{permalink.ts,store.ts,render-bridge.ts,boot.ts,store.test.ts,boot.test.ts,render-bridge.test.ts}` + this log. Zero edits to `packages/core`, `packages/sim/`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **Shared `/w/` permalinks, safe `http(s)` origins & bounded query parsing (`apps/web/src/cairns/permalink.ts`)**
   - Added optional `shared?: boolean` to `BuildCairnPermalinkOptions` and forwarded it to `formatAddress` so shared-world cairns preserve canonical `/w/<ring>/...` URLs instead of silently downgrading to `/r/`.
   - Added `parseSafeHttpOrigin` validating `opts.origin` strictly to `http:` / `https:` URLs (falling back cleanly to the canonical relative path on `'javascript:...'`, `'null'`, `'data:...'`, or malformed strings instead of raw concatenation).
   - Exported `MAX_CAIRN_SEARCH_LENGTH = 4_096` and guarded `parseCairnPermalinkParam` against non-strings and oversized search strings.

2. **OPFS payload cap, IDB own-property unwrap & input guards (`apps/web/src/cairns/store.ts`)**
   - Exported `MAX_CAIRN_SNAPSHOT_BYTES = 512 * 1024` and rejected oversized OPFS text payloads cleanly (`reason: 'parse-error'`) before `JSON.parse`.
   - Replaced `'snapshot' in raw` with `!Array.isArray(raw) && Object.hasOwn(raw, 'snapshot')` during IndexedDB reads.
   - Guarded `load()` against non-string `ringKey` or non-finite/non-positive `circumferenceM`, and `save()` against nullish/non-object snapshots.

3. **Clean View `body.aw-clean` hotkey parity, own-property event/action validation & `/w/` passthrough (`apps/web/src/cairns/boot.ts`, `render-bridge.ts`)**
   - Added `doc?.body?.classList?.contains?.('aw-clean')` to `shouldIgnoreCairnHotkey` so `KeyB` never opens the cairn composer while Clean View is active on `<body>`.
   - Passed `shared: app.address?.shared` (with optional chaining on `app.address`) into `buildCairnPermalink`.
   - Hardened `onAction` (`SIGNAL_CAIRNS_ACTION_EVENT`) and `onA11ySettings` (`A11Y_SETTINGS_EVENT`) with `Object.hasOwn` checks across every field, strict `isFinitePos` + own-property validation before forwarding `setWaypoint` on `'track'` actions, string validation on `'remove'`, and trimmed bounded waypoint labels.
   - Hardened `sanitizeSignalCairnItem` (`render-bridge.ts`) to require own finite numeric `ts0`/`s`/`u`/`h` properties on `pos`.

4. **Unit Verification (`store.test.ts`, `boot.test.ts`, `render-bridge.test.ts`)**
   - Added tests covering `/w/` shared permalinks, unsafe origin rejection (`javascript:`, `null`, `data:`, malformed), oversized `?cairn=` search cap, `MAX_CAIRN_SNAPSHOT_BYTES` OPFS cap, `body.aw-clean` hotkey block, prototype-spoofed & non-finite `track` / `a11y-settings` / `render-bridge` payloads.

## Verification

- `biome check apps/web/src/cairns/`: **7 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/cairns/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 21/21 PASS (`1.78 s`)**
- `vite build` (`apps/web`): **PASS (`2,167` modules, `1.12 s`)**
