# 2026-12-11 — Fix `live-presence/net-worker.browser.test.ts` SAB Slot-ID & Cross-Channel Status Flake (`Closes #4986, Closes #4987`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issues:** `Closes #4986`, `Closes #4987`
- **Branch:** `antigravity/fix-4986-net-worker-flake` (off `origin/main` `7d5d5f064`)

## Root Cause

1. On the SharedArrayBuffer path in `apps/web/src/avatars/render-bridge.ts`, `createExplorerAvatarsSender.send()` posts `{ type: 'attachAvatarsSab', ringKey, buffer }` and immediately writes avatars + posts `{ type: 'sabUpdate', ringKey, ids }`. Because `SharedArrayBuffer` writes happen synchronously in the sender worker, `attachAvatarsSab` on the receiver previously saw populated slots while `activeSabIds` was still `null` and eagerly called `syncFromSab()` -> `pushToTakers()`, emitting placeholder `human:slot-0` / `agent:slot-1` IDs before `sabUpdate` arrived with the real names.
2. In `apps/web/src/live-presence/net-worker.browser.test.ts`, `transportModes` (`av:status` over the worker-to-main channel) and `rawRenderMsgTypes` were also asserted synchronously outside `vi.waitFor(...)` right after `received` settled on the separate `renderPort` channel.

## Summary of Changes

1. **`apps/web/src/avatars/render-bridge.ts`:** `attachAvatarsSab` binds `activeSab`, `activeSabIds = null`, and `latestRingKey` without eagerly pushing un-ID'd `*:slot-N` placeholder avatars to render takers; the paired `sabUpdate` message delivers `ids` and pushes named avatars cleanly.
2. **`apps/web/src/live-presence/net-worker.browser.test.ts`:** Asserts both the named avatar batch (`['human-wayfarer', 'agent:surveyor-01']`) AND `transportModes`/`rawRenderMsgTypes` (`av:status` + `renderPort`) together inside `vi.waitFor(...)`, and explicitly guards that zero `*:slot-N` placeholder IDs ever appear in `received`.
3. **`apps/web/src/live-presence/net-worker.test.ts`:** Added a deterministic Node `MessageChannel` + `SharedArrayBuffer` regression test verifying zero `*:slot-N` placeholder leakage during `attachAvatarsSab` + `sabUpdate`.

## Verification

- On `ed5514598`:
  - `pnpm check --browser=none`: passed in `14 s` (`19/19` repo checks `2.7 s`; `@arcward/web:test:node` `302/302` files / `1,749/1,749` tests in `9.47 s`).
  - `chromium-isolated`: `src/live-presence/net-worker.browser.test.ts --repeats 10` (`1/1 × 10`, `1.87 s`); `src/live-presence/live-presence.browser.test.ts` (`2/2`, `885 ms`).
  - `vitest.copy.config.ts`: full suite `22 passed | 1 skipped (23)`, `72 passed | 2 skipped (74)` in `12.65 s` (includes `net-worker.browser.test.ts`; the 2 skipped are `skeleton-shared.browser.test.ts`).
- Post-`origin/main` (`faa7969f4`) merge: off-GPU `pnpm check --browser=none` and full `[chromium-slot]` `pnpm check` verified on latest commit SHA and recorded in the PR Ready comment.
