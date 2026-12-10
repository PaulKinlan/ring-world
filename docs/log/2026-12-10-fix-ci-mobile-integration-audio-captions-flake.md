# 2026-12-10 — Fix Systemic CI Flake in `mobile/integration.browser.test.ts` (`audio-captions` Async Pill Height)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ci-mobile-integration-audio-captions-flake`
- **Scope:** Strictly `apps/web/src/mobile/integration.browser.test.ts` + this log file.

## Root Cause & Fix

After `#3807` promoted `audio-soundscape` / `audio-captions` to default-on bare `/`, `apps/web/src/mobile/integration.browser.test.ts:431` (`a laptop is unchanged`) intermittently failed across unrelated PRs (`#3924`, `#3935`) with:
- `"audio-captions": "460,604 364x100"` vs `"460,672 364x28"`

Because `.aw-p-audio-captions` is anchored at `bottom: 18px; left: 50%; width: min(28em, calc(100dvw - 32px))` and grows upward transiently as async soundscape caption pills arrive during boot, comparing its transient `r.top` and `r.height` across two sequential `laptopPage()` boots raced with caption cue timing.

Updated `overlayLayout()` (following the existing `perf-hud` precedent on the very next line) to normalize `audio-captions` to `${q(r.left)},${q(r.bottom)} ${q(r.width)}` — strictly pinning its left edge, bottom anchor, and fixed desktop width while ignoring transient upward pill-stack height.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/biome check apps/web/src/mobile/integration.browser.test.ts`: 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` real Chromium (`--project chromium-isolated src/mobile/integration.browser.test.ts`): PASS
