# 2026-12-11: scheduled performance and cost audits

Paul asked for a regular, unattended performance audit (loading, frame rate,
interaction, memory) and a separate Cloudflare cost-optimisation audit, so the game
stays fast and cheap even if it becomes very popular.

- Decision (Paul, decision card 15:40 UTC): performance audit every other day, cost
  audit weekly. Both may read the Cloudflare account through its connector.
- Playbook: `docs/ops/audits.md`. Both runs are read only and report as GitHub issues
  (labels `audit` plus `perf` or `cost`), one tracking issue each ("Perf audit log",
  "Cost audit log"), and a five-line note in the project chat.
- Gap: the cloud environment has no Access service token yet, so runs cannot read
  `arcward.app/admin/api` until Paul adds `ARCWARD_ACCESS_CLIENT_ID` and
  `ARCWARD_ACCESS_CLIENT_SECRET`. Production perf histograms also need the Worker's
  `AE_API_TOKEN` secret (see `docs/ops/admin.md`).
