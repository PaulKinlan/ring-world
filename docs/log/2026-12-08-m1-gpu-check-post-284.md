# 2026-12-08 — Post-`#284` real Apple Metal 3 GPU check for `m1-integration` (#40)

- **Author:** Antigravity (`hydrogen-l-tf-high`)
- **Ref:** #40 (`m1-integration`)
- **Commit tested:** `4378cf80beb8` (up-to-date `main` after PR #280 `#278`, PR #293/#294/#299 closing `#284`, and PR #298 `Refs #295`)

## What I ran

```bash
pnpm install --frozen-lockfile --offline && pnpm bench --gpu-check m1-integration
```

- Verified real GPU adapter: `apple · metal-3` (`timestamps: true`, `darwin-arm64`, Chrome `159.0.8154.6`, `1920x1080`).
- Ran all 4 benchmark scenes (`great-noon-walk`, `great-dusk-climb`, `orbital-sunset-pan`, `small-ring-arch`) and captured all 10 full-resolution (`1920x1080`) screenshots (`great`, `orbital`, `small`, `tuned`, `bishop` × `ground` & `arch`).
- Visually inspected all 10 PNGs via `read_file`, replaced `demos/m1-stand-on-the-ring/screenshots/*.png`, and updated `demos/m1-stand-on-the-ring/results.md` (without editing `demos/m1-stand-on-the-ring/README.md`).

## Headline results (evaluated at p95)

- **`gpu.terrain` (budget `4.0 ms`): PASS (4/4)** — p95 `1.95–2.77 ms` (p50 `0.20–1.51 ms`), down cleanly inside budget after `#280` + `#299`.
- **`gpu.sky` (budget `1.5 ms`): OVER (1/4)** — PASS on `great-noon-walk` (`1.02 ms`), `great-dusk-climb` (`1.44 ms`), `small-ring-arch` (`1.50 ms`); `orbital-sunset-pan` at `1.58 ms` (p50 `0.85 ms`).
- **`render.frame` (CPU only, budget `3.0 ms`): OVER (1/4)** — PASS on `great-noon-walk` (`1.39 ms`), `great-dusk-climb` (`1.09 ms`), `orbital-sunset-pan` (`1.15 ms`); `small-ring-arch` at `3.48 ms` (p50 `1.32 ms`).
- **`gpu.atmosphere` (budget `1.0 ms`): OVER (4/4)** at native `1920x1080` (`1.28–1.74 ms` p95; p50 `0.70–1.43 ms`) — matches `#295` / PR #298 (`rgba16float` Metal 3 TBDR bandwidth floor + DVFS low-power GPU clock post-`#280`; `1280x720` already passes at `0.64–0.75 ms` p95).
- **Per-pass sums & #267:** Separate per-pass percentile sums (`3.05–5.36 ms` p50 sum, `5.77–7.96 ms` p95 sum) are labelled strictly as sums of pass percentiles, not whole-frame GPU percentiles; end-to-end 60 fps presentation intervals remain unconfirmed without `#267`.
- **Visual inspection:** All 10 PNGs clearly reflect `#284` fixes (mirror-flat `bishop-ground` water + crisp shorelines, sculpted sand dunes, feathered horizons, and high-contrast sunlit arches with real overview detail), zero skeleton HUD.
