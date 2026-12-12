# Linux visual reference checks (#5340)

The three reported mean channel differences (134.36, 158.40, 130.89) match comparing the reference images with solid black. This points to missing frame presentation, not evidence that the Metal references need replacement. The original two-page CLI capture also stalled under load (420 s external limit).

With the setup-webgpu wrapper and one page, first-light showed terrain, sky and ring, and passed at 634/57600 changed pixels (1.10%). Match that configuration for Linux software runs requested with `ARCWARD_WEBGPU_SOFTWARE=1`: select SwiftShader for Vulkan presentation as well as WebGPU, default to one page and derive the suite budget from that concurrency. Fail rather than silently skip when the requested software presenter is unavailable. Include the software flag and Vulkan driver selection in the bench browser task's Turbo environment and cache key.

Reproduce with `ARCWARD_CHROMIUM=/usr/bin/google-chrome VK_DRIVER_FILES=/opt/google/chrome/vk_swiftshader_icd.json ARCWARD_WEBGPU_SOFTWARE=1 pnpm --filter @arcward/tool-bench run test:browser`. All four core comparisons, reference PNGs, per-frame budgets and pixel tolerances are unchanged.

On Linux Chrome, the affected check on `2b2f3230` ran all 16 browser tests in 62.39 s. SwiftShader changed 0.88% of first-light, 0.33% of from-the-ridge, 0.35% of into-the-star and 0.07% of long-dusk. Only a formatting check failed; formatted the thrown diagnostic before the final check.
