# 2026-12-09 — `fix-1743-web-dev-workbenches` (`Closes #1743`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issue:** `antigravity/fix-web-dev-workbenches` (`Closes #1743`)

## Summary

Fixed `apps/web/dev/workbenches.ts` so package workbench URLs (`/wb/<pkg>/`) serve each package's dedicated `packages/<pkg>/workbench/index.html` hub whenever present instead of overwriting `req.url` with the unstyled fallback bullet list, canonicalized missing trailing slashes (`/wb` -> `/wb/`, `/wb/<pkg>` -> `/wb/<pkg>/`) via `302` redirects so relative `./*.html` and `./*.ts` links resolve reliably, and upgraded the generated `/wb/` root index gallery (`workbenchIndex`) to a cohesive dark-mode card grid grouped by package.

## Changes

- **`apps/web/dev/workbenches.ts`:**
  - Updated `workbenches()` dev middleware to issue a `302` redirect (`Location: /wb/` or `/wb/<pkg>/` preserving valid `?query`, stripping `\r\n`) when the trailing slash is omitted on `/wb` or `/wb/<pkg>`.
  - Added `hasCustomWorkbenchIndex(repo, pkg)` so `/wb/<pkg>/` rewrites via `workbenchTarget(repo, '/wb/<pkg>/index.html' + query)` when `packages/<pkg>/workbench/index.html` exists on disk, falling back to `workbenchIndex()` only when no custom `index.html` exists.
  - Upgraded `workbenchIndex()` to a dark-mode package-grouped gallery (`color-scheme: dark`, `#080c12` / `#111824` palette matching `packages/render/workbench/index.html`, `:focus-visible`, `forced-colors` border contrast, package hub quick links, and standalone card grid).
- **`apps/web/dev/workbenches.test.ts`:**
  - Added middleware coverage for `302` trailing-slash canonicalization with query preservation, custom `packages/<pkg>/workbench/index.html` serving on `/wb/render/?mode=ssr`, fallback generated index on `/wb/noise/`, and dark-mode gallery / package hub rendering alongside existing traversal security assertions.

## Verification

Run atop `origin/main@9fe1ba63` (`0` edits outside `apps/web/dev/workbenches.{ts,test.ts}` and this log):

- `pnpm -s biome check apps/web/dev/workbenches.ts apps/web/dev/workbenches.test.ts` -> `Checked 2 files` (`0` issues)
- `pnpm --filter @arcward/web lint` -> `Checked 322 files` (`0` issues)
- `pnpm --filter @arcward/web typecheck` -> PASS (`tsconfig.json` & `tsconfig.node.json`)
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot` -> **`95 passed (95), 429 passed (429)` in `8.05s`** (includes `dev/workbenches.test.ts` & `dev/serve.test.ts`)
- Live Vite + Cloudflare Worker HTTP route check:
  - `/wb` -> `302` (`Location: /wb/`)
  - `/wb/` -> `200`, `cross-origin-embedder-policy: require-corp; report-to="default"`, `<title>Arcward Workbenches</title>`
  - `/wb/render` -> `302` (`Location: /wb/render/`)
  - `/wb/render/` -> `200`, `cross-origin-embedder-policy: require-corp; report-to="default"`, `<title>Arcward · Render Workbenches</title>`
  - `/wb/render/terrain.html` -> `200`, `<title>render-terrain workbench</title>`
  - `/wb/worldgen/` -> `200`, `cross-origin-embedder-policy: require-corp; report-to="default"`, `<title>Arcward · Worldgen Workbenches</title>`
- `node tools/check/src/cli.ts` -> PASS
- `pnpm --filter @arcward/web build` -> `✓ built in 725ms`
