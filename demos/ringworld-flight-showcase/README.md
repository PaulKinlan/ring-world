# Ringworld & No Man’s Sky Flight Showcase Launcher

## Question Answered

> Can a single self-contained `@arcward/address` launcher cleanly compose and deep-link Larry Niven Ringworld orbital megastructures, closed O’Neill Option B habitats, Fist-of-God spire worlds, and No Man’s Sky supersonic/starship flight spectacles (`?flags=ringworld-flight`, `?flags=sky-riders,craft-sonic-cone`, `?flags=warp-streaks,rim-spires,space-tethers`, `?flags=shadow-squares`, `?flags=boost-overdrive,starship-docks`) across both production (`https://arcward.app`) and local dev (`http://localhost:5173`) with zero bare-`/` overhead when unused?

## How to Run

- **Interactive Launcher UI:** Start Vite (`pnpm dev`) and open `/demos/ringworld-flight-showcase/`, choose **Production (`arcward.app`)** or **Local Dev (`localhost:5173`)**, optionally toggle `+fly`, `+craft`, `+models`, or `+flag-hub`, and click **Launch Showcase** or **Copy URL** on any preset card.
- **Canonical URL & Accessibility Verification:**
  ```sh
  pnpm exec vitest run --dir demos/ringworld-flight-showcase presets.test.ts
  ```

## Answer & Canonical Showcase Matrix

**Yes.** All 7 showcase presets format through `@arcward/address`'s `formatAddress()` and round-trip losslessly through `parseAddress()` with zero hand-built query strings:

| Preset Card | Generator / Class | Canonical Flags | Production Link |
| --- | --- | --- | --- |
| **Full Ringworld Flight Bundle** | `great` (`ring-v1`) | `ringworld-flight` | [`?flags=ringworld-flight`](https://arcward.app/r/amber-hollow?t=0.38&look=0,16&alt=220&class=great&flags=ringworld-flight) |
| **Sky Riders + Mach Sonic Cone** | `tuned` (`ring-v1`) | `craft-sonic-cone,sky-riders` | [`?flags=craft-sonic-cone,sky-riders`](https://arcward.app/r/amber-hollow?t=0.4&look=12,10&alt=180&class=tuned&flags=craft-sonic-cone,sky-riders) |
| **Warp Streaks, Rim Spires & Space Tethers** | `great` (`ring-v1`) | `rim-spires,space-tethers,warp-streaks` | [`?flags=rim-spires,space-tethers,warp-streaks`](https://arcward.app/r/velvet-ridge?t=0.36&look=0,26&alt=320&class=great&flags=rim-spires,space-tethers,warp-streaks) |
| **Orbiting Shadow-Square Eclipse Curtain** | `great` (`light=squares`) | `shadow-squares` | [`?flags=shadow-squares`](https://arcward.app/r/amber-hollow?t=0.49&look=0,42&alt=120&class=great&light=squares&flags=shadow-squares) |
| **Boost Overdrive & Starship Docks** | `tuned` (`ring-v1`) | `boost-overdrive,starship-docks` | [`?flags=boost-overdrive,starship-docks`](https://arcward.app/r/jade-reach?t=0.39&look=0,8&alt=140&class=tuned&flags=boost-overdrive,starship-docks) |
| **O’Neill Island Three (Option B 3+3)** | `bishop` (`oneill-banded-v1`) | `cylinder-cityglow,habitat-telemetry,oneill-cylinder,ringworld-flight` | [`?gen=oneill-banded-v1`](https://arcward.app/r/island-three-banded?t=0.42&look=0,22&alt=280&gen=oneill-banded-v1&class=bishop&radius=3.26&width=32&light=artificial&g=1&ocean=0.25&flags=cylinder-cityglow,habitat-telemetry,oneill-cylinder,ringworld-flight) |
| **Fist-of-God Crater Spire Soaring** | `great` (`fist-of-god-v1`) | `ringworld-flight,soaring-hud` | [`?gen=fist-of-god-v1`](https://arcward.app/r/fist-of-god-spire?t=0.38&look=0,14&alt=420&gen=fist-of-god-v1&class=great&flags=ringworld-flight,soaring-hud) |
