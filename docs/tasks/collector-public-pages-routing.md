---
id: collector-public-pages-routing
title: "Wire /changelog, /changelog.xml, /changelog.json, /benchmarks, and /_/benchmarks/summary through Vite, collector routing/CSP/cache headers, SW/SPA bypass tests, and lazy Help/Options links"
milestone: M4
wave: 37
package: apps/collector
owns:
  - apps/collector/wrangler.jsonc
  - apps/collector/src/router.ts
  - apps/collector/src/router.test.ts
  - apps/collector/src/headers.ts
  - apps/collector/src/headers.test.ts
  - apps/collector/src/early-hints.test.ts
  - apps/collector/scripts/build-for-deploy.mjs
  - apps/collector/scripts/csp.browser.mjs
  - apps/web/vite.config.ts
  - apps/web/vite.config.test.ts
  - apps/web/src/skeleton/spa-ring-nav.test.ts
  - apps/web/src/sw.test.ts
  - packages/ui/src/panels/help/dialog.ts
  - packages/ui/src/panels/help/panel.test.ts
  - packages/ui/src/panels/options/dialog-sections.ts
  - packages/ui/src/panels/options/panel.test.ts
depends_on: [web-public-changelog-generator, collector-public-benchmarks-api, web-public-benchmarks-page]
critical_path: false
size: S
design: [69-public-changelog-and-benchmarks.md, 67-ui-house-style.md, 08-performance-and-observability.md, 32-telemetry-privacy.md]
---

## Goal

Complete Wave 37 integration by wiring the static `/changelog`, `/changelog.xml`, `/changelog.json`, `/benchmarks`, and `/benchmarks/data.json` assets and live `GET /_/benchmarks/summary` API into `apps/web/vite.config.ts`, `apps/collector/wrangler.jsonc`, `router.ts`, `headers.ts`, `build-for-deploy.mjs`, and `csp.browser.mjs`, adding explicit bypass regression tests for `spa-ring-nav.ts` and `sw.ts`, and placing calm `Changelog` and `Benchmarks` links in the lazy-loaded Help and Options dialogs with **+0 B** bare `/` cold-boot impact (tracked in `#5630`, decision `docs/decisions/2026-12-13-public-changelog-and-benchmarks.md`).

> **Hold note:** Held per Paul's instruction (`2026-12-13`) pending explicit go-ahead before claiming or dispatching workers.

## Consumes

- `apps/web/dev/changelog.ts` (`changelogPlugin`, produced by `#5626`)
- `apps/collector/src/routes/benchmarks-summary.ts` (`BENCHMARKS_SUMMARY_ENDPOINT`, `handleBenchmarksSummary`, produced by `#5628`)
- `apps/web/benchmarks/index.html` & `apps/web/dev/benchmarks.ts` (`benchmarksDataPlugin`, produced by `#5629`)
- `apps/web/src/skeleton/spa-ring-nav.ts` (`canSpaNavigateRing` — already excludes non-`/` / non-`/r/*` routes)
- `apps/web/src/sw.ts` (`isShellNavigationPathname`, `classifySwRequest` — already bypasses non-`/` / non-`/r/*` routes; **DO NOT edit `sw.ts`**, which is frozen at `1,041` LOC in `god-files-allowlist.json`!)
- `packages/ui/src/panels/help/dialog.ts` (currently `205` LOC, lazy-loaded Help footer with `/health`)
- `packages/ui/src/panels/options/dialog-sections.ts` (currently `523` LOC, must remain `<= 600` LOC max-loc cap)

## Produces

- `apps/web/vite.config.ts` (& `vite.config.test.ts`):
  - Adds `benchmarks: resolve(import.meta.dirname, 'benchmarks/index.html')` to `build.rolldownOptions.input` (keeping bare `/` `main` chunk graph completely isolated).
  - Registers `changelogPlugin(repo)` and `benchmarksDataPlugin(repo)` in `plugins` for both `serve` and `build`.
- `apps/collector/wrangler.jsonc` (& `early-hints.test.ts`):
  - Adds `"/changelog"`, `"/changelog/"`, `"/changelog.xml"`, `"/changelog.json"`, `"/benchmarks"`, `"/benchmarks/"` to `assets.run_worker_first` (matching `#5611` for `/bench/phone/*` so HTML pages receive full `withHeaders` CSP/COOP/COEP/CORP + `nosniff`, and feeds receive exact MIME/cache headers).
  - Keeps `not_found_handling: "none"` and leaves `ratelimits` untouched.
- `apps/collector/src/router.ts` (& `router.test.ts`, keeping `router.ts <= 600` LOC; currently `472` LOC):
  - Wires `case BENCHMARKS_SUMMARY_ENDPOINT: return handleBenchmarksSummary(request, env);` inside `/_/*`.
  - Serves static `/changelog` & `/changelog/` -> `/changelog/index.html` and `/benchmarks` & `/benchmarks/` -> `/benchmarks/index.html` cleanly with `no-cache` HTML headers.
  - Serves `/changelog.xml` (`Content-Type: application/rss+xml; charset=utf-8`, `Cache-Control: public, max-age=300`), `/changelog.json` (`Content-Type: application/json; charset=utf-8`, `Cache-Control: public, max-age=300`), and `/benchmarks/data.json` (`Content-Type: application/json; charset=utf-8`, `Cache-Control: public, max-age=300`), turning missing assets or Wrangler `text/html` fallbacks into crisp `404` JSON.
