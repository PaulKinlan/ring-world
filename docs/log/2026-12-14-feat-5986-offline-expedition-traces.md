# 2026-12-14 — shared-world expedition traces left while offline (#5986)

Author: [antigravity opus-5.5-high]. Issue #5986 (audit N03, size-L). The collector side was
built by me; the web side (`apps/web/src/shared-world/traces/**`) by the helper `traces-web`,
reviewed and merged by me.

## Which existing paths can represent a route

| Need | Existing path | Decision |
| --- | --- | --- |
| Markers | Shared-world cairns are `world_ops` rows (`kind = 'cairn'`, `place` / `remove`), with author, region, closed-vocabulary payload, and `hidden` for moderation | **Reuse.** A trace stores only cairn entity ids. Positions and visibility are read live from `world_ops` on every read. |
| Authorship | `withWorldActor` (signed player cookie or agent token); the author id is the server-issued id, never from the body | **Reuse.** Publishing requires every marker's latest op to be a visible `place` by the same author. |
| Sync | Region ops use `since` deltas (`/_/w/:ring/region/:rs/:ru`) | **Not reused for traces.** A trace read is a full, bounded, moderation-filtered region snapshot. The client replaces its copy, so removals, hides, expiry and cairn moderation always reach cached copies. A `rev` column exists for a later delta API. |
| Moderation | Per-thing report tables (echo stones: per-reporter hide, then global at 3 reporters); `/admin` player-reports queue (`player_reports`, closed `target_kind` CHECK); world rollback-by-author | **Own reports table, same rule** (hidden for the reporter at once, for everyone at 3). Admin-queue integration needs a table-rebuild migration of `player_reports`, so it is filed as **#6059**. Rollback-by-author already removes the author's traces, because their cairns are hidden. |
| Rate limits | `checkDualRateLimit` (in-memory filter + `RL_WORLD_WRITE_{ID,IP}` bindings) | **Reuse** for publish, removal and report. Covered in `rate-limit-coverage.test.ts`. |
| Contracts | — | No `packages/core` change. The route contract lives in the collector and is mirrored by the web model. |

## Collector (`apps/collector`)

