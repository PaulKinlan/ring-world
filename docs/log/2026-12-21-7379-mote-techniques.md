# Mote technique transfer audit (#7379)

[fleet architect] Scope: docs-only inspection of pinned upstream source and Arcward `origin/main`; no renderer, dependency, or gate changes. The report is in `docs/reviews/2026-12-21-mote-technique-transfer.md`.

## Inspection and result

Fetched `origin/main` at fce098c5a; verified `/tmp/mote7350` at pinned upstream c0f0807ae263a54abff1e5b329e09b172d4ab2b6. Read #7350 and its report; inspected mote `src/shaders/{emit,show,choose,forest,stones,marbles,splat,shade}.wgsl`, `src/{world/ground,gpu/frame}.ts` against current Arcward terrain, editable density, trees, ground cover and budget source. Used source reads/searches only: no experiment, screenshot or performance benchmark in this session.

Findings: Arcward already has GPU-indirect tree/ground-cover draws, impostors, cached tile/clipmap materials, bounded edit uploads and memory pools; there is no evidence a global mote port is better. Upstream has no editable-world pipeline. #7378 already owns the only justified equal-input, bounded edit comparison; #5376 covers performance baseline infrastructure. At Paul's request, after initial review filed eight non-duplicate, separately scoped conditional idea issues #7381–#7388, each linking #7379 with expected benefit, effort, evidence, test gate and fallback. Report separates measured/source facts from hypothetical opportunities and states explicit visual, budget, hardware and mobile gates.

Left unfinished: mote did not draw a frame in #7350's headless environment; physical-GPU comparative timings and images are still absent. #7378's implementer must resolve the GPU gate before making a renderer decision. No source code, production renderer, or dependencies changed here.
