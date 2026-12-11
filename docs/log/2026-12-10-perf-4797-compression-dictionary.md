# 2026-12-10 — RFC 9842 Compression Dictionary Transport (`Use-As-Dictionary`) (`Refs #4797` Slice 3)

- **Tool / Agent:** Antigravity (`render-taa`)
- **Branch:** `antigravity/perf-4797-compression-dictionary` (base: `origin/main` `e4c4b292c`)
- **Design reference:** `docs/design/38-chrome-capabilities.md` §2 (Scheduling, Hardware Tier, Network & Storage — Compression Dictionary Transport)

## What was built

Added RFC 9842 / Chrome 130+ `Use-As-Dictionary` headers for immutable hashed `/assets/<prefix>-<hash>.(js|wasm)` chunks inside `apps/collector/src/headers.ts`:

1. **`compressionDictionaryHeader(pathname)` (`apps/collector/src/headers.ts`)**:
   - Strictly parses top-level immutable hashed `/assets/<prefix>-<hash>.(js|wasm)` paths — supporting both Vite/Rolldown's 8-character base64url hashes (including embedded `-` and `_`, verified `618/618` across `apps/web/dist/assets/*.js`) and longer lowercase hex hashes (`9..64` chars), while rejecting nested subpaths, unhashed files, source maps (`.map`), `..` traversal, overlong prefixes (`> 128` chars), trailing punctuation, and non-alphanumeric fake hashes.
   - Emits `match="/assets/<prefix>-*.js", match-dest=("script" "worker")` for JS bundles (adding `"audioworklet"` for AudioWorklet chunks) and `match="/assets/<prefix>-*.wasm"` for WASM bundles (omitting `match-dest` per RFC 9842 §2.1.2 because `fetch()` / `WebAssembly.instantiateStreaming()` uses Fetch destination `""`).
2. **`withHeaders()` integration (`apps/collector/src/headers.ts`)**:
   - Attaches `Use-As-Dictionary` only on `200` / `304` static subresource responses matching JS/WASM MIME types (allowing omitted `Content-Type` on `304`), skipping `no-store` / `private` `Cache-Control`, skipping `206`/error/HTML responses, and preserving explicit upstream `Use-As-Dictionary` values.
   - Strictly preserves `COEP: require-corp` (or `-Report-Only`), `CORP: same-origin`, `X-Content-Type-Options: nosniff`, and omits `Vary` so Cloudflare CDN and browser caches never fragment.
3. **Unit tests (`apps/collector/src/headers.test.ts`)**:
   - Added 5 test cases covering Vite base64url hashes with `-`/`_`, worklet destinations, WASM omitted `match-dest`, rejected/malformed/traversal inputs, `URLPattern` matching, `withHeaders` `200`/`304`/report-only/zero-`Vary`, and suppression on errors/`206`/wrong MIME/`no-store`/`private`/explicit header preservation.

## Verification

- `pnpm --filter @arcward/collector exec vitest run --repeats 10 src/headers.test.ts`: **`14/14` × 10 PASS (`55 ms`)**.
- Real Vite dist validation: **`618/618` (`100%`)** of `apps/web/dist/assets/*.js` matched cleanly with zero rejections.
- **Full `pnpm check` (zero Chromium/GPU required):** **`pnpm check passed on d8c8ccad2 in 19 s`** (`19/19` repo checks PASS in `7.1 s`; `@arcward/collector` `lint` `107` files, `typecheck`, `test:node` **`37/37` files / `296/296` tests** incl. live `workerd` + D1 E2E `worker.test.ts` `29/29`, `build` dry-run passed in `2.2 s`).
