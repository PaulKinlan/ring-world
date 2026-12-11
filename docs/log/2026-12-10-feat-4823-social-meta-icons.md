# 2026-12-10 — Social Sharing Slice 1: Root `/` + `/r/*` + `/w/*` OG/Twitter Meta, `CORP: cross-origin` on `/og/*`, & Real PNG App Icons (`Refs #4823`)

- **Tool / Model:** Antigravity (`gemini-pro`)
- **Branch / PR:** `antigravity/feat-4823-social-meta-icons` (`Refs #4823`)

## Changes

- **Reproducible PNG App Icons (`assets/social/`, `apps/web/public/`, `assets/README.md`):**
  - Added zero-dependency 8×8 supersampled sRGB SVG-to-PNG rasterizer `assets/social/generate-icons.ts` (`--check` verified) parsing `apps/web/public/icon.svg` directly as single source of truth, plus `assets/social/README.md` and `assets/README.md` entry (`AGENTS.md` Rule 5).
  - Generated `apps/web/public/favicon-32.png` (`32×32`, `629 B`), `apps/web/public/apple-touch-icon.png` (`180×180`, `3,661 B`), `apps/web/public/icon-192.png` (`192×192`, `3,958 B`), and `apps/web/public/icon-512.png` (`512×512`, `11,134 B`).
  - Wired PNG icons (`any` + maskable-safe `512×512`) into `apps/web/public/manifest.webmanifest` and `apps/web/index.html`, along with static fallback `<meta name="description">`, `rel="canonical"`, Open Graph (`og:image`, `og:image:width=1200`, `og:image:height=630`, `og:image:type=image/jpeg`, `og:image:alt`), and Twitter Card (`twitter:card=summary_large_image`, `twitter:image`, `twitter:image:alt`) tags.
- **Collector OG Meta, Moderation & Headers (`apps/collector/src/`):**
  - `og/moderate.ts`: added `buildHomeOgMeta(url)` (`https://<origin>/og/home.jpg`) and `resolveWorldOgVariant(...)` mapping `/r/*` & `/w/*` links to `/og/world-{small,tuned,bishop,orbital,great,island-three,island-three-banded,topopolis,dusk}.jpg` with `/_/og/card.png?...` preserved as fallback URL and strict `isVerifiedPreviewRingName` moderation (`docs/design/22-multiplayer.md`).
  - `og/html.ts`: added `<meta name="description">`, `og:image:type`, and `twitter:image:alt` generation, plus `stripExistingSocialTags` before injection so `apps/web/index.html` static fallback tags never duplicate on Worker-served `/`, `/r/*`, or `/w/*`.
  - `router.ts`: added `GET /` / `HEAD /` OG meta injection alongside `/r/*` & `/w/*`, static `/og/*` and PNG icon routing (`405` on non-GET/HEAD, `404` JSON on traversal or SPA fallback, `Content-Type` + `Cache-Control: public, max-age=31536000, immutable`), and `resolveLiveOgMeta` checking `env.ASSETS` (`HEAD`) so static `/og/*.jpg` assets serve directly once present while gracefully falling back to `/_/og/card.png` until Slice 2 (`@light`) lands.
  - `headers.ts`: added `isPublicSocialAssetPath` giving `/_/og/card.png`, `/og/*`, and PNG app icons `Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`, immutable caching, and zero `Vary: Cookie, Sec-GPC`.
  - Updated & expanded unit and live `workerd` tests in `apps/collector/src/{headers,worker}.test.ts`, `og/{moderate,render-png}.test.ts`, and `test/worker.ts`.

## Checks Run (`0` Chromium touched yet; queued for `[chromium-slot]`)

- `node --experimental-strip-types assets/social/generate-icons.ts --check`: passed (`4/4` PNGs byte-identical).
- `pnpm --filter @arcward/collector exec vitest run src/og/moderate.test.ts src/og/render-png.test.ts src/headers.test.ts --repeats 5`: passed (`3/3` files, `26/26` tests × 5).
- `pnpm --filter @arcward/collector test`: passed (`38/38` files, `307/307` tests in `7.24 s`, including `worker.test.ts` `30/30` live `workerd`).
