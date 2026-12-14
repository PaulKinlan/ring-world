# 2026-12-13 — collector-world-key-canonical (#5901)

- By: Claude Code (Opus 5.5), project thread "Plan and build shared worlds". Spec: `docs/tasks/collector-world-key-canonical.md` (in PR 5913).

## What was wrong
- Web shared edits (digging, building) were keyed by the ring's display name (`/_/w/delvor-furraszen/edits`), every other `/w/` route by `ringKey(app.spec)` (`/_/w/1-dev:06f9910c7bde3b8a:aeacd557f559f2a0/...`).
- Both the edits and echo stone routes derived the ring's circumference with `ringSpecFromName(ringKey)`. For the canonical keys the echo stone client already sends, that builds a ring *named* `1-dev:...`, with an unrelated circumference, which the server then uses to wrap positions into chunks and regions.
- The canonical key hashes the whole spec, overrides and options included (class atmosphere is on by default), so the server cannot rebuild the spec from the key.

## What changed
- `apps/web/src/shared-world/ring-spec-header.ts`: `sharedWorldRing(spec)` gives the canonical key and an `x-arcward-ring-spec` value (base64url of the canonical spec without its name).
- Web shared edits now use the canonical key; shared edits and echo stone writes send the header. The edits summary still shows the ring name.
- `apps/collector/src/lib/ring-circumference.ts`: for a canonical key, the server re-hashes the header and uses its circumference only when the hash gives back the path key (cached per isolate). A forged spec hashes to a different key, so it can only write into an empty world of its own. No header: `400 ring_spec_required`; wrong header: `400 ring_spec_mismatch`. Legacy name keys (no `:`) resolve from the name as before, so older clients and agents keep working.
- `apps/web/vite.config.ts`: the new module joins `shared-world/pathname.ts` in `boot-shared`, so bare `/` does not pull `lazy-shared` (echo stones are a main-boot dir).
- Four frozen god files did not grow: comments shortened to offset the added lines.

## Production data
- Read-only D1 query on `arcward_obs` (2026-12-13 ~22:35Z): `shared_edit_ops` 0 rows, `shared_chunk_snapshots` 0, `echo_stones` 0, `world_ops` 0. No migration needed.

## Checks
- New tests: `apps/collector/src/lib/ring-circumference.test.ts` (9), `apps/web/src/shared-world/ring-spec-header.test.ts` (5), one new shared-edits client test (canonical URL + header).
- `pnpm check` on the working tree: repo checks, typecheck, lint, build and all browser tests pass; web Node tests pass. One collector failure, `sidekick-do.worker.test.ts` "runs real DO handoff..." (16 s timeout), fails the same way on unmodified `main` (`cf1cd71`) in this container. Browser tests ran after linking the container's Chromium headless shell 1243 to the 1255 path the test kit expects.

## Found, not fixed here
- MCP agent tools store cairns, echo stones and shared edits under the ring **name** and build their spec without class atmosphere, so agents and players still write to different keys. Follow-up issue filed.
- Turning class atmosphere off (`?flags=no-class-atmosphere`) changes the ring key, so it moves a player into a different shared world. Noted in the same follow-up.
