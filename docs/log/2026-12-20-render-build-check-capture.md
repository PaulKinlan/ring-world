# Build capture contract handoff (#7197)

Fleet render implementer resumed #7247 after #7347. Replaced the temporary phase union with a projection of core BuildJob and derived part bounds from SidekickBuildCaptureRequest. The seam test now feeds the handler the worker request's typed job and parts. Dispatch (#7291) and trusted page inputs (#7292) remain separate, so the page cannot yet invoke this handler.

`pnpm --filter @arcward/render test sidekick-capture-build` passed three Node tests and one Chromium test. Software WebGPU synchronous draw plus WebP dispatch measured 1.44/1.16 ms low and 1.47/1.83 ms high (under 4 ms per capture). Elapsed including async waits was 6.19/5.87 ms and 16.21/12.36 ms respectively. Hardware timing still needs a real GPU.
