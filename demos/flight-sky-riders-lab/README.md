# Craft Flight Overdrive & Ringworld Sky-Riders Interactive Lab

## Question Answered

> How do No Man's Sky-style **Boost Overdrive** (Mach `0.0..2.2` sonic cone + shock diamonds, `1x..8x` boost-gate chains, thermal slingshots, overheat vents, Barrel-Roll Evade, Split-S Reversal) and **Larry Niven Ringworld Feline Sky-Rider V-Formation Patrols** feel together across **Great Ring**, **Bishop Ring Shadow-Square Eclipse**, and **Island Three Option B Banded Cylinder** habitats?

## How to Run

- **Interactive UI:** Start the Vite dev server (`pnpm dev` or serve `demos/flight-sky-riders-lab/index.html` with Vite) and open `/demos/flight-sky-riders-lab/`.
- **Automated Verification (`@arcward/perfkit`):**
  ```sh
  pnpm exec vitest run --dir demos/flight-sky-riders-lab sim.test.ts
  ```

## Controls & Presets

- **Keyboard:** `Space` Boost Overdrive (hold) · `Q` / `E` Barrel-Roll Evade · `R` Split-S Reversal · `V` Thermal Vent · `1..4` Switch Presets.
- **Presets:** `Orbital Dawn Escort`, `Supersonic Mach Run`, `Shadow-Square Eclipse`, `O'Neill Banded Cylinder`.
- **Accessibility:** Interactive `Calm / Reduced Motion` toggle (honors `prefers-reduced-motion: reduce`), `@media (forced-colors: active)`, and WCAG AA palette contrast (`>= 4.5:1` across all token pairs).

## What We Learned (Measured Numbers)

- **Supersonic Envelope:** Boost Overdrive climbs cleanly to **`Mach 1.80..2.20`** with a live Prandtl-Glauert shock cone and up to **`7` shock-diamond exhaust nodes**, saturating into an overheat vent cooldown under sustained burn while manual vent (`V`) or thermal updrafts recover headroom smoothly.
- **Patrol & Escort Coupling:** Closing inside `420 m` triggers feline sky-rider wing-rock greetings (`wingRockDeg` suppressed to exact `0` in `reducedMotion`), transitioning inside `240 m` into adaptive flanking escort that preserves Option B O'Neill cylinder land-strip boundaries (`isOneillWindowBand === false`).
- **Rule-9 CPU Budget:** `stepFlightSim` measured **`1.0081 ms`** (`normalisedMs`, `factor = 1.00`, `< 15.0 ms` Rule-9 `10x` CI cap across `1,000` supersonic ticks, `5/5` tests passing in `Vitest`).
