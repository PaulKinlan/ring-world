# Scheduled security audit

Paul asked (2026-12-11) for a security audit now and a regular one after it. Arcward is a
multiplayer game where players will have AI agents (sidekicks, remote MCP, bring-your-own
agents), and his worst case is another player steering or reading someone else's agent. A
scheduled Claude session runs the audit **once a week, on Wednesday** (cadence chosen by
Paul on a decision card, 2026-12-11). This file is its playbook: edit it by pull request and
the next run follows the new version. It follows the same pattern as the performance and
cost audits in `docs/ops/audits.md`.

Each run starts fresh. Its memory is GitHub: issues labelled `security`, and the comments
on the `Security audit log` issue.

## The yardstick

`docs/design/40-security-and-agent-threat-model.md` is what the code is checked against.
Read it first, every run, together with `docs/design/39-ai-sidekicks.md` section 9 (if
merged) and `docs/design/37-mcp-webmcp-and-shared-worlds.md` section 4. When a run learns
something the model lacks, it updates section 40 in its pull request.

## Rules

- **Read only on production.** Never deploy, change Cloudflare settings, write to D1,
  call `POST /admin/api/...`, rotate tokens, or send write requests to `arcward.app` to
  "prove" a hole. Reason from the code; test writes only against a local
  `pnpm --filter @arcward/collector dev` server or a unit test. GET requests to public
  endpoints are fine.
- **Never put exploitable detail for an unfixed live hole in public.** The repo and its
  issues are public. For anything that lets someone abuse `arcward.app` today (act as
  another player, reach another player's agent or data, bypass the admin, run up cost
  quickly): tell Paul in the run's project thread with the details, and file at most a
  public issue that describes the fix without the recipe. Use GitHub private
  vulnerability reporting / a draft security advisory if it is enabled on the repo.
  Design gaps and defence-in-depth items go in normal issues.
- **Findings are GitHub issues** labelled `security` (create it if missing) plus `bug` or
  `enhancement`, title starting `security:`. Each: what, where (file and line), severity
  (critical, high, medium, low) with a one-line reason, which threat-model rule it breaks,
  the suggested fix, and how to test it.
- **Dedupe first.** Search open and closed issues with `label:security` and keywords. If
  one covers it, comment only if something material changed.
- **At most five new issues per run;** the rest go in the log comment as a watch list.
- **Never print secrets.** Never echo tokens or env values into issues or logs.
- **Fixes only when asked,** through the normal task and pull request process. A run may
  open a pull request that changes only this file or design section 40.

## What each run does

1. **What changed.** List pull requests merged since the last log comment (or the last 7
   days). Pick out everything touching `apps/collector/src/` (routes, `mcp/`,
   `presence-do/`, `lib/access.ts`, `headers.ts`), `apps/collector/wrangler.jsonc`
   (new bindings, routes, vars), `apps/web/src/` code that talks to a model, WebMCP,
   the network or other players, new `?flags=`, and `pnpm-lock.yaml`.
2. **New attack surface.** For each new or changed public route or MCP tool: who can call
   it, what identity it trusts (body field? header? server-issued?), its size caps, its
   per-identity and per-IP limits, what it writes, what it returns about other players.
   Compare with section 40 sections 5 and 6.
3. **Agent paths (the priority).** Find every place a model gets input (Prompt API
   sessions, Workers AI, context cards, MCP tool results and resources, WebMCP tool
   results) and trace each field back to its source. Anything that can come from another
   player and is not an allow-listed enum or an aliased id breaks rule A1.1 or A1.2. Find
   every place a model's output causes an action, and check it is validated and traced to
   the owner (A2, A3, A6). Check that red-team tests exist and pass once sidekicks exist.
4. **Admin and secrets.** `lib/access.ts` still verifies the Access JWT; admin still 404s
   without it on workers.dev (`curl -s -o /dev/null -w '%{http_code}' https://arcward.workers.dev/admin`
   should print 404; find the real workers.dev host with the Cloudflare connector if it
   differs); new admin POSTs require JSON. Secret scan the tree (`git grep` for key
   patterns) and check GitHub secret scanning is still on.
5. **Browser side.** `innerHTML`, `insertAdjacentHTML`, `outerHTML`, `document.write`,
   `eval`, `new Function`, `javascript:` hrefs, links built from server data, and
   `postMessage` handlers without an origin check, in `apps/web/src` and the admin page.
   Response headers on `https://arcward.app/` and `/admin` (CSP once it exists, COOP,
   COEP, CORP).
6. **Dependencies.** `pnpm audit --prod`, and new dependencies in the lockfile diff that
   run in the Worker.
7. **Rotate a deep read.** One area per run, in turn: shared edits and world ops; echo
   stones and cairns; remote MCP; presence and Durable Objects; telemetry ingest; OG cards
   and share links; admin; the web client's AI features.
8. **Report.** Comment on the pinned `Security audit log` issue (label `security`; create
   it on the first run): date, commit audited, what changed since last time, issues filed
   or updated, watch list, and what could not be checked. Then tell the project chat in at
   most five lines, with anything that needs Paul first.

## The schedule

| Audit | When (UTC) | Scheduled task id |
| --- | --- | --- |
| Security | 07:23 every Wednesday (first run 2026-12-16) | `trig_01Q4oKkzpkaUR5endGqf6TnR` |

To change the cadence or pause it, ask in the project; to change what it checks, change
this file.
