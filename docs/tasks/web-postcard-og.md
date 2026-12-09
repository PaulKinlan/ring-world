---
id: web-postcard-og
title: "Rich Open Graph postcard link previews and Photo Mode PNG world-link metadata (#175)"
milestone: M2
wave: 13
package: apps/collector
owns:
  - apps/collector/src/og/**
  - apps/collector/src/router.ts          # /_/og/* preview route + HTML OG meta injection on /r/* and /w/*
  - apps/collector/src/headers.ts         # Cross-Origin-Resource-Policy: cross-origin & cache-friendly headers strictly on public /_/og/*
  - apps/collector/src/headers.test.ts
  - apps/collector/src/worker.test.ts
  - apps/web/src/postcard/png-meta.ts     # pure PNG tEXt chunk writer/reader (Arcward-URL, Source, Description)
  - apps/web/src/postcard/png-meta.test.ts
  - apps/web/src/postcard/compose.ts      # embed canonical world-link PNG tEXt chunks in composePostcardBlob
  - apps/web/src/postcard/compose.test.ts
  - apps/web/src/postcard/overlay.ts      # ignore KeyP when modal dialog[open] is active
  - apps/web/src/postcard/postcard.browser.test.ts
depends_on: [address, ringspec, collector, app-shell, app-sector-link-landing]
critical_path: false
size: M
design:
  - 00-vision.md
  - 07-world-addresses.md
  - 20-core-loop.md
  - 22-multiplayer.md
  - 32-telemetry-privacy.md
---

## Goal

Make every shared Arcward world link (`/r/<ring>/...` and `/w/<ring>/...`) unfurl as a
rich visual postcard in chat apps and social feeds, and embed canonical world-link metadata
directly inside every Photo Mode PNG export (`#175`, `docs/design/07-world-addresses.md`,
`docs/design/20-core-loop.md` CL3).

This task requires **zero** Cloudflare API tokens, **zero** `wrangler secret put` steps,
**zero** manual R2 bucket provisioning, and **zero** new third-party npm dependencies:
`apps/collector` renders deterministic `1200×630` Open Graph preview PNGs directly in the
Cloudflare Worker using Web Standards `CompressionStream('deflate')` (cached at the edge
with immutable `Cache-Control` headers) and injects HTML `<meta property="og:*">` /
`<meta name="twitter:*">` tags into `/r/*` and `/w/*` responses via `HTMLRewriter` (or
safe `<head>` injection), while `apps/web/src/postcard/` embeds standard PNG `tEXt` chunks
(`Arcward-URL`, `Source`, `Software`, `Description`) into every downloaded postcard PNG.

All public preview titles and cards strictly enforce the moderation rule in
`docs/design/22-multiplayer.md`: unverified typed ring names **never** appear in `og:title`,
`og:description`, or on the rendered preview card.

## Consumes

- From `@arcward/core` (`packages/core/src/`): `RingClass`, `RingSpec`, `WorldAddress`.
- From `@arcward/address` (`packages/address/src/`): `parseAddress`, `formatAddress`,
  `normaliseRingName`, `decodeSector` (note: adding existing workspace package
  `@arcward/address` to `apps/collector/package.json` — valid downward `Layer 7 -> Layer 2` —
  touches `pnpm-lock.yaml` and lands in its own small `dependencies` PR first per `AGENTS.md`
  Rule 5; `@arcward/ringspec` cannot run directly inside `wrangler`/`workerd` due to
  Vite-only `import.meta.glob` in `@arcward/content` and `WebAssembly.Module` in
  `@arcward/detmath`, filed in `#878`, so `apps/collector/src/og/` resolves preview geometry
  and star/atmosphere baselines directly from `docs/design/01-physics-and-scale.md` and
  `@arcward/core`).
- From `apps/collector/src/`: `route` (`router.ts`), `withHeaders` / `securityHeaders`
  (`headers.ts`), `Env` (`env.ts` — existing `ASSETS` binding only; no new secrets or
  buckets required).
- From `apps/web/src/postcard/`: `composePostcardBlob`, `formatPostcardCaption`,
  `formatPostcardUrl`, `formatRingClassLabel`, `formatPostcardClock` (`compose.ts`), and
  `mountPostcardOverlay` (`overlay.ts`, `#251`).

## Produces

### 1. Deterministic Open Graph metadata & moderation filter (`apps/collector/src/og/`)

- `apps/collector/src/og/moderate.ts` (+ `moderate.test.ts`):
  - `isVerifiedPreviewRingName(normalisedRing: string): boolean`: returns `true` **only**
    for curated preset / reference ring names or deterministic syllable-grammar generated
    names (`@arcward/address`) that pass a compact deterministic blocklist (matching
    `docs/design/22-multiplayer.md` "Names in links"). Returns `false` for arbitrary
    user-typed ring names, empty strings, or blocklisted tokens.
  - `buildOgMeta(url: URL): OgCardMeta`: parses `/r/*` and `/w/*` via `parseAddress`,
    resolves `RingSpec` via `ringSpecFromName`, and produces HTML-escaped, bounded
    metadata:
    - `title`: `"<Verified Name> — <Ring Class> · Arcward"` when `isVerifiedPreviewRingName`
      is `true`; otherwise a clean neutral title `"<Ring Class> · Arcward"` (never reflecting
      unverified typed ring names).
    - `description`: ring class, circumference/scale summary (derived from `RingSpec`, no
      hardcoded class switch), sector name (if present), world mode (`Untouched ring` for
      `/r/` vs `Shared world` for `/w/`), and local ring clock `HH:MM` (from `?t=`).
    - `canonicalUrl`: normalised `https://<origin><formatAddress(addr)>` (stripping
      ephemeral `?flags=` query parameters).
    - `imageUrl`: `<origin>/_/og/card.png?<canonical quantized params>` (bounded query length,
      strictly validated inputs).
    - `imageAlt`: accessible non-empty alt text describing the ring arch, star tint, and
      time-of-day sky phase (never echoing unverified typed names).
- `apps/collector/src/og/render-png.ts` (+ `render-png.test.ts`):
  - Pure, zero-dependency TypeScript software renderer + PNG encoder using Web Standards
    `CompressionStream('deflate')` + IEEE CRC-32 (`1200×630` RGBA/RGB PNG, `< 40 KiB`,
    `< 15 ms` Worker CPU):
    - Deterministically renders a recognizable Arcward vista derived purely from `RingSpec`
      + `sector` + `t`: day/dusk/night sky gradient tinted by `spec.star.colorRGB` and
      `spec.atmosphere.density`, rising overhead ring arch arc with curvature proportional to
      `spec.radiusM` / `spec.widthM`, rim-wall silhouette, starfield at night/vacuum, and a
      subtle dark bottom accent bar (no external fonts required — crisp geometric/bitmap
      typography or clean minimal visual card).
    - Strict input bounds: rejects/sanitizes malformed query parameters without throwing,
      and caps output dimensions strictly to `1200×630`.
- `apps/collector/src/og/html.ts`:
  - `injectOgMeta(response: Response, meta: OgCardMeta): Response`: injects `<title>`,
    `<link rel="canonical">`, `og:type`, `og:site_name`, `og:title`, `og:description`,
    `og:url`, `og:image`, `og:image:width` (`1200`), `og:image:height` (`630`),
    `og:image:alt`, `twitter:card` (`summary_large_image`), `twitter:title`,
    `twitter:description`, and `twitter:image` into the `/r/*` and `/w/*` HTML shell
    (escaping all attribute values strictly against XSS/attribute breakout and replacing any
    generic fallback title cleanly).
- `apps/collector/src/router.ts` & `apps/collector/src/headers.ts`:
  - Adds `GET` / `HEAD` route `/_/og/card.png` returning `Content-Type: image/png` and
    `Cache-Control: public, max-age=86400, immutable` (plus Worker Cache API lookup where
    available; `405` on non-GET/HEAD).
  - Overrides `Cross-Origin-Resource-Policy: cross-origin` and omits `Vary: Cookie, Sec-GPC`
    (since the card is public, deterministic, and independent of opt-out cookies, keeping
    shared edge caching effective) **strictly** on `/_/og/card.png` so external link unfurlers
    (Discord, Slack, Bluesky, X, iMessage, WhatsApp) and embedded preview cards can fetch
    `og:image`, while preserving `Cross-Origin-Resource-Policy: same-origin`, `Vary: Cookie,
    Sec-GPC`, `COOP`, and `COEP` on every other route (`/`, `/r/*`, `/w/*`, `/admin`, `/_/obs`,
    static assets).
  - Applies `injectOgMeta(...)` to `/r/*` and `/w/*` HTML responses (only when `Content-Type`
    is `text/html` and status is `200`). Zero telemetry/PII logged for crawler hits.

### 2. Photo Mode embedded PNG world-link metadata (`apps/web/src/postcard/`)

- `apps/web/src/postcard/png-meta.ts` (+ `png-meta.test.ts`):
  - Pure, zero-dependency PNG chunk codec (`Uint8Array` + IEEE CRC-32):
    - `embedPostcardPngMetadata(pngBytes: Uint8Array, meta: PostcardPngMetadata): Uint8Array`:
      validates the 8-byte PNG signature and `IEND` trailer, strips any duplicate prior
      Arcward `tEXt` keys, and inserts Latin-1 sanitized `tEXt` chunks (`Arcward-URL`,
      `Source`, `Software: Arcward`, `Title` when verified/safe, `Description`) immediately
      before `IEND` with exact CRC-32 checksums.
    - `readPostcardPngMetadata(pngBytes: Uint8Array): PostcardPngMetadata | null`: parses
      standard PNG chunks and returns the embedded URL and fields (or `null` on invalid/non-PNG
      bytes, never throwing on untrusted input).
- `apps/web/src/postcard/compose.ts`:
  - Adds optional `readonly embedUrl?: string` (or reads `options.metadata` / `options.caption.fullUrl`)
    to `ComposePostcardOptions` so `composePostcardBlob(...)` **always** embeds `Arcward-URL`
    and `Source` `tEXt` chunks into the returned PNG `Blob` — including clean uncaptioned
    exports (`caption: null`) when a canonical URL is supplied!
- `apps/web/src/postcard/overlay.ts`:
  - Passes the canonical share URL into `composePostcardBlob(...)` regardless of whether the
    visual bottom caption checkbox is checked.
  - Guards the `KeyP` shortcut against open modal `<dialog open>` elements (matching
    `packages/ui/src/mount.ts`), preventing accidental captures while a modal dialog is open.

## Steps

1. **Prerequisite tiny `dependencies` PR (`AGENTS.md` Rule 5):**
   - Add `"@arcward/address": "workspace:*"` to `apps/collector/package.json`, update
     `pnpm-lock.yaml`, verify `node tools/check/src/cli.ts` (layer check `Layer 7 -> Layer 2`
     PASS) and `pnpm --filter @arcward/collector test`.
2. **PR 1/2 — Photo Mode PNG `tEXt` metadata (`apps/web/src/postcard/`):**
   - Write unit tests first in `apps/web/src/postcard/png-meta.test.ts` (round-trip
     `embedPostcardPngMetadata` -> `readPostcardPngMetadata`, CRC-32 verification, valid
     `IEND` placement, non-ASCII sanitization, truncated/corrupt input returning `null`,
     and clean uncaptioned PNG embedding in `compose.test.ts`), plus `dialog[open]` `KeyP`
     guard test in `postcard.browser.test.ts`.
   - Implement `png-meta.ts` and wire into `compose.ts` and `overlay.ts`.
   - Run `pnpm --filter @arcward/web test`, `typecheck`, `lint`, and verify on Cloudflare
     Preview (`?flags=postcard` — download a PNG and inspect embedded `Arcward-URL` chunk).
3. **PR 2/2 — Worker OG metadata & deterministic `1200×630` PNG card (`apps/collector/`):**
   - Write unit & Worker tests first in `apps/collector/src/og/moderate.test.ts`,
     `render-png.test.ts`, and `apps/collector/src/worker.test.ts` / `headers.test.ts`:
     - Verified preset & generated names appear in `og:title`; unverified typed names and
       XSS payloads (`"'><script>`) are never reflected in `og:title`, `og:description`, or
       PNG bytes.
     - `/_/og/card.png` returns `200`, `Content-Type: image/png`, valid PNG header + IHDR
       (`1200×630`) + IEND, `Cross-Origin-Resource-Policy: cross-origin`, immutable
       `Cache-Control`, and distinct deterministic visuals for day vs night and `great` vs
       `bishop` rings.
     - `/r/amber-hollow?t=0.45` and `/w/amber-hollow` return `200 text/html` with all
       `og:*` / `twitter:*` tags AND retain `COOP`/`COEP`/`CORP: same-origin` headers.
     - Non-`GET`/`HEAD` on `/_/og/card.png` returns `405`.
   - Implement `apps/collector/src/og/{moderate,render-png,html}.ts` and wire `router.ts`
     and `headers.ts`.
   - Run `pnpm --filter @arcward/collector test`, `typecheck`, `lint`, `pnpm check`, and
     verify live on the Cloudflare Preview URL (`curl -I` / `curl -s` on
     `https://<preview>.workers.dev/r/amber-hollow` and `/_/og/card.png`).

## Definition of done

- `GET /r/<ring>/...` and `GET /w/<ring>/...` serve complete, XSS-safe Open Graph and
  Twitter Card `<meta>` tags pointing to `/_/og/card.png`, while keeping full cross-origin
  isolation (`COOP`/`COEP`/`CORP: same-origin`) intact for the game page.
- `GET /_/og/card.png` renders a valid deterministic `1200×630` PNG (`< 40 KiB`, `< 15 ms`
  Worker CPU) with `Cross-Origin-Resource-Policy: cross-origin` and immutable caching,
  using **zero** Cloudflare API tokens, **zero** manual secrets, and **zero** R2 setup.
- Unverified arbitrary typed ring names never appear in `og:title`, `og:description`, or
  `og:image:alt` (`docs/design/22-multiplayer.md`).
- Every Photo Mode PNG downloaded via `?flags=postcard` (captioned or clean) contains a
  valid CRC-checked `tEXt` `Arcward-URL` chunk round-tripped by `readPostcardPngMetadata`,
  and `KeyP` is ignored while any `<dialog open>` modal is shown.
- All tests (`apps/collector`, `apps/web`), `pnpm check`, and live Cloudflare Preview checks
  pass and are recorded in `docs/log/YYYY-MM-DD-web-postcard-og.md`.

## Out of scope

- Storing user-uploaded WebGPU frame screenshots in Cloudflare R2 (requires separate bucket
  provisioning and moderation/abuse-prevention review; deterministic Worker-rendered cards
  ship cleanly first without R2 or manual secrets).
- Any Cloudflare API token or `wrangler secret put` step.
- Drag-and-drop "Open postcard PNG to teleport" UI flow (enabled cleanly later by
  `readPostcardPngMetadata`).
- Public galleries, leaderboards, or search indices of ring names (`docs/design/22-multiplayer.md`).
- Closing `#175` until both PRs (`apps/web` PNG metadata + `apps/collector` OG previews)
  land and are verified on preview.
