# 2026-12-08 admin-dashboard (Claude Code, Opus 5.5)

Task `admin-dashboard` (#125), thread "Build an admin dashboard for game data".

- Paul asked for an admin dashboard of all important data, readable by his agents.
- Checked his Cloudflare account (read only): `arcward.app` zone active; Access already
  guards `/admin` on aifoc.us, letterle.app and html-in-canvas.page.
- Paul chose Cloudflare Access on a card (decision
  `2026-12-08-admin-behind-cloudflare-access`).
- Created in Cloudflare (03:36 UTC): Access app "arcward admin" (`arcward.app/admin`,
  session 24 h, app id `bf2a6077-81c3-4e09-99b4-8baa684e5c58`), reusing the "Email admin"
  policy; new policy "arcward agents (service tokens)"; service token `arcward-agents`
  (client id `4f7b90da7644dfaf91e52705d0a226f0.access`, one year). The token's secret
  was not displayed or stored anywhere: Paul rotates it in the dashboard to get one.
  `curl -I https://arcward.app/admin` now answers 302 to the Access login.

## Built

- `apps/collector/src/lib/access.ts`: Access JWT check with WebCrypto (RS256, issuer,
  `aud`, `exp`/`nbf` with 60 s skew, keys cached an hour, refetched on an unknown `kid`).
  No new dependency.
- `apps/collector/src/routes/admin.ts`, `admin-api.ts`, `admin-page.ts`: `/admin` page and
  `/admin/api/*` JSON (summary, errors, reports, events, spans, perf, counts, frames,
  slow, sessions, sessions/<id>). Open in `ENV=dev`; 404 elsewhere without a valid token.
  Production also binds the preview database as `OBS_DB_PREVIEW` for `db=preview`.
- `tools/logs`: `--remote`, `--preview`, `--url`; same output as local.
- Docs: `docs/ops/admin.md`, an AGENTS.md section "Reading production telemetry".

## Learned

- D1 refuses a compound SELECT of six UNION ALL terms ("too many terms in compound
  SELECT"), so `/admin/api/sessions` groups each table on its own and merges in the Worker.
- `curl -I https://arcward.app/admin` answered 302 to the Access login within a minute of
  creating the application.
- Checked the page in headless Chromium against a seeded local Worker: every tab
  renders with no console errors.

## Left for later

- Production perf from Analytics Engine (needs a read-only token as a Worker secret).
- Paul needs to rotate the `arcward-agents` token (or make one per agent) before an
  agent can use `--remote`.
