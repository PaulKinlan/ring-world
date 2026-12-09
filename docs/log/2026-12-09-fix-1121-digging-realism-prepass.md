# 2026-12-09 — Fix #1121: digging triplanar rock/strata micro-normal relief, machined scrith bevels & hoisted `vsPrepass` `prevClip`

Tool / model: `antigravity gemini-4-neon` (`@water-border` swarm worker).

## What I did

- **`packages/render/src/digging/digging.wgsl`:**
  1. Replaced the periodic two-wave `fastSin` egg-carton plaid (`digPlaneGrain`) with 64-periodic polynomial-hash value noise + exact analytic derivatives (`digHash11`, `digNoise1Grad`, `digHash21`, `digNoise2Grad`) using integer-scaled Pythagorean rotations (`0.5`, `(0.75, ±1.0)`, `(3.0, ±1.5)`) so all octaves tile seamlessly across the `256 m` `worldMod` / great-ring `s = 0` wrap seam.
  2. Added tight `pow-4` triplanar micro-normal relief + warped 1D sedimentary rock strata ledges + bedding-joint crevice AO (`cavityAo`) + warm/cool mineral tinting on vertical carved cliff/tunnel walls, with distance-faded octaves (`oct1Fade` over `24..68 m`, dominant-axis `microFade` over `14..44 m`) to prevent distant shimmer and keep GPU cost low.
  3. Upgraded exposed unbreakable foundation datum (`digFoundationDetail`) to `fwidth`-anti-aliased `4 m` recessed structural plate grooves + `1 m` inspection seams + analytic bevel catchlight normals + brushed dark-scrith alloy micro-grain (`fwXY` evaluated strictly in uniform control flow).
  4. Added shared `computeDigVert` + `@invariant @builtin(position)` + dedicated `@vertex fn vsPrepass` hoisting `prevClip = frame.prevViewProj * vec4(camRelPos, 1.0)` out of `fsPrepass`, simplified prepass roughness lookup, and gated `ambientAt` on `distM < 240.0` (exact beyond GTAO `fadeEndM = 220 m`).
- **`packages/render/src/digging/pass.ts`:** Wired `#prepassPipeline` to `entryPoint: 'vsPrepass'`.
- **`packages/render/src/digging/pass.test.ts`:** Added `#1121` shader contract regression assertions (`vsPrepass`, `@invariant`, `digNoise2Grad`, `digFoundationDetail`, absence of `fastSin` plaid).

## Checks & Apple Metal 3 measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck` & `lint` (`351` files, `0` issues): **PASS**
- `@arcward/render` Node Vitest `src/digging/`: **3/3 files, 21/21 tests PASS**
- `@arcward/render` Chromium WebGPU `src/digging/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (exact `diffOver1 === 0` prepass/lit depth-equal parity, exact `s = 0` great-ring seam parity at `9.6e11 m`, 64-chunk warm CPU `0.125 ms`)
- Real Apple Metal 3 hardware GPU check (`node tools/bench/gpu-checks/m2-digging-mesh.ts --headless --seconds=2.0`, 64 resident carved chunks, `0` WebGPU/console/page errors):
  - **laptop (`1920×1080 low`, 61 chunks):** `gpu.digging` **`0.314 ms` p50 / `0.426 ms` p95** vs `0.80 ms` budget (**PASS**, `1.88×` headroom)
  - **hero (`2560×1440 high`, 61 chunks):** `gpu.digging` **`0.520 ms` p50 / `0.618 ms` p95** vs `1.20 ms` budget (**PASS**, `1.94×` headroom)
  - `render.encode` p50 `0.080–0.082 ms`, `remesh` p50 `0.107 ms`.
