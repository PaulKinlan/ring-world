# Visual reference views (`tools/bench/visual`)

Seven fixed reference scenes (`tools/bench/scenes/ref-*.ts`) capture the visual state of the
ring renderer for before/after comparison across render changes (`docs/design/33-visual-target.md`):

- `ref-first-light` — open edge, star low behind the camera, the arch rising out of the haze ahead.
- `ref-into-the-star` — the same place turned round, backlit hills, star low ahead.
- `ref-high-day` — noon on open downs, cumulus decks and cloud shadows crossing the land.
- `ref-long-dusk` — the land in dusk shadow while the arch overhead remains lit.
- `ref-from-the-ridge` — ~1 km up overlooking a valley/lake and distant ridges fading with distance.
- `ref-under-the-plate` — great ring, the shadow-plate dusk edge moving across the land.
- `ref-into-the-ground` — valley approach facing a steep rocky wall with digging active.

At 320×180 on a hardware adapter (including Apple Metal), the runner samples after terrain
readiness at 300 ms intervals for `ref-under-the-plate` (three consecutive frames) and
1000 ms intervals for `ref-high-day` (four consecutive frames spanning the slow
3 s exposure time constant, so slow drift is visible across the window, #6842).
High day observes all ten samples even
when an earlier window is quiet (#6730, #6774). If a window ending at sample 7–9
converged but then changed, up to three more samples can confirm the new image.
Every pair within the window must
change at most 2% of pixels by more than 16/channel and have mean
RGB change ≤2. Comparing the first and last frames catches cumulative drift (#6441).
It compares or saves the last unmodified screenshot, never choosing by baseline similarity.
Ten samples without convergence fail capture (#6373).

## Commands

On Linux, software captures default to one page even when Chromium selects SwiftShader automatically, so concurrent shader compilation does not starve the first frame. Set `ARCWARD_WEBGPU_SOFTWARE=1` and point `VK_DRIVER_FILES` at Chrome's `vk_swiftshader_icd.json` to explicitly request SwiftShader. The CLI and browser test then require a presenting SwiftShader adapter before capture. Every capture (in both compare and `--update` modes) also rejects solid single-colour compositor frames (such as solid black frames caused by a Dawn/Viz Vulkan driver mismatch, `#5340` / `#5355`) before comparing or writing baselines. The CLI still compares all requested views without the test suite's cross-driver skips.

Run low-resolution (320x180) headless comparison against `baselines/software/`:

```bash
node tools/bench/visual/cli.ts
```

Run full-resolution (1920x1080) real-GPU comparison against `baselines/hardware/` (uses silent headless Metal on macOS):

```bash
node tools/bench/visual/cli.ts --hardware
```

Output is written to `.logs/bench/visual/<mode>/index.html` (side-by-side **Before**, **After**, and **Pixel Diff** panels) plus `.logs/bench/visual/<mode>/report.json`.

## Updating baselines intentionally

Only regenerate baselines when an intentional visual change lands and you have inspected the rendered images:

```bash
node tools/bench/visual/cli.ts --update
node tools/bench/visual/cli.ts --hardware --update
```

`--update` records capturing adapter provenance in `baselines/manifest.json`. In default `software` mode, `--update` refuses to overwrite `baselines/software/` if the browser resolves a hardware WebGPU adapter (for example Apple Metal 3 on macOS, where Vulkan/SwiftShader breaks worker WebGPU per `#141`). Pass `--allow-hardware-baseline` only when intentionally bootstrapping low-resolution baselines on a host without software WebGPU. Both Linux CI (`google · swiftshader` via `.github/actions/setup-webgpu`, `#333`) and macOS (`apple · metal-3`) used to run and pass the committed `320x180` baselines live; GitHub Actions was removed on 2026-12-10 (decision `2026-12-10-agents-run-the-check`), so the comparisons now run locally and through `pnpm check` when bench files change. If `manifest.json` marks `software.isSoftwareAdapter: true`, Vitest (`skipIfNoWebGpu`) skips cross-driver comparison on hardware adapters (use `--hardware` for full-resolution local Metal checks).
