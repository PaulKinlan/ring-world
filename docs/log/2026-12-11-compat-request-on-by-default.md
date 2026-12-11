# 2026-12-11 compat-request on by default

Claude Code (Fable 5.2). Follow-up to `web-compat-request` (#4918), idea W10.

Paul chose "Turn it on by default" on a card at 19:38 UTC
(decision `2026-12-11-compat-request-on-by-default`; the question file is marked answered).

- `apps/web/src/flags/compat-request.ts`: `defaultEnabled: true`. It is a page-only flag
  (no render pass), so nothing changes in `SKELETON_DEFAULT_FLAGS`; the plumbing tests opt
  out of every default page flag by themselves.
- README flags table regenerated; design 50 status and choice RM1 updated.
- Cost on a working machine: one lazy chunk (about 3 kB of source) after boot, one
  listener, and a page observer that is removed at the first frame.
- RM1 (build a compatibility level) is looked at again on or after 2026-12-18.
