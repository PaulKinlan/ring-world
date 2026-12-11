# 2026-12-11 — Fix `/wb/` Workbench Dev-Server Resolution (`Closes #4982`)

- **Tool / Agent:** Antigravity (`render-taa`)
- **Branch:** `antigravity/fix-4982-wb-dev-server` (base: `origin/main` `7d5d5f064`)
- **Issue:** `Closes #4982`

## Root Cause

`apps/web/dev/workbenches.ts` rewrote `/wb/<pkg>/<file>.html` directly to `/@fs<repo>/packages/<pkg>/workbench/<file>.html`. Vite's static `/@fs` middleware served those `.html` files as raw bytes without running `transformIndexHtml`, leaving:
1. Inline `<script type="module">` imports (`../src/...`, `@arcward/*`, `./_shared.ts`) untransformed (26 workbenches across `packages/render/workbench/` and `packages/worldgen/workbench/`).
2. External `<script type="module" src="../src/...">` tags (9 workbenches) resolving in the browser to `/wb/src/...` (which `workbenchTarget` mapped to nonexistent `packages/src/workbench/...`, causing the SPA fallback to answer `text/html`).
3. External `<script type="module" src="/src/...">` tags (`ambient.html`, `atmosphere.html`, `atmosphere-hifi.html`, `resolve.html`) resolving to nonexistent `apps/web/src/...`.

## Fix (`apps/web/dev/workbenches.ts`)

1. **`rewriteWorkbenchHtml(html, repo, pkg)`**: Rewrites `<script src>` and `<link href>` attributes pointing to `../src/...` or package-local `/src/...` (when present inside `packages/<pkg>/src/`) into `/@fs` URLs while leaving HTML comments, inline script bodies, and traversal paths untouched.
2. **Vite HTML transformation with Collector Worker headers preserved**: Runs workbench `.html` page requests (both `/wb/<pkg>/<file>.html` and custom `/wb/<pkg>/` hubs, skipping non-page queries like `?raw`/`?html-proxy`) through `rewriteWorkbenchHtml` + `server.transformIndexHtml('/@fs<filePath>', rewritten, originalUrl)` so Vite compiles inline `<script type="module">` blocks (`../src/...`, `@arcward/*`, `./...`) via `?html-proxy` relative to the real source file, caching the transformed HTML under `cacheDir/pages/<pkg>/...` so the collector Worker still serves it with `COOP`, `COEP`, `CORP`, and `Reporting-Endpoints`.
3. **`workbenchSrcTarget(repo, url, referer)`**: Rejects `pkg === 'src'` in `workbenchTarget` and resolves `/wb/src/<file>` requests carrying a `/wb/<pkg>/...` `Referer` to `packages/<pkg>/src/<file>` with the same strict traversal/encoding/backslash/NUL guard (supporting direct relative fetches and `curl` checks).

## Verification

- **Live all-workbench sweep (`pnpm dev` Vite + Collector Worker):** verified **`54/54`** `packages/*/workbench/*.html` pages (`htmlOk: 54`, `scriptsOk: 52/52` module scripts returning `200 text/javascript` + `COEP: require-corp`, `0` failures) plus direct `/wb/src/post/workbench.ts` with `Referer` returning `200 text/javascript`.
- **Unit & dev-server tests:**
  - `apps/web/dev/workbenches.test.ts --repeats 5`: **`7/7` × 5 PASS (`39 ms`)**.
  - `apps/web/dev/serve.test.ts`: **`5/5` PASS (`1.88 s`)** covering `post.html`, `craft.html`, `ambient.html`, `world-markings.html`, `worldgen/terrain.html`, `core.html`, and direct `/wb/src/post/workbench.ts` with `Referer`.
- **Off-GPU workspace check (`pnpm check --browser=none --no-shared-browser`):** **`pnpm check passed on 0b8963af0 in 47 s`** (`0` cached: `19/19` repo checks in `3.5 s`; `@arcward/web` `lint` `1,098` files, `typecheck`, `build` `2,446` modules, `test:node` **`302/302` files / `1,751/1,751` tests**; `dev/serve.test.ts --repeats 3` `5/5` × 3 PASS in `3.23 s`).
- **Full uncached workspace + Chromium check (`pnpm check`, merged through `origin/main` `6085feebd`):** **`pnpm check passed on 9e6b91923 in 70 s`** (`0` cached across all `4` Node/lint/typecheck/build tasks `21.124 s` + `1` browser task `42.357 s`):
  - `19/19` repo checks (`3.9 s`)
  - `@arcward/web:lint` (`1,112` files, `866 ms`), `@arcward/web:typecheck`, `@arcward/web:build` (`2,467` modules, `9.30 s`)
  - `@arcward/web:test:node`: **`306 passed (306)` files / `1,773 passed (1,773)` tests (`19.49 s`)**
  - `@arcward/web:test:browser`: `chromium-isolated` **`104 passed (104)` files / `296 passed (296)` tests (`29.13 s`)** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests (`11.77 s`)** (`skeleton-shared.browser.test.ts` skipped).
