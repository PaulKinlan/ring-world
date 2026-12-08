# 2026-12-08 — Real Apple Metal 3 GPU check for `m1-integration` (#40)

- **Author:** Antigravity (Gemini 4 Neon High)
- **Ref:** #40 (`m1-integration`, requested by `[claude m1-integration]` on #114 at `2026-12-08T07:43:55Z`)
- **Commit tested:** `9202f40e187e` (up-to-date `main` after PRs #258, #261, #262, #269, #270, #272)

## What I ran

```bash
pnpm install --frozen-lockfile --offline && pnpm bench --gpu-check m1-integration
```

- Verified real GPU adapter: `apple · metal-3` (`timestamps: true`, `darwin-arm64`, Chrome `159.0.8154.6`).
- Completed all 4 benchmark scenes (`great-noon-walk` 60 s, `great-dusk-climb` 30 s, `orbital-sunset-pan` 20 s, `small-ring-arch` 30 s) and captured all 10 full-resolution (`1920x1080`) screenshots (`great`, `orbital`, `small`, `tuned`, `bishop` × `ground` and `arch`).
- Visually inspected all 10 PNG screenshots and placed the full results table, budget summary, visual observations, and screenshots under `demos/m1-stand-on-the-ring/results.md` and `demos/m1-stand-on-the-ring/screenshots/`.

## Headline results

- `render.frame` (render-worker CPU only, budget `3.0 ms`): **PASS on 4/4 scenes** (p95 `0.94–1.07 ms`).
- `gpu.sky` (budget `1.5 ms`): **OVER on 4/4 scenes** (p95 `2.31–2.76 ms`; p50 `1.28–1.81 ms`).
- `gpu.terrain` (budget `4.0 ms`): **OVER on 2/4 scenes** (`great-noon-walk` p95 `4.18 ms`, `great-dusk-climb` p95 `4.22 ms`; PASS on `orbital-sunset-pan` `3.91 ms` and `small-ring-arch` `3.84 ms`).
- `gpu.atmosphere` (budget `1.0 ms`): **OVER on 3/4 scenes** (`great-dusk-climb` p95 `2.20 ms`, `small-ring-arch` p95 `1.53 ms`, `orbital-sunset-pan` p95 `1.09 ms`; PASS on `great-noon-walk` `0.98 ms`).
- Per-pass percentile sums (`gpu.sky + gpu.terrain + gpu.atmosphere + gpu.tonemap`) are `4.4–5.9 ms` (sum of p50s) and `8.5–11.6 ms` (sum of p95s); these are sums of separate pass percentiles rather than whole-frame GPU percentiles, and `render.frame` measures CPU work rather than presentation intervals (see #267), so end-to-end 60 fps frame intervals remain unconfirmed.
- All 10 `benchShot=1` screenshots show the walking-skeleton top hint and `#skeleton-status` pill because `apps/web/src/bench/entry.ts:71–75` injects `no-ui-onboarding-and-privacy` (re-enabling the skeleton chrome via `wire.ts:69–75`; tracked in #275).
- Per `[claude m1-integration]`'s instructions on #114, failing budgets and visual/HUD discrepancies are reported accurately in `demos/m1-stand-on-the-ring/results.md` without fixing them in this PR.
