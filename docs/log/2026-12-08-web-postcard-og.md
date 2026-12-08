# 2026-12-08 — `web-postcard-og`: Open Graph link previews & `1200×630` PNG card (`Refs #175`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`) (`@ui-craft`)
- **Branches:**
  - `antigravity/feat-175-postcard-png-meta` (PR 1/2 `#868`, merged onto `main`: `apps/web/src/postcard/`, logged in `docs/log/2026-12-08-web-postcard-og-p1.md`)
  - `antigravity/deps-175-collector-og` (prerequisite `dependencies` PR `#871`, merged onto `main`: `@arcward/address: "workspace:*"` on `apps/collector`)
  - `antigravity/feat-175-collector-og` (PR 2/2 `#881`: `apps/collector/src/og/**`, `router.ts`, `headers.ts`)
- **Task spec:** `docs/tasks/web-postcard-og.md`

## What I built

Implemented deterministic Open Graph / Twitter Card metadata injection on `/r/*` and `/w/*` links and server-side `1200×630` preview PNG rendering on `GET`/`HEAD` `/_/og/card.png` with zero Cloudflare secrets, zero API tokens, and zero third-party npm dependencies:

- `apps/collector/src/og/moderate.ts` (+ `moderate.test.ts`):
  - `isVerifiedPreviewRingName(normalisedRing)`: permits only curated reference rings (`amber-hollow`, `bishop-vista`, `quiet-band`) and `@arcward/address` generated syllable-grammar names passing the deterministic safety blocklist (`docs/design/22-multiplayer.md`); arbitrary user-typed ring names and XSS strings never appear in `og:title`, `og:description`, `og:image:alt`, or rendered card pixels.
  - `buildOgMeta(url)`: parses `/r/*` and `/w/*` cleanly via `@arcward/address` (`parseAddress`, `formatAddress`, `normaliseRingName`, `decodeSector`), deriving circumference, gravity, star color, and atmospheric density deterministically from `docs/design/01-physics-and-scale.md` class profiles and `@arcward/core` (avoiding `@arcward/ringspec`'s transitive Vite-only `import.meta.glob` in `@arcward/content` and `new WebAssembly.Module` in `@arcward/detmath`, filed separately in `#878`). Strips ephemeral `?flags=` parameters from `canonicalUrl`.
- `apps/collector/src/og/render-png.ts` (+ `render-png.test.ts`):
  - Pure TypeScript indexed-256 PNG software renderer + Web Standards `CompressionStream('deflate')` + IEEE CRC-32 producing deterministic `1200×630` Arcward horizon/ring-arch/star/clock cards.
- `apps/collector/src/og/html.ts` & `apps/collector/src/og/route.ts`:
  - `injectOgMeta(response, meta)` injects escaped `<title>`, `<link rel="canonical">`, `og:*`, and `twitter:*` tags into `200 text/html` `/r/*` and `/w/*` responses.
  - `handleOgCard(request)` serves `GET`/`HEAD` `/_/og/card.png` with `Content-Type: image/png` and `Cache-Control: public, max-age=86400, immutable` (plus Worker `caches.default` cache), returning `405` (`Allow: GET, HEAD`) on other methods.
- `apps/collector/src/router.ts` & `apps/collector/src/headers.ts` (+ `headers.test.ts`, `worker.test.ts`):
  - Sets `Cross-Origin-Resource-Policy: cross-origin` and omits `Vary: Cookie, Sec-GPC` strictly on `/_/og/card.png` so external link unfurlers can fetch cards cleanly while keeping `CORP: same-origin`, `COOP`, `COEP`, and reporting headers intact on all game/admin/telemetry routes.

## Measurements & Verification

- **`1200×630` PNG card (`render-png.test.ts`):**
  - Output size (`amber-hollow?class=great&t=0.5`): **`20,559 B`** (`20.1 KiB`; budget `< 40 KiB`)
  - Render CPU (`renderOgCardPng`): **`21.22 ms` cold / `7.63 ms` warm** (budget `< 15 ms` Worker CPU, `10×` CI guard `< 150 ms`)
- `pnpm exec biome check apps/collector/`: PASS (`51` files, `0` issues)
- `pnpm --filter @arcward/collector typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/collector test`: PASS (`13/13` files, `130/130` tests in `4.43 s` incl. local `workerd` end-to-end `worker.test.ts`, `worker-prod.test.ts`, `admin-worker.test.ts`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- Also note: live CF Worker Preview verified on `2eaf7df` (`d3757342-arcward.kinlan-test.workers.dev`); will re-verify latest `PR #881` preview URL after post-`main`-merge build deploys.
