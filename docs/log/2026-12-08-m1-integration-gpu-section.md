# 2026-12-08: m1-integration gets its "Needs a real GPU" section (planning thread, Claude)

- The m1-integration thread found that `pnpm bench --gpu-check m1-integration` refuses to
  run because the task file had no "Needs a real GPU" section. Added it (four benchmark
  scenes on the real page, full-resolution screenshots per preset) and added
  `tools/bench/gpu-checks/m1-integration.ts` to the task's `owns`. No scope change: step 2
  of the task already asked for this run.
