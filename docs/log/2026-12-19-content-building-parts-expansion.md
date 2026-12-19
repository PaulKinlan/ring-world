# Building catalogue expansion (#7188)

Fleet implementer. Following #7296, gated hand choices on resolved `building`, `sidekick` and `sidekick-build`, not the save reader. The original five IDs and order stay fixed. The picker cycles Original, Verdigris and Red sandstone. The optional material index survives sim replay, snapshots, web storage, moves, ghosts and worker transfer. The shared wire vocabulary is unchanged: no operation for a kind or finish it cannot represent. New parts do not count as sealed shelters or respawn anchors. Audio captions for the new kinds need #7301; flag registration belongs to #7205.

The first check caught the panel source cap and #7249: `sidekick-build` cannot be read as an unregistered URL switch. Extracted `palette.ts` and used the page registry (`allFlags` / `flagsOn`) with an injected registration in bridge tests. A negative test covers the empty registry. Until #7205 registers the flag, the deployed picker deliberately remains at five; the expanded models can be viewed in the render workbench now.

The two mesh builders now share authored prism data. Arch wedges and ramp normals are transformed once in the static mesh. The SIMD kernel still fits eight pages (3,464 bytes compiled); material bits select a tint, not another draw bucket. Only lamps join the existing beacon emission path. No extra pass or change to the 64-byte GPU instance.

## Visual check

Chromium SwiftShader, high quality, `BuildingPass` and the WebGPU test backdrop. Each tile is a `captureFrame` at 192×180 with camera `(100, 0, 2.55)`, pitch −0.32, part at `(104, 0, 0)`, yaw 1.19 (−0.72 to see the stair and ramp approaches). The first capture uses only the original five; the second appends the new kinds with alternating finishes. Labels added outside the render.

![Original five choices](2026-12-19-content-building-parts-expansion/original.webp)

![Expanded catalogue in ID order](2026-12-19-content-building-parts-expansion/expanded.webp)

## Verification

- Red first: the new sim test expected 20 entries and found five. Building suites: sim 18, render Node 38, UI Node 4, web including shared tools 46, hamlet fixture 5 passed. The intentional lamp shader change required new f32/f16 parity hashes.
- Local render workbench `building.html?preset=512&play=0`: low quality, 512/512 visible, 20 coalesced draws, zero errors.
- `packages/render/src/building/pass.browser.test.ts`: 5 passed. At 512 parts `render.frame` CPU 0.2400 ms raw / 0.1635 ms normalized, 20 draws. Software timestamps only (three samples): 512 at 320×180 p50/p95 6.2508/71.1932 ms, 1,024 at 640×360 13.8761/13.8808 ms. No hardware adapter here; full-resolution laptop and hero captures and timings remain `needs-gpu-check`.
