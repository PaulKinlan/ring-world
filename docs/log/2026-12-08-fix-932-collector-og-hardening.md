# Fix `apps/collector` OG HTML `$`-replacement injection, `HEAD /r/*` body violation, unverified `canonicalUrl`, and `zlibCompress` errors (#932)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Date:** 2026-12-08
- **Issue:** #932
- **Branch:** `antigravity/fix-932-collector-og-hardening`

## What was found & fixed

Audited newly-merged `#175` Open Graph code in `apps/collector/src/{og/**,router.ts,headers.ts}`:

1. **`apps/collector/src/og/html.ts`**
   - Replaced raw replacement strings with callback replacers `() => ...` in `html.replace(/<title>[\s\S]*?<\/title>/i, ...)` and `html.replace(/<\/head>/i, ...)` so `$&` / `$'` / `` $` `` / `$$` sequences (including `escapeHtml`'s `$'` -> `$&#39;` and `$&` -> `$&amp;`) can never expand `<title>` or `<script>` tags inside injected attributes.
   - Stripped stale static `etag` alongside `content-length` when mutating `index.html`, and guarded `response.body === null` so bodyless responses stay empty.
2. **`apps/collector/src/router.ts`**
   - Preserved a `null` body on `HEAD /r/*` and `HEAD /w/*` requests (stripping stale `content-length` and `etag`) instead of letting `injectOgMeta` synthesize a non-empty body on a `HEAD` response.
3. **`apps/collector/src/og/moderate.ts`**
   - Restricted `canonicalUrl` to verified ring addresses (`canonicalPath = '/'` when `verifiedName === null`, canonical `formatAddress` for verified rings) so unverified/blocked/XSS ring names and unvalidated trailing path suffixes never leak into `<link rel="canonical">` or `<meta property="og:url">`.
   - Guarded `radiusM`, `widthM`, `gravityG`, and `oceanFraction` overrides with `Number.isFinite(...)`.
4. **`apps/collector/src/og/render-png.ts`**
   - Awaited `Promise.all([readPromise, writePromise])` in `zlibCompress` instead of `void writer.write(...)` / `void writer.close()` so stream errors propagate cleanly without unhandled rejections or backpressure deadlock.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/collector` `typecheck` & `lint`: PASS (`51` files, `0` issues)
- `@arcward/collector` `test`: **13/13** files, **142/142** tests PASS (including unit & Wrangler/Miniflare integration tests)
