# Two-Player Shared-World Smoke Check (`@arcward/tool-bench two-player`)

Repeatable two-browser Playwright check for `/w/<ring>` shared worlds (#5904, Gap G7). It launches two isolated headless Chromium contexts, verifies live presence and HTTP/WebSocket wire contracts, and emits structured JSON on `stdout` with a non-zero exit code when any check fails.

See [Cloudflare deployment and previews](./cloudflare.md) for how preview URLs and D1 databases are configured.

## Commands

### Against local `pnpm dev` (read + write round-trip)

Start the local dev server in one terminal (`pnpm dev`, which uses an isolated local Miniflare D1), then open a `/w/<ring>` URL on its local origin:

```bash
pnpm --filter @arcward/tool-bench two-player "http://127.0.0.1:5173/w/delvor-furraszen/ba-bil/-2.5,1"
```

On loopback hosts (`127.0.0.1`, `localhost`, `[::1]`) or when `GET /_/health` reports `env: "dev"`, the script enables the write phase automatically (`--read-only` skips writes):

1. Places a trail cairn (`POST /_/w/:ringKey/ops`) as Player A outside the 35 m protected spawn zone and verifies Player B reads that exact `clientOpId` / `entityId` back from `GET /_/w/:ringKey/region/:rs/:ru`.
2. Removes the temporary smoke cairn (`action: "remove"`) unless `--keep-writes` is passed so repeated runs do not hit per-region cairn caps.
3. Submits a terrain carve (`POST /_/w/:ringKey/edits`) as Player A outside the 35 m zone and verifies Player B reads that exact `clientOpId` / `entityId` back from `GET /_/w/:ringKey/edits/:chunkX/:chunkY/:chunkZ`.

### Against a PR preview before merging a shared-world PR

Before marking a shared-world PR ready to land, find its preview URL from the PR's Cloudflare Workers Builds comment or `https://<branch-with-hyphens>-arcward.kinlan-test.workers.dev` ([Cloudflare guide](./cloudflare.md)), and run the smoke check read-only first:

```bash
pnpm --filter @arcward/tool-bench two-player \
  "https://<branch-slug>-arcward.kinlan-test.workers.dev/w/delvor-furraszen/ba-bil/-2.5,1"
```

Remote previews default to **read-only** so a casual check does not mutate shared preview D1 state. If testing against a preview bound to its own isolated D1, add `--write` explicitly:

```bash
pnpm --filter @arcward/tool-bench two-player \
  "https://<branch-slug>-arcward.kinlan-test.workers.dev/w/delvor-furraszen/ba-bil/-2.5,1" \
  --write
```

### Against production (`arcward.app`) — strictly read-only

```bash
pnpm --filter @arcward/tool-bench two-player \
  "https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1"
```

Production hosts (`arcward.app`, `*.arcward.app`, `arcward.kinlan-test.workers.dev`) and any endpoint whose `GET /_/health` returns `env: "prod"` strictly forbid writes. Passing `--write` against production exits immediately with code `2` before launching Chromium, and read-only runs assert zero content-write HTTP mutations (`POST`/`PUT`/`PATCH`/`DELETE` outside passive `/presence/heartbeat`).

## What the JSON checks verify

The CLI adds `ring-repairs` so each browser supplies its own `x-arcward-ring-spec` proof. `reconnect`, `repairsSnapshot` and `spectatorDenied` report `status`, `elapsedMs` and a reason on failure or skip. Only the spectator probe skips in read-only mode. The build and dig round trips test HTTP, not the in-game controls (manual trial, #7090).

| Check | Requirement | Failure meaning |
| --- | --- | --- |
| `sameShard` | Both players connect primary (non-`ro=1`) `/_/w/:ringKey/shard/:rs/:ru/ws` with identical `ringKey`, `rs`, and `ru`. | Split shards or mismatched region coordinates. |
| `summaryCount2` | Both players observe `type: "summary"` with `humanCount >= 2` on `/presence/ws`. | Presence DO missed a peer or failed to broadcast summary updates. |
| `poseFramesBothWays` | Both players reach `public` visibility (clicking `Go Public` if starting in `stealth`), move briefly, and both send and receive valid 44-byte binary pose frames. | Pose telemetry stalled or only flowed one way. |
| `sameRingKey` | Every `/_/w/:ringKey/...` HTTP and WebSocket request across both players uses a single canonical `ringKey`. | Route key split (for example ring name vs canonical key across subsystems). |
| `noExplorerLocal` | Zero HTTP URLs, request bodies, WebSocket URLs, or sent WebSocket frames carry `explorer-local`. | Placeholder viewer or author identifier leaked on `/w/` traffic. |
| `readOnlySafety` | In `read-only` mode, zero non-heartbeat mutating `/_/w/` requests occur. | Unexpected client write on read-only / production check. |
| `reconnect` | B hides, reloads, stays hidden, goes public again and gets a fresh shard and two-human summary. Both exchange new poses on the same primary shard. | Lost visibility preference, stale sockets or missing poses. |
| `repairsSnapshot` | Both contexts read the target ring’s fault totals. B’s `/repairs/events?once=1` first SSE frame is a matching `snapshot`. | Invalid proof, unavailable stream or inconsistent totals (including concurrent work). |
| `spectatorDenied` | Write mode only: a cookie-free POST on the approved origin uses the Sill Weir v2 `ls-8` fixture, even if the players’ ring has no faults. Requires `403 read_only` and no `Set-Cookie`. | Authorization regression, cookie issued or fixture rejected before authorization. |
| `writes` | When `writeMode === "write"`, cairn + dig round-trips from Player A appear cleanly on Player B. | D1 write/read-back failure or rejected op payload. |

## Exit codes and flags

- `0`: All required checks passed (`ok: true`).
- `1`: One or more smoke checks failed (`ok: false`, JSON diagnostics printed to `stdout`).
- `2`: Invalid CLI options or `--write` attempted against a production origin.
- Optional flags: `--flags <csv>`, `--read-only`, `--write`, `--keep-writes`, `--timeout-ms <ms>`, `--pose-wait-ms <ms>`, `--poll-timeout-ms <ms>`, `--out <file>`, `--headed` / `--headless`.