- `apps/collector/src/headers.ts` (& `headers.test.ts`, keeping `headers.ts <= 600` LOC; currently `351` LOC):
  - Treats `/changelog.xml` and `/changelog.json` as public cookie-independent feeds (`Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`, omitting `Vary: Cookie, Sec-GPC` so RSS readers and Cloudflare CDN cache cleanly).
  - Treats `/benchmarks/data.json` and `/_/benchmarks/summary` (when `200`/`304` JSON) as cookie-independent same-origin public JSON (`Cross-Origin-Resource-Policy: same-origin`, `X-Content-Type-Options: nosniff`, omitting `Vary: Cookie, Sec-GPC`).
  - Ensures `/changelog` and `/benchmarks` HTML documents get full `documentPolicy` CSP (`script-src 'self' ...`, zero `'unsafe-inline'`), `X-Content-Type-Options: nosniff`, COOP/COEP/CORP, and `Cache-Control: no-cache`.
- `apps/collector/scripts/build-for-deploy.mjs` (& `early-hints.test.ts`):
  - Adds static `_headers` blocks for `/changelog.xml`, `/changelog.json`, and `/benchmarks/data.json` while keeping total `_headers` rules strictly `< 100`.
- `apps/collector/scripts/csp.browser.mjs`:
  - Extends the enforced-CSP deploy-build Chromium smoke test to also navigate to `/changelog` and `/benchmarks`, asserting `200 OK`, enforced `Content-Security-Policy` containing `script-src 'self'` (no `'unsafe-inline'`), visible content, and `0` CSP violations.
- `apps/web/src/skeleton/spa-ring-nav.test.ts` & `apps/web/src/sw.test.ts`:
  - Adds explicit bypass regression tests verifying `canSpaNavigateRing` returns `false` and `classifySwRequest` returns `'bypass'` for `/changelog`, `/changelog/`, `/changelog.xml`, `/changelog.json`, `/benchmarks`, `/benchmarks/`, `/benchmarks/data.json`, and `/_/benchmarks/summary`.
- `packages/ui/src/panels/help/dialog.ts` (& `panel.test.ts`) & `packages/ui/src/panels/options/dialog-sections.ts` (& `panel.test.ts`):
  - Adds calm, accessible `Changelog` (`/changelog`) and `Benchmarks` (`/benchmarks`) anchor links (`target="_blank" rel="noopener noreferrer"`) in the lazy-loaded Help footer (next to `/health`) and lazy-loaded Options dialog (strictly keeping `dialog-sections.ts <= 600` LOC and adding **0 bytes** to bare `/` cold boot).

## Steps

1. Write/extend tests first across `router.test.ts`, `headers.test.ts`, `early-hints.test.ts`, `vite.config.test.ts`, `spa-ring-nav.test.ts`, `sw.test.ts`, `panels/help/panel.test.ts`, and `panels/options/panel.test.ts`.
2. Wire Vite multi-page input + plugins in `apps/web/vite.config.ts`.
3. Update `apps/collector/wrangler.jsonc`, `router.ts`, `headers.ts`, `build-for-deploy.mjs`, and `csp.browser.mjs`.
4. Add calm links to lazy `packages/ui/src/panels/help/dialog.ts` and `packages/ui/src/panels/options/dialog-sections.ts`.
5. Run full deploy build (`node apps/collector/scripts/build-for-deploy.mjs`), verify `bundle-budget` ratchet passes with **+0 B** on bare `/` `initialHtmlAndPreloadGz` and `onboardingBootGz`, run `node apps/collector/scripts/csp.browser.mjs`, and run `TURBO_FORCE=true pnpm check --strict`.
6. Once deployed on Cloudflare Worker Preview, verify live `/changelog`, `/changelog.xml`, `/changelog.json`, `/benchmarks`, `/benchmarks/data.json`, and `/_/benchmarks/summary` on the preview URL.

## Definition of done

- `/changelog`, `/changelog.xml`, `/changelog.json`, `/benchmarks`, `/benchmarks/data.json`, and `/_/benchmarks/summary` all resolve with exact status codes, `Content-Type`, `Cache-Control`, `CORP`, `Vary`, and enforced CSP headers verified by unit tests and `csp.browser.mjs`.
- `apps/web/src/sw.ts` is untouched (respecting frozen `1,041` LOC cap); `router.ts`, `headers.ts`, `dialog.ts`, and `dialog-sections.ts` all remain `<= 600` LOC.
- `bundle-budget` ratchet confirms **`+0 B`** regression on bare `/` `initialHtmlAndPreloadGz` (`<= 170,000 B`) and `onboardingBootGz` (`<= 90,000 B`).
- `early-hints.test.ts` confirms `_headers` stays `< 100` rules and `run_worker_first` covers all new HTML/feed routes without routing `/assets/*` through the User Worker.
- All affected tests, `csp.browser.mjs`, and `pnpm check --strict` pass; preview URL checked; work logged in `docs/log/YYYY-MM-DD-collector-public-pages-routing.md`.

## Out of scope

- Changing the changelog compiler internals (owned by `#5626`), snapshot exporter (`#5627`), `/_/benchmarks/summary` aggregation (`#5628`), or `/benchmarks` UI components (`#5629`).
- Adding new resting HUD pills on bare `/` (`docs/decisions/2026-12-12-minimal-default-hud.md`).
- Modifying `packages/core` or `pnpm-lock.yaml`.
