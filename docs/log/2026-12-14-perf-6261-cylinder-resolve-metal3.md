# Session Log — 2026-12-14: Live Apple Metal 3 SIMD32 Validation & Fix for Closed-Cylinder `resolve + post` (#6261)

- **Issue:** `#6261` (`perf(render): resolve+post nearly doubles on closed cylinders vs open ring, missing 0.70/0.60 ms budget (#5945)`)
- **Branch:** `antigravity/perf-6261-cylinder-resolve-metal3`
- **Upstream context:** `#6265` (`0e59bc828`), `#6264`, and `#6267` landed on `main`; running live Apple Metal 3 (`f16=true`, SIMD32 subgroup size `32`) hardware matrix across `#5945` open/banded/deep laptop/hero scenes to verify `gpu.resolve + gpu.post` vs `0.70 / 0.60 ms` and fix any remaining bottleneck.
