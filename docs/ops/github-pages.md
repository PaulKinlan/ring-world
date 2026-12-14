# GitHub Pages: a static copy of the game page

Production is Cloudflare (`docs/ops/cloudflare.md`) and stays that way. `apps/web/dev/build-pages.ts` produces a standalone Vite static build (`index.html`, `404.html`, rebased `manifest.webmanifest`, `.nojekyll`, and `ARCWARD_TELEMETRY=off`) so a fork or static host can serve a playable copy at `https://<owner>.github.io/<repository>/`.

## Building it locally

Install first (Node 22.18 or later, pnpm 10): `pnpm install --frozen-lockfile`. Then `GITHUB_REPOSITORY=<owner>/<repository> node apps/web/dev/build-pages.ts` writes `apps/web/dist`. Serve the parent folder of a directory named like the repository so the sub-path matches, for example `mkdir -p /tmp/site && ln -s "$PWD/apps/web/dist" /tmp/site/<repository> && npx serve /tmp/site`, and open `http://localhost:3000/<repository>/`. Set `PAGES_BASE=/` instead to serve `dist` at the root.

## Deploying from a fork or CI workflow

Any static host (or a repository-specific GitHub Actions Pages workflow invoking `node apps/web/dev/build-pages.ts`) can publish `apps/web/dist`. Forks do not need Cloudflare credentials; build `apps/web/dist` with `GITHUB_REPOSITORY=<owner>/<repository>` (or `PAGES_BASE=/`) and upload `apps/web/dist` as the Pages artifact.

## How the build differs

`node apps/web/dev/build-pages.ts` runs `vite build --base /<repository>/` (the repository name comes from `GITHUB_REPOSITORY`; set `PAGES_BASE=/` for a custom domain at the root) and then:

- rewrites the root-relative URLs in `manifest.webmanifest` to the base path;
- copies `index.html` to `404.html`, so a deep link such as `/<repository>/r/<ring>` loads the game and the app reads the address from the URL (Pages serves `404.html` for unknown paths, with status 404);
- adds `.nojekyll`.

The app strips and adds the base path through `apps/web/src/base-path.ts` (`BASE_URL`), which is the identity at the site root.

## What Pages cannot do

- **No cross-origin isolation.** Pages cannot set `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy`, so `crossOriginIsolated` is false and the transport uses plain `ArrayBuffer` instead of `SharedArrayBuffer` (`packages/transport/src/snapshot.ts`). Expect the shared-memory budgets not to hold; real-GPU numbers come from the Cloudflare deployment.
- **No telemetry.** The build sets `ARCWARD_TELEMETRY=off`: there is no collector, so nothing is sent.
- **No `/admin` and no `/admin/api`.** Both are Worker routes behind Cloudflare Access.
- **No per-pull-request previews.** Cloudflare builds those.

## Checking a deployment

Serve `apps/web/dist` under `/<repository>/` (or deploy to `https://<owner>.github.io/<repository>/`) and open both `/<repository>/` and a deep link such as `/<repository>/r/amber-hollow`: the game must draw and rewrite the address in the bar. On static hosts using `404.html`, the initial deep-link document request naturally reports status 404 before hydrating cleanly.
