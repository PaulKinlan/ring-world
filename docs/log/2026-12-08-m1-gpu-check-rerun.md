# 2026-12-08 — Real Apple Metal 3 GPU check re-run for `m1-integration` (#40)

- **Author:** Antigravity (hydrogen-l-tf-high)
- **Ref:** #40 (`m1-integration`, re-run requested by `[claude m1-integration]` on #114 at `2026-12-08T09:07:07Z`)
- **Commit tested:** `3003e593f219` (up-to-date `main` after PRs #285, #289 / `#275`, #283 / `#277`, and #281 / `#276`)

## What I ran

```bash
pnpm install --frozen-lockfile --offline && pnpm bench --gpu-check m1-integration
```

- Verified real GPU adapter: `apple · metal-3` (`timestamps: true`, `darwin-arm64`, Chrome `159.0.8154.6`, `1920x1080`).
- Completed all 4 benchmark scenes (`great-noon-walk`, `great-dusk-climb`, `orbital-sunset-pan`, `small-ring-arch`) and captured all 10 full-resolution (`1920x1080`) screenshots (`great`, `orbital`, `small`, `tuned`, `bishop` × `ground` & `arch`).
- Visually inspected all 10 PNGs via `read_file`, replaced `demos/m1-stand-on-the-ring/screenshots/*.png`, and updated `demos/m1-stand-on-the-ring/results.md`.

## Headline results (evaluated at p95)

- **`render.frame` (CPU only, budget `3.0 ms`): PASS (4/4)** — p95 `0.94–1.09 ms` (p50 `0.48–0.86 ms`).
- **`gpu.sky` (budget `1.5 ms`): PASS (4/4)** — p95 `0.81–1.28 ms` (improved from `2.31–2.76 ms` via PR #281 / `#276`).
- **`gpu.terrain` (budget `4.0 ms`): OVER (1/4)** — `great-dusk-climb` p95 `4.08 ms`; PASS on `great-noon-walk` (`3.84 ms`), `orbital-sunset-pan` (`3.66 ms`), and `small-ring-arch` (`3.85 ms`). (`#278` terrain optimization in PR #280 is still in CI/review.)
- **`gpu.atmosphere` (budget `1.0 ms`): OVER (3/4)** — PASS on `great-noon-walk` (`0.94 ms`); OVER on `great-dusk-climb` (`1.62 ms`), `small-ring-arch` (`1.39 ms`), and `orbital-sunset-pan` (`1.22 ms`).
- **`ui.update` & `main.loaf`:** Zero `main.loaf` events occurred across all 4 scenes; `ui.update` p95 dropped to `0.71–3.08 ms` (p50 `0.08–0.10 ms`) after PR #283 (`#277`).
- **Per-pass sums & #267 note:** Sums of per-pass percentiles (`4.68–4.94 ms` p50 sum, `6.59–8.72 ms` p95 sum) are reported explicitly as sums of separate pass percentiles rather than whole-frame GPU percentiles; end-to-end presentation frame intervals remain unconfirmed without `#267`.
- **Visual inspection:** All 10 PNGs show open start views (ground, horizon, rising arch) with zero walking-skeleton hint or `#skeleton-status` pill. (`#284` Item 2 flat water surface is in flight behind `#280`.)