- **`migrations/2026-12-14-shared-traces.sql`:** the `shared_traces` and `shared_trace_reports` tables.
  - A row holds ring, trace id (the client idempotency key), region (from the first cairn's own op region), author, the ordered marker ids, the objective kind and position, a dedup key, length, created and expiry times, `removed`, `hidden`, report count and `rev`.
  - Indexes cover region and author reads.
- **`src/shared-traces/validate.ts`:** closed vocabulary.
  - 2–6 distinct marker ids.
  - Objective kind is one of `overlook | repair | water | shelter | landmark`.
  - Positions are bounded.
  - Report reason is one of `offensive | spam | griefing | other`.
  - No free text is accepted; extra fields are ignored.
- **`src/shared-traces/store.ts`:**
  - **`publishTrace`** runs these checks in order:
    1. Replaying the same `traceId` returns the stored trace (`duplicate: true`). If the id belongs to someone else, it is a `409`.
    2. Every marker is a live cairn placed by the author (`404 marker_missing` / `403 not_author`).
    3. Each leg is ≤ 2,500 m and the objective is ≤ 2,500 m from the last marker, measured across the ring seam.
    4. Identical content already active from the author is deduplicated.
    5. Caps: 5 active traces per author per ring and 24 per region (`409`).
    6. Expiry is set 30 days out.
  - **`removeTrace`:** author only, idempotent, bumps `rev`.
  - **`reportTrace`:** one report per reporter, hidden for everyone at 3, bumps `rev`.
  - **`queryRegionTraces`:** active traces only (not removed, hidden, expired, or reported by this viewer).
    - Markers are re-resolved from `world_ops`. Removed or hidden cairns are dropped and counted in `missingMarkers`. A trace with no live marker is left out, so no player is sent to a dead end.
    - The author id is never sent, only `mine`.
- **`src/routes/shared-traces.ts`:** `POST /_/w/:ring/traces`, `GET /_/w/:ring/traces/:rs/:ru`, `DELETE /_/w/:ring/traces/:id`, and `POST /_/w/:ring/traces/:id/report`.
  - Every response is `no-store`, and anonymous reads mint no cookie.
  - The dual rate limit is checked before any body read or D1 access.
  - Hooked into `src/router.ts` before the generic world handler.

## Data flow

```mermaid
sequenceDiagram
  participant A as Explorer A (author)
  participant W as Collector (D1)
  participant B as Explorer B (later, fresh profile)
  A->>W: POST /_/w/ring/ops (cairns, own session)
  A->>A: choose markers + objective, preview exactly what others see, confirm
  A->>W: POST /_/w/ring/traces {traceId, markerIds, objective}
  W-->>A: 201 trace (or 200 on retry with the same traceId)
  Note over A: A closes the browser
  B->>W: GET /_/w/ring/traces/rs/ru (anonymous or own session)
  W-->>B: snapshot: live markers from world_ops, objective, mine=false
  B->>B: subtle cue near the first marker, inspect, follow or dismiss (local only)
  A->>W: DELETE /_/w/ring/traces/id (any time later)
  B->>W: next snapshot: trace gone, cached copy replaced
```

What is stored: references (cairn ids), one closed-vocabulary objective kind and position, and
times. What is never sent or stored:

- movement history, private notes, local bookmarks or free text;
- the author id in any read;
- anything about B (following happens locally).

## Moderation walkthrough

1. **A player reports a trace.** It disappears for that player at once. At 3 distinct reporters
   it is hidden for everyone (`hidden = 1`, `rev` bumped), and every later snapshot omits it.
2. **The author removes it.** It is gone from the next snapshot. Players who were offline lose
   their cached copy on reconnect.
3. **A moderator hides or removes one of the cairns.** That marker drops out of every trace using
   it (`missingMarkers` counts it). If no marker is left, the trace is omitted.
4. **A moderator rolls back the author** (`/admin/api/world/rollback`). All of the author's
   cairns are hidden, so their traces disappear. This is checked in the live-worker test.
5. **Expiry.** After 30 days the trace drops out of reads.
6. **Gap: #6059.** The traces are not yet in the `/admin` reports queue.

## Bounds and cost

- **Record size:**
  - API record: about **563 B** with 2 markers, **698 B** with 3 and **1.1 KB** with 6.
  - D1 row: under 0.5 KB.
- **A dense sector** (region cap of 24 traces with 6 markers each) gives a worst-case snapshot of about **26.6 KB**.
- **Query bounds per region read:** one `SELECT` (≤ 24 rows), plus at most two marker lookups (≤ 144 ids, in chunks of 90 to stay under D1's 100-parameter limit).
- **Publish:** at most 6 statements (id lookup, marker lookup, dedup check, two cap counts, insert) and one read-back.
- **Requests:** publish 1 `POST` (and retries replay the same id); removal 1 `DELETE`; discovery 1 `GET` per region visit or poll (the web side polls at most every 30 s).
- **Write limits:** 6 publish/remove calls per hour for humans (2 for agents) and 24 reports per hour, plus per-IP caps and the Workers Rate Limiting bindings.

## Tests (collector)

- **`src/shared-traces/shared-traces.test.ts` (5 tests, in-memory SQLite with the real migrations):**
  - validation;
  - own-cairns-only publish, idempotent retry, content dedup, missing marker, a leg or objective too far, and a stolen id;
  - the author cap;
  - snapshot filtering: ring isolation, an anonymous reader, a removed cairn degrading the trace, a moderator-hidden author, per-reporter and global report hides, expiry, and author removal;
  - routing, and the rate limit refusing a second write.
- **`src/routes/shared-traces.worker.test.ts`** (live `workerd` + local D1, two profiles):
  - A places cairns and publishes. A retry replays without duplicating, and someone else's cairn is refused.
  - A goes away. A fresh profile B, with no cookie, discovers the trace with everything needed to follow it, and the author id is never sent.
  - Another ring is empty.
  - While B is offline, A removes the trace; on reconnect it is gone.
  - A removed cairn degrades a second trace, and a moderator rollback removes it.
- **`src/lib/rate-limit-coverage.test.ts`:** publish, removal and report each consult both bindings, and a denial stores nothing.

## Web side (`apps/web/src/shared-world/traces/`, flag `?flags=shared-traces`)

Built by the helper `traces-web` and reviewed and merged by me.

- **The flag.** `apps/web/src/flags/shared-traces.ts` is experimental, with `ownerIssue: 5986`
  and a Flag Hub listing. Its code loads by dynamic `import()` only on shared `/w/` worlds, so
  `/r/` private worlds load nothing and make zero requests. Default pages pay nothing.
- **`model.ts`:**
  - contract types and a strict sanitiser for server JSON;
  - client-side bounds that mirror the server;
  - a draft builder from the player's own cairns (the signal-cairns panel's local-authored
    cairns);
  - `previewTrace`, which shows exactly what others will see: the world, the destination kind,
    the marker count, the length, and the 30-day lifetime.

  Nothing else is sent: no movement history, notes or bookmarks.
- **`client.ts`:**
  - publishes with an idempotent `traceId`;
  - keeps a bounded `localStorage` outbox (at most 4 entries) for retry after disconnection;
  - tracks states accurately: `pending`, `saved`, or `failed` (a 4xx response is never retried
    and never shown as shared, while 429 and 5xx stay pending);
  - reads region snapshots and replaces the cache with each one;
  - handles removal, and reports that hide the trace locally at once.
- **`follow.ts`:** a pure state machine, `discovered → inspecting → following(i) → objective →
  complete`, plus `dismissed` (stored per ring, capped) and `ended`.
  - Arrival counts within 25 m.
  - Missing markers are skipped.
  - A trace removed while being followed ends cleanly, with no dead end.
- **`cue.ts`, `panel.ts`, `author.ts`, `style.ts`:**
  - A subtle, dismissible cue appears near a trace's first live marker ("Someone left a trace
    here · left 3 h ago"), with no presence wording and no map clutter.
  - The inspect, follow and report panel and the author's preview → confirm → publish and remove
    flow use accessible buttons, Escape, keyboard use, ≥ 44 px coarse targets, forced-colors and
    reduced-motion support, Clean View, and zero `innerHTML`.
- **`boot.ts`:** polls every 45 s, on region change and when the device comes back online. It
  covers the standing region, its border neighbours, and the region of the trace being followed
  (1 to 4 regions).
- **Tests (35 new, node):**
  - model 7, client 12, follow 9, flag 3;
  - **two-profile 4**, against an in-memory collector that implements the same contract
    (`fixtures/fake-collector.ts`). A publishes and goes offline (1 request in total), and a
    fresh B discovers, follows and completes the trace.
  - interrupted publish, then reload, then retry, then saved; a 4xx stays failed;
  - removal and hide while B is offline are purged on reconnect;
  - markers hidden by moderation are skipped;
  - ring and `/r/` isolation.

## Acceptance status

| Item | Status |
| --- | --- |
| Two-profile test against the local collector | Done in the live `workerd` + D1 test (A publishes and goes away; a fresh B with no cookie discovers the trace with everything needed to follow it). The web follow flow is tested against a contract-equivalent fake collector. The browser-level two-profile run (two real browser profiles) needs a `[chromium-slot]` turn. |
| Ring and private isolation; interrupted publish and retry; removal while B is offline; hidden markers after reconnect; a failed publish never appears as shared | Done (collector and web tests). |
| Accessible navigation, opt-out, clean default view | The panel and cue meet the accessibility rules. The feature is opt-in and off by default. Visual checks need a browser turn. |
| Record size, request count, query bounds, dense sector | See "Bounds and cost". |
| Data-flow summary and moderation walkthrough | See above. Admin-queue gap filed as #6059. |
