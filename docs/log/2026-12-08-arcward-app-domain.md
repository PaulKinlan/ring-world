# 2026-12-08 arcward.app production domain

Tool: Claude Code, Claude Opus 5.5 (deploy-pipeline thread).

Paul registered `arcward.app` and attached it to Worker `arcward` (production) at about
03:33 UTC. Checked at 03:35 UTC:

- `https://arcward.app/_/health`: `{"ok":true,"env":"prod","isolation":"enforce"}`.
- Headers on `/`: COEP `require-corp`, COOP `same-origin` (both `report-to="default"`),
  CORP, Document-Policy, `Reporting-Endpoints: default="https://arcward.app/_/reports"`.
- `POST https://arcward.app/_/reports` with a test deprecation report: 204, and the row
  appeared in `arcward_obs`. Deleted it afterwards through the connector (1 row).
- Headless Chromium: `crossOriginIsolated === true`, SharedArrayBuffer present, the
  fixture's obs batch got 204.
- Connector: the custom domain is `arcward.app`, zone `arcward.app`, service `arcward`,
  environment production.
- Searched the code for a hard-coded origin (share links, allowed origins): none. The
  reporting URL is built from the request, and addresses are paths.

Changed: `wrangler.jsonc` declares the custom domain in `routes`, so deploys from git
keep it; `docs/ops/cloudflare.md`; decision `2026-12-08-arcward-app-domain`.
