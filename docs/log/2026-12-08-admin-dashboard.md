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
