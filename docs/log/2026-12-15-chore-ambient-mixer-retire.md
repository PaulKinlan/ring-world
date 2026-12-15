# 2026-12-15 — Chore #6568: Retire legacy `ambient-mixer` onto `sound-mixer` (Refs #5374)

- **Role:** `[antigravity light]`
- **Issue:** #6568 (Refs #5374, #2330)
- **Branch:** `antigravity/chore-ambient-mixer-retire` (from `origin/main@a544d1a3d`)

## Audit & Findings

Verified `apps/web/src/ambient-mixer/**` (`2,119` LOC across `model.ts`, `boot.ts`, `ui.ts`, `ambient-mixer.test.ts`) had zero unique external callers or real audio-engine integration:
- `boot.ts:149-161` spawned 5 dummy sine oscillators (`146.83`, `196`, `293.66`, `440`, `587.33` Hz at `0.015` gain) on its own `AudioContext`.
- Dispatched `arcward:ambient-mixer`, which had zero listeners across `apps/`, `packages/`, and `tools/`.
- Had no `hub` metadata and was not wired into `living-explore` or `tool-dock`.
- Fully superseded by canonical `apps/web/src/sound-mixer/**` (`?flags=sound-mixer`, `Alt+Shift+4`).

## Summary of Changes

1. **Removed `apps/web/src/ambient-mixer/**` (`-2,119` LOC).**
2. **Kept `apps/web/src/flags/ambient-mixer.ts` as a deprecated compatibility alias:**
   - Annotated `stage: 'deprecated'`, `ownerIssue: 6568`, `task: 'feat-web-sound-mixer'` (removing both `ip-hygiene` hits from the flag file).
   - Lazy-loads `../sound-mixer/boot.ts` and delegates `?flags=ambient-mixer` to `attachSoundMixer(app, { mountTrigger: explicit })` while skipping duplicate mount when `sound-mixer` is already in `app.flags` or `app.address.flags`.
   - Added unit test `apps/web/src/flags/ambient-mixer.test.ts`.
3. **Updated Options Drawer & Save Registry:**
   - `apps/web/src/options-drawer/packs.ts`: replaced `'ambient-mixer'` with `'sound-mixer'` in `FIELD_EXPLORATION_PACK_FLAGS` (preserving the 10-instrument Field Exploration Pack with the live mixer).
   - `apps/web/src/options-drawer/preferences.ts`: removed the duplicate `ambient-mixer` toggle (`sound-mixer` stays in `audio-captions`).
   - `apps/web/src/options-drawer/options-drawer.test.ts`: updated shortcut/search assertions and verified `ambient-mixer` is absent from `OPTION_TOGGLE_CATALOG` while `sound-mixer` is in `FIELD_EXPLORATION_PACK_FLAGS`.
   - `apps/web/src/save-registry/stores.ts`: kept the stable `ambient-mixer` section id and `arcward.ambient-mixer.v1` key under owner `apps/web/src/sound-mixer` labeled `Ambient sound mixer levels (legacy)` so existing user data cleanup remains covered.
4. **Updated generated docs & check ratchets:**
   - Regenerated `apps/web/public/legal/privacy/index.html` and `README.md` via snapshot tests.
   - Removed `'ambient-mixer.ts'` from `LEGACY_UNSTAGED_FLAGS` in `tools/check/src/flag-lifecycle.ts` (`174 -> 173`, updated `tools/check/src/flag-lifecycle.test.ts`).
   - Removed `'apps/web/src/flags/ambient-mixer.ts': 2` from `tools/check/src/ip-hygiene.ts`.
   - Left `apps/web/src/sound-mixer/**` untouched (zero overlap with `PR #6563`).
