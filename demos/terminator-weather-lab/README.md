# Ringworld Shadow-Square Terminator Weather WAT/WASM Lab

## Question Answered

> How fast can a zero-import, `<= 4,096 B` hand-written WAT/WASM kernel evaluate a Ringworld shadow-square penumbra thermal-drop & terminator storm-shear wave across thousands of longitudinal belt cells with exact IEEE-754 parity against pure TypeScript, and how do terminator temperature drops and storm shear vary across Great, Small, and Bishop rings?

## How to Run

- **Interactive Viewer:** Start Vite (`pnpm dev`) and open `/demos/terminator-weather-lab/`.
- **Automated Verification (`@arcward/detmath` + `@arcward/perfkit` + `terminator.wasm`):**
  ```sh
  pnpm exec vitest run --dir demos/terminator-weather-lab physics.test.ts
  ```
- **Recompile WASM from WAT source:**
  ```sh
  wat2wasm demos/terminator-weather-lab/terminator.wat -o demos/terminator-weather-lab/terminator.wasm
  ```

## What We Learned (Measured Numbers)

- **WASM Binary Budget:** `demos/terminator-weather-lab/terminator.wasm` is **`537 B`** (`<= 4,096 B` budget, zero imports, bounded `[2, 1024]` linear memory pages = `128 KiB`..`64 MiB`, `Buffer.compare === 0` against `TERMINATOR_WASM_B64` in `wasm.ts`).
- **WASM-vs-TS Parity (`512` belt samples):** **`maxDiff = 0.00e+0`** across all three ring classes (well below `1e-5` budget).
- **WASM-vs-TS Throughput (`4,096` cells via `@arcward/perfkit` `measureBudget`):**
  - `stepTerminatorFieldWasm`: **`0.0892 ms`** (`factor=1.00`)
  - `stepTerminatorFieldTs`: **`0.1037 ms`** (**`1.16x` speedup**)
- **Ringworld Terminator Thermal-Drop & Storm-Shear (`20` squares, `0.35` thermal inertia, `dayFrac = 0.25`):**
  - **Great Ring (`1,224.92 km/s`):** `ΔT = 22.61 °C`, peak storm shear = **`341.88 m/s`**
  - **Small Ring (`7.00 km/s`):** `ΔT = 22.61 °C`, peak storm shear = **`432.58 m/s`**
  - **Bishop Ring (`3.13 km/s`):** `ΔT = 22.61 °C`, peak storm shear = **`509.33 m/s`**
