# 2026-12-10 — fix(web): keep bench shots clean and start the Ring Map collapsed (Closes #4739)

- **Agent:** `player-controller` (`[antigravity opus-5.5-high]`)
- **Branch:** `antigravity/fix-4739-benchshot-clean-and-minimap-closed`
- **Issue:** `#4739` (`main-red`): `tools/bench` visual reference views drifted 54–60% from their baselines on Metal 3.

## Root cause (bisected)

`git bisect --first-parent 43171ff09..e29ad3949`, rendering `ref-high-day` at 320x180 on Apple Metal 3:

| Commit | Changed | Verdict |
| --- | --- | --- |
| `43171ff09` (`#4639`, last baseline refresh) | 0.15% | good |
| `b1f1691d7` | 0.04% | good |
| `3c73727ca` | 0.04% | good |
| `20e5e24cc` | 0.18% | good |
| **`65836512a` (`#4637`, Wave 2 graduation)** | **52.4%** | **first bad** |
| `3bd61b6f6` | 52.4% | bad |
| `18ceb6e33` | 52.5% | bad |
| `e29ad3949` (`origin/main`) | 56.7% | bad |

The good endpoint still passed on the same host, so neither Chrome nor the driver was involved. `#4637` made `ring-minimap` default-on. Its "Orbital Map" card opened at boot (`apps/web/src/ring-minimap/boot.ts`: `startOpen ?? true`) and covered about 55% of every reference view. The world pixels in the visible strip still matched the baseline. Later graduated pills add the rest (52.4% → 56.7%).

There was **no render regression**: the 16 Metal 3 `f16` PRs in the range are clean. Real players got the same open card on bare `/`.

## Fix (no baseline changes)

1. **`apps/web/src/bench/shot-clean-view.ts`** (new) and **`apps/web/src/bench/entry.ts`**: for `?benchShot=1`, `applyBenchShotCleanView(document)` adds `aw-clean` to `<html>` and `<body>` before `startSkeleton(...)`. Every HUD pill and panel already hides under Clean View, so reference shots stay clear of UI flags that become default-on in future.
2. **`apps/web/src/ring-minimap/boot.ts`**: changed `startOpen ?? true` to `startOpen ?? false`, and the trigger starts with `aria-expanded="false"`. Players now see only the `Ring Map · Alt+Shift+5` pill at boot; the shortcut or a click opens the card.

## Tests

- New `apps/web/src/bench/shot-clean-view.test.ts` (2 tests): adds the class to `<html>` and `<body>`; safe on `null`, `{}`, a missing body, and a throwing `classList`.
- `apps/web/src/ring-minimap/ring-minimap.test.ts`: a new test pins closed by default (card `hidden`, `aria-expanded="false"`, snapshot still computed), opening via Alt+Shift+5, and that an explicit `startOpen: true` still opens. Four existing tests that exercise the open card now pass `startOpen: true` explicitly, which was the old default. No assertions changed.
- `apps/web/src/ring-minimap/ring-minimap.browser.test.ts`: the open-card test passes `startOpen: true` explicitly (same reason).

## Verification (Apple Metal 3, `[gpu-lock]`)

- **`node tools/bench/visual/cli.ts`, all 7 reference views at 320x180 against the unchanged baselines:**
  - `ref-first-light` 0.00%
  - `ref-from-the-ridge` 0.00%
  - `ref-high-day` 0.01%
  - `ref-into-the-ground` 0.04%
  - `ref-into-the-star` 0.00%
  - `ref-long-dusk` 0.00%
  - `ref-under-the-plate` 0.00%
  - **All PASS.** Before the fix, the same views on `origin/main` were at 54–60%.
- `vitest --project chromium-isolated src/ring-minimap/ring-minimap.browser.test.ts`: 1/1 pass.
- Off-GPU:
  - `biome`: clean.
  - `typecheck`: clean.
  - Node tests `shot-clean-view.test.ts` + `ring-minimap.test.ts` + `core-graduation-w2.test.ts`: 3/3 files, 17/17 tests.
- Full `pnpm check`: see the PR comment.
