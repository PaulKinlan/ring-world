# 2026-12-10: real GPU check — MacBook Retina `1440x900 @ DPR 2` Pixel Cap (`#4575` / `#4578`)

- **Commit:** `eb6e832d9d8f`
- **Adapter:** apple · metal-3
- **GPU timestamp queries:** supported
- **Platform:** `darwin-arm64` · **Chrome:** `159.0.8154.6`
- **Viewport:** `1440x900` CSS @ `deviceScaleFactor: 2` (`2880x1800` backing canvas, dynres ON)
- **JSON summary:** `2026-12-10-perf-4575-macbook-retina-pixel-cap.json`

> **Host caveat (`needs-gpu-check`):** These measurements were captured on our fast Apple Metal 3 dev Mac (`darwin-arm64`). A run on a base M1 / M2 MacBook Air (8 GB unified memory) still remains `needs-gpu-check` before closing `#4575` GPU verification.

## Default (`capPixels: true`) vs `?flags=no-internal-pixel-cap` (`capPixels: false`)

| Scene | Tier | Capped Internal Size | Capped `gpu.*` Sum p50 / p95 | Capped `render.interval` p50 / p95 | Uncapped Internal Size | Uncapped `gpu.*` Sum p50 / p95 | Uncapped `render.interval` p50 / p95 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `macbook-great-bare-low` | `low` | 2880x1800 -> 1367x854 (cap=true) | 4.29 ms / 9.13 ms | 16.67 ms / 16.67 ms | 2880x1800 -> 1620x1013 (cap=false) | 4.77 ms / 10.11 ms | 17.22 ms / 17.83 ms |
| `macbook-great-bare-high` | `high` | 2160x1350 -> 2429x1518 (cap=true) | 6.37 ms / 8.95 ms | 17.22 ms / 17.86 ms | 2160x1350 -> 2880x1800 (cap=false) | 7.43 ms / 12.68 ms | 16.67 ms / 17.85 ms |
| `macbook-coastal-low` | `low` | 2880x1800 -> 1367x854 (cap=true) | 5.80 ms / 12.54 ms | 16.67 ms / 17.86 ms | 2880x1800 -> 1620x1013 (cap=false) | 6.01 ms / 8.84 ms | 16.67 ms / 17.83 ms |
| `macbook-coastal-high` | `high` | 2160x1350 -> 2429x1518 (cap=true) | 8.41 ms / 12.72 ms | 16.67 ms / 17.85 ms | 2160x1350 -> 2880x1800 (cap=false) | 10.02 ms / 13.11 ms | 17.22 ms / 17.87 ms |
| `macbook-into-the-ground-low` | `low` | 2880x1800 -> 1093x684 (cap=true) | 7.89 ms / 14.76 ms | 16.67 ms / 16.67 ms | 2880x1800 -> 1620x1013 (cap=false) | 7.58 ms / 9.86 ms | 16.67 ms / 17.83 ms |
| `macbook-into-the-ground-high` | `high` | 2160x1350 -> 2429x1518 (cap=true) | 9.57 ms / 13.91 ms | 16.67 ms / 17.85 ms | 2160x1350 -> 2880x1800 (cap=false) | 10.66 ms / 14.30 ms | 16.67 ms / 34.02 ms |

### Formatted `tools/bench` Table (Capped Default)

```text
Arcward Bench (eb6e832d9d8f · antigravity/feat-4575-macbook-retina-bench-and-perf-report · hardware · Chrome 159.0.8154.6)

Scene: macbook-great-bare-low-capped (low, 6s, first-frame 1448 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   50.15   50.15   50.15   50.15
  thread  render.frame         600    1.00    1.95    3.14   13.74
  thread  render.interval      599   16.67   16.67   16.67   16.67
  thread  sim.tick             600    0.11    0.32    1.29   11.46
  thread  ui.update             20    0.11    0.98    0.98    0.98
  pass    gpu.ambient          123    0.00    0.00    0.00    0.00
  pass    gpu.atmo-hifi-apply   123    0.00    0.05    0.17    0.17
  pass    gpu.atmosphere-hifi   123    0.03    0.09    0.10    0.10
  pass    gpu.building         123    0.00    0.00    0.00    0.00
  pass    gpu.clouds           123    0.24    0.58    0.70    0.70
  pass    gpu.contact-shadows   123    0.00    0.00    0.00    0.00
  pass    gpu.craft            123    0.00    0.00    0.00    0.00
  pass    gpu.digging          123    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      123    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         123    0.00    0.05    0.67    0.67
  pass    gpu.horizon-skirt    123    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       123    0.00    0.00    0.00    0.00
  pass    gpu.post             123    0.37    0.68    1.42    1.42
  pass    gpu.prepass          123    0.65    1.21    1.21    1.21
  pass    gpu.reflections      123    0.00    0.00    0.00    0.00
  pass    gpu.resolve          123    0.82    2.10    2.49    2.57
  pass    gpu.scene-copy       123    0.00    0.00    0.00    0.00
  pass    gpu.shadows          123    0.00    0.05    0.05    0.05
  pass    gpu.sky-delighters   123    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         123    0.00    0.00    0.00    0.00
  pass    gpu.terrain          123    1.53    3.08    3.59    3.76
  pass    gpu.tonemap           27    0.34    0.47    0.52    0.52
  pass    gpu.trees            123    0.00    0.00    0.00    0.00
  pass    gpu.water            123    0.32    0.77    1.44    1.44
  pass    gpu.waterfalls       123    0.00    0.00    0.00    0.00
  pass    gpu.world-markings   123    0.00    0.00    0.00    0.00
  pass    render.encode        600    0.92    1.83    3.14   13.30
  pass    render.read          600    0.03    0.05    0.05    0.13
  pass    render.submit        600    0.03    0.05    0.05    0.06
  pass    render.uniforms      600    0.06    0.10    0.17    1.26
  render.interval p50/p95: 16.67/16.67 ms · gpu.* sum p50/p95: 4.29/9.13 ms · internal: 2880x1800 -> 1367x854 (out 2160x1350, cap=on)

Scene: macbook-great-bare-high-capped (high, 6s, first-frame 837 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   50.13   50.13   50.13   50.13
  thread  render.frame         651    1.60    2.93    5.22   17.89
  thread  render.interval      650   17.22   17.86   35.03   50.00
  thread  sim.tick             600    0.13    0.40    0.78   15.27
  thread  ui.update             22    0.13    0.92    0.92    0.92
  pass    gpu.ambient          155    0.09    0.18    0.47    0.48
  pass    gpu.atmo-hifi-apply   155    0.00    0.05    0.16    0.16
  pass    gpu.atmosphere-hifi   155    0.03    0.05    0.07    0.08
  pass    gpu.building         155    0.00    0.00    0.00    0.00
  pass    gpu.clouds           155    0.34    0.56    0.76    0.76
  pass    gpu.contact-shadows   155    0.09    0.17    0.44    0.47
  pass    gpu.craft            155    0.00    0.00    0.00    0.00
  pass    gpu.digging          155    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      155    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         155    0.00    0.00    0.00    0.00
  pass    gpu.horizon-skirt    155    0.00    0.05    0.48    0.48
  pass    gpu.micro-life       155    0.00    0.00    0.00    0.00
  pass    gpu.post             155    0.53    0.74    1.11    1.14
  pass    gpu.prepass          155    1.00    1.46    1.55    1.57
  pass    gpu.reflections      155    0.43    0.53    0.66    0.68
  pass    gpu.resolve          155    0.75    1.09    1.20    1.24
  pass    gpu.scene-copy       155    0.00    0.00    0.00    0.00
  pass    gpu.shadows          155    0.00    0.02    0.02    0.02
  pass    gpu.sky-delighters   155    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         155    0.00    0.00    0.00    0.00
  pass    gpu.terrain          155    2.16    2.64   12.26   12.87
  pass    gpu.tonemap            7    0.40    0.67    0.67    0.67
  pass    gpu.trees            155    0.00    0.00    0.00    0.00
  pass    gpu.water            155    0.55    0.72   33.47   33.47
  pass    gpu.waterfalls       155    0.00    0.00    0.00    0.00
  pass    gpu.world-markings   155    0.00    0.00    0.00    0.00
  pass    render.encode        651    1.54    2.82    5.22   17.41
  pass    render.read          651    0.02    0.05    0.05    0.13
  pass    render.submit        651    0.03    0.05    0.05    0.05
  pass    render.uniforms      651    0.06    0.11    0.35    1.22
  render.interval p50/p95: 17.22/17.86 ms · gpu.* sum p50/p95: 6.37/8.95 ms · internal: 2160x1350 -> 2429x1518 (out 2880x1800, cap=on)

Scene: macbook-coastal-low-capped (low, 6s, first-frame 741 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   54.65   54.65   54.65   54.65
  thread  render.frame         652    1.06    2.71    4.14   15.04
  thread  render.interval      651   16.67   17.86   33.34   33.34
  thread  sim.tick             600    0.30    1.59    1.90    9.89
  thread  ui.update             22    0.13    1.12    1.12    1.12
  pass    gpu.ambient          155    0.00    0.00    0.00    0.00
  pass    gpu.atmo-hifi-apply   155    0.00    0.05    0.07    0.07
  pass    gpu.atmosphere-hifi   155    0.03    0.13    0.45    0.46
  pass    gpu.building         155    0.00    0.00    0.00    0.00
  pass    gpu.clouds           155    0.16    0.36    0.65    0.66
  pass    gpu.contact-shadows   155    0.00    0.00    0.00    0.00
  pass    gpu.craft            155    0.00    0.00    0.00    0.00
  pass    gpu.digging          155    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      155    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         155    0.00    0.05    0.28    0.29
  pass    gpu.horizon-skirt    155    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       155    0.00    0.00    0.00    0.00
  pass    gpu.post             155    0.34    0.90    1.47    1.50
  pass    gpu.prepass          155    1.04    2.08    2.17    2.17
  pass    gpu.reflections      155    0.03    0.14    0.20    0.20
  pass    gpu.resolve          155    0.81    1.99    2.66    2.68
  pass    gpu.scene-copy       155    0.00    0.00    0.00    0.00
  pass    gpu.shadows          155    0.11    0.55    1.05    1.07
  pass    gpu.sky-delighters   155    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         155    0.00    0.00    0.00    0.00
  pass    gpu.terrain          155    2.56    4.71    5.06    5.14
  pass    gpu.tonemap            7    0.21    0.39    0.39    0.39
  pass    gpu.trees            155    0.00    0.00    0.00    0.00
  pass    gpu.water            155    0.51    1.15    3.35    3.38
  pass    gpu.waterfalls       155    0.00    0.04    0.04    0.04
  pass    gpu.world-markings   155    0.00    0.00    0.00    0.00
  pass    render.encode        652    0.98    2.62    4.14   14.57
  pass    render.read          652    0.03    0.05    0.05    0.12
  pass    render.submit        652    0.03    0.05    0.05    0.07
  pass    render.uniforms      652    0.06    0.11    0.19    1.14
  render.interval p50/p95: 16.67/17.86 ms · gpu.* sum p50/p95: 5.80/12.54 ms · internal: 2880x1800 -> 1367x854 (out 2160x1350, cap=on)

Scene: macbook-coastal-high-capped (high, 6s, first-frame 633 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  render.frame         591    1.78    4.38    6.08   17.00
  thread  render.interval      590   16.67   17.85   49.12   66.66
  thread  sim.tick             660    0.29    1.17    2.12    9.83
  thread  ui.update             22    0.14    1.00    1.00    1.00
  pass    gpu.ambient          140    0.29    0.62    0.71    0.71
  pass    gpu.atmo-hifi-apply   140    0.00    0.05    0.19    0.19
  pass    gpu.atmosphere-hifi   140    0.03    0.05    0.07    0.07
  pass    gpu.building         140    0.00    0.00    0.00    0.00
  pass    gpu.clouds           140    0.17    0.57    0.69    0.69
  pass    gpu.contact-shadows   140    0.58    0.86    0.90    0.90
  pass    gpu.craft            140    0.00    0.00    0.00    0.00
  pass    gpu.digging          140    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      140    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         140    0.00    0.05    1.05    1.05
  pass    gpu.horizon-skirt    140    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       140    0.00    0.00    0.00    0.00
  pass    gpu.post             140    0.49    0.55    0.66    0.66
  pass    gpu.prepass          140    1.71    1.97    2.02    2.02
  pass    gpu.reflections      140    0.19    0.50    0.61    0.61
  pass    gpu.resolve          140    0.78    1.04    1.09    1.09
  pass    gpu.scene-copy       140    0.00    0.00    0.00    0.00
  pass    gpu.shadows          140    0.13    0.30    0.35    0.37
  pass    gpu.sky-delighters   140    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         140    0.00    0.00    0.00    0.00
  pass    gpu.terrain          140    3.19    4.07    4.27    4.27
  pass    gpu.tonemap            7    0.40    1.35    1.35    1.35
  pass    gpu.trees            140    0.00    0.00    0.00    0.00
  pass    gpu.water            140    0.45    0.68    0.78    0.78
  pass    gpu.waterfalls       140    0.00    0.05    0.07    0.07
  pass    gpu.world-markings   140    0.00    0.00    0.00    0.00
  pass    render.encode        591    1.67    4.38    6.08   16.57
  pass    render.read          591    0.03    0.05    0.05    0.12
  pass    render.submit        591    0.03    0.05    0.06    0.20
  pass    render.uniforms      591    0.07    0.10    0.28    1.04
  render.interval p50/p95: 16.67/17.85 ms · gpu.* sum p50/p95: 8.41/12.72 ms · internal: 2160x1350 -> 2429x1518 (out 2880x1800, cap=on)

Scene: macbook-into-the-ground-low-capped (low, 6s, first-frame 1390 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   54.95   56.89   56.90   56.90
  thread  render.frame         659    1.09    2.94    4.33   14.76
  thread  render.interval      658   16.67   16.67   16.67   16.67
  thread  sim.tick             600    0.03    0.07    0.17    1.87
  thread  ui.update             22    0.10    1.03    1.03    1.03
  pass    gpu.ambient          157    0.00    0.00    0.00    0.00
  pass    gpu.atmo-hifi-apply   157    0.00    0.05    0.07    0.07
  pass    gpu.atmosphere-hifi   157    0.04    0.07    0.10    0.10
  pass    gpu.building         157    0.00    0.00    0.00    0.00
  pass    gpu.clouds           157    0.10    0.21    0.35    0.37
  pass    gpu.contact-shadows   157    0.00    0.00    0.00    0.00
  pass    gpu.craft            157    0.00    0.00    0.00    0.00
  pass    gpu.digging          157    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      157    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         157    0.00    0.00    0.00    0.00
  pass    gpu.horizon-skirt    157    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       157    0.00    0.00    0.00    0.00
  pass    gpu.post             157    0.40    0.80    1.34    1.39
  pass    gpu.prepass          157    1.01    1.89    1.95    1.96
  pass    gpu.reflections      157    0.00    0.00    0.00    0.00
  pass    gpu.resolve          157    1.34    2.27    2.33    2.33
  pass    gpu.scene-copy       157    0.00    0.00    0.00    0.00
  pass    gpu.shadows          157    0.30    0.64    0.97    1.02
  pass    gpu.sky-delighters   157    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         157    0.00    0.00    0.00    0.00
  pass    gpu.terrain          157    3.67    6.32    6.70    6.70
  pass    gpu.tonemap            7    0.33    1.04    1.04    1.04
  pass    gpu.trees            157    0.00    0.00    0.00    0.00
  pass    gpu.water            157    0.69    1.46    1.92    2.02
  pass    gpu.waterfalls       157    0.00    0.00    0.00    0.00
  pass    gpu.world-markings   157    0.00    0.00    0.00    0.00
  pass    render.encode        659    0.99    2.77    4.28   14.27
  pass    render.read          659    0.03    0.05    0.05    0.10
  pass    render.submit        659    0.03    0.04    0.04    0.04
  pass    render.uniforms      659    0.07    0.10    0.30    1.13
  render.interval p50/p95: 16.67/16.67 ms · gpu.* sum p50/p95: 7.89/14.76 ms · internal: 2880x1800 -> 1093x684 (out 2160x1350, cap=on)

Scene: macbook-into-the-ground-high-capped (high, 6s, first-frame 1002 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   50.85   52.41   52.41   52.41
  thread  render.frame         593    1.67    4.96    6.90   18.23
  thread  render.interval      592   16.67   17.85   35.06   50.00
  thread  sim.tick             600    0.04    0.10    0.32    2.90
  thread  ui.update             21    0.10    1.01    1.01    1.01
  pass    gpu.ambient          142    0.24    0.31    0.31    0.31
  pass    gpu.atmo-hifi-apply   142    0.00    0.05    0.38    0.40
  pass    gpu.atmosphere-hifi   142    0.03    0.05    0.48    0.48
  pass    gpu.building         142    0.00    0.00    0.00    0.00
  pass    gpu.clouds           142    0.09    0.35    1.43    1.50
  pass    gpu.contact-shadows   142    0.09    0.25    0.30    0.32
  pass    gpu.craft            142    0.00    0.00    0.00    0.00
  pass    gpu.digging          142    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      142    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         142    0.00    0.05    1.80    1.90
  pass    gpu.horizon-skirt    142    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       142    0.00    0.00    0.00    0.00
  pass    gpu.post             142    0.51    0.63    1.13    1.16
  pass    gpu.prepass          142    1.81    2.32    2.32    2.32
  pass    gpu.reflections      142    0.19    0.27    0.42    0.43
  pass    gpu.resolve          142    0.74    1.06    1.76    1.76
  pass    gpu.scene-copy       142    0.00    0.00    0.00    0.00
  pass    gpu.shadows          142    0.11    0.28    0.95    0.95
  pass    gpu.sky-delighters   142    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         142    0.00    0.00    0.00    0.00
  pass    gpu.terrain          142    4.72    6.32    7.21    7.28
  pass    gpu.tonemap            6    0.58    1.26    1.26    1.26
  pass    gpu.trees            142    0.00    0.00    0.00    0.00
  pass    gpu.water            142    0.48    0.71    0.75    0.75
  pass    gpu.waterfalls       142    0.00    0.00    0.00    0.00
  pass    gpu.world-markings   142    0.00    0.00    0.00    0.00
  pass    render.encode        593    1.57    4.94    6.58   17.77
  pass    render.read          593    0.03    0.05    0.05    0.12
  pass    render.submit        593    0.03    0.05    0.06    0.07
  pass    render.uniforms      593    0.07    0.11    0.41    1.16
  render.interval p50/p95: 16.67/17.85 ms · gpu.* sum p50/p95: 9.57/13.91 ms · internal: 2160x1350 -> 2429x1518 (out 2880x1800, cap=on)
```

### Formatted `tools/bench` Table (`?flags=no-internal-pixel-cap`)

```text
Arcward Bench (eb6e832d9d8f · antigravity/feat-4575-macbook-retina-bench-and-perf-report · hardware · Chrome 159.0.8154.6)

Scene: macbook-great-bare-low-uncapped (low, 6s, first-frame 1746 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   54.95   55.15   55.15   55.15
  thread  render.frame         657    1.09    2.05    3.67   14.94
  thread  render.interval      656   17.22   17.83   17.89   33.34
  thread  sim.tick             660    0.10    0.16    0.35   10.69
  thread  ui.update             21    0.13    1.05    1.09    1.09
  pass    gpu.ambient          157    0.00    0.00    0.00    0.00
  pass    gpu.atmo-hifi-apply   157    0.00    0.05    0.22    0.22
  pass    gpu.atmosphere-hifi   157    0.03    0.09    0.10    0.10
  pass    gpu.building         157    0.00    0.00    0.00    0.00
  pass    gpu.clouds           157    0.30    0.64    0.66    0.67
  pass    gpu.contact-shadows   157    0.00    0.00    0.00    0.00
  pass    gpu.craft            157    0.00    0.00    0.00    0.00
  pass    gpu.digging          157    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      157    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         157    0.00    0.05    0.90    0.92
  pass    gpu.horizon-skirt    157    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       157    0.00    0.00    0.00    0.00
  pass    gpu.post             157    0.38    0.64    1.30    1.38
  pass    gpu.prepass          157    0.63    1.46    2.27    2.27
  pass    gpu.reflections      157    0.00    0.00    0.00    0.00
  pass    gpu.resolve          157    0.83    2.04    2.52    2.55
  pass    gpu.scene-copy       157    0.00    0.00    0.00    0.00
  pass    gpu.shadows          157    0.02    0.05    0.05    0.05
  pass    gpu.sky-delighters   157    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         157    0.00    0.00    0.00    0.00
  pass    gpu.terrain          157    1.84    3.43    4.93    5.03
  pass    gpu.tonemap            7    0.33    0.73    0.75    0.75
  pass    gpu.trees            157    0.00    0.00    0.00    0.00
  pass    gpu.water            157    0.40    0.93    1.52    1.61
  pass    gpu.waterfalls       157    0.00    0.00    0.00    0.00
  pass    gpu.world-markings   157    0.00    0.00    0.00    0.00
  pass    render.encode        657    1.02    1.96    3.53   14.50
  pass    render.read          657    0.03    0.05    0.05    0.12
  pass    render.submit        657    0.03    0.05    0.05    0.05
  pass    render.uniforms      657    0.06    0.11    0.40    1.27
  render.interval p50/p95: 17.22/17.83 ms · gpu.* sum p50/p95: 4.77/10.11 ms · internal: 2880x1800 -> 1620x1013 (out 2160x1350, cap=off)

Scene: macbook-great-bare-high-uncapped (high, 6s, first-frame 569 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  render.frame         650    1.58    2.78    4.64   17.13
  thread  render.interval      649   16.67   17.85   50.35   66.67
  thread  sim.tick             660    0.10    0.16    0.31   10.16
  thread  ui.update             23    0.12    0.87    0.87    0.87
  pass    gpu.ambient          156    0.14    0.26    0.29    0.29
  pass    gpu.atmo-hifi-apply   156    0.00    0.05    0.56    0.57
  pass    gpu.atmosphere-hifi   156    0.04    0.09    0.52    0.55
  pass    gpu.building         156    0.00    0.00    0.00    0.00
  pass    gpu.clouds           156    0.43    0.87    2.65    2.73
  pass    gpu.contact-shadows   156    0.13    0.26    0.41    0.43
  pass    gpu.craft            156    0.00    0.00    0.00    0.00
  pass    gpu.digging          156    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      156    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         156    0.00    0.05    2.63    2.63
  pass    gpu.horizon-skirt    156    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       156    0.00    0.00    0.00    0.00
  pass    gpu.post             156    0.49    0.58    1.13    1.16
  pass    gpu.prepass          156    1.19    1.89    2.26    2.39
  pass    gpu.reflections      156    0.62    0.76    0.89    0.89
  pass    gpu.resolve          156    0.78    1.59    2.10    2.11
  pass    gpu.scene-copy       156    0.00    0.00    0.00    0.00
  pass    gpu.shadows          156    0.00    0.05    0.90    0.93
  pass    gpu.sky-delighters   156    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         156    0.00    0.00    0.00    0.00
  pass    gpu.terrain          156    2.58    4.35    4.48    4.60
  pass    gpu.tonemap            6    0.32    0.56    0.56    0.56
  pass    gpu.trees            156    0.00    0.00    0.00    0.00
  pass    gpu.water            156    0.72    1.31    1.44    1.47
  pass    gpu.waterfalls       156    0.00    0.00    0.00    0.00
  pass    gpu.world-markings   156    0.00    0.00    0.00    0.00
  pass    render.encode        650    1.51    2.72    4.34   16.73
  pass    render.read          650    0.03    0.05    0.05    0.11
  pass    render.submit        650    0.03    0.05    0.06    0.07
  pass    render.uniforms      650    0.05    0.10    0.17    1.25
  render.interval p50/p95: 16.67/17.85 ms · gpu.* sum p50/p95: 7.43/12.68 ms · internal: 2160x1350 -> 2880x1800 (out 2880x1800, cap=off)

Scene: macbook-coastal-low-uncapped (low, 6s, first-frame 575 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   54.56   54.56   54.56   54.56
  thread  render.frame         599    1.25    3.31    4.45   15.21
  thread  render.interval      598   16.67   17.83   17.89   33.33
  thread  sim.tick             660    0.43    1.44    1.80    8.96
  thread  ui.update             22    0.14    1.02    1.02    1.02
  pass    gpu.ambient          143    0.00    0.00    0.00    0.00
  pass    gpu.atmo-hifi-apply   143    0.00    0.05    0.22    0.22
  pass    gpu.atmosphere-hifi   143    0.03    0.06    0.08    0.09
  pass    gpu.building         143    0.00    0.00    0.00    0.00
  pass    gpu.clouds           143    0.18    0.32    1.13    1.13
  pass    gpu.contact-shadows   143    0.00    0.00    0.00    0.00
  pass    gpu.craft            143    0.00    0.00    0.00    0.00
  pass    gpu.digging          143    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      143    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         143    0.00    0.05    1.08    1.10
  pass    gpu.horizon-skirt    143    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       143    0.00    0.00    0.00    0.00
  pass    gpu.post             143    0.34    0.51    0.71    0.71
  pass    gpu.prepass          143    1.00    1.35    1.42    1.44
  pass    gpu.reflections      143    0.03    0.13    0.19    0.19
  pass    gpu.resolve          143    0.70    1.01    1.71    1.74
  pass    gpu.scene-copy       143    0.00    0.00    0.00    0.00
  pass    gpu.shadows          143    0.10    0.26    0.38    0.40
  pass    gpu.sky-delighters   143    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         143    0.00    0.00    0.00    0.00
  pass    gpu.terrain          143    2.79    3.61    3.88    4.08
  pass    gpu.tonemap            6    0.33    0.56    0.56    0.56
  pass    gpu.trees            143    0.00    0.00    0.00    0.00
  pass    gpu.water            143    0.51    0.88    1.04    1.04
  pass    gpu.waterfalls       143    0.00    0.05    0.07    0.07
  pass    gpu.world-markings   143    0.00    0.00    0.00    0.00
  pass    render.encode        599    1.16    3.21    4.45   14.82
  pass    render.read          599    0.02    0.05    0.05    0.12
  pass    render.submit        599    0.03    0.05    0.05    0.05
  pass    render.uniforms      599    0.06    0.10    0.17    1.17
  render.interval p50/p95: 16.67/17.83 ms · gpu.* sum p50/p95: 6.01/8.84 ms · internal: 2880x1800 -> 1620x1013 (out 2160x1350, cap=off)

Scene: macbook-coastal-high-uncapped (high, 6s, first-frame 569 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  render.frame         644    1.60    4.33    5.45   17.75
  thread  render.interval      643   17.22   17.87   49.09   50.00
  thread  sim.tick             600    0.29    1.63    1.83    8.28
  thread  ui.update             22    0.12    0.92    0.92    0.92
  pass    gpu.ambient          153    0.39    0.89    0.95    0.95
  pass    gpu.atmo-hifi-apply   153    0.00    0.05    0.28    0.28
  pass    gpu.atmosphere-hifi   153    0.03    0.05    0.07    0.07
  pass    gpu.building         153    0.00    0.00    0.00    0.00
  pass    gpu.clouds           153    0.18    0.55    0.71    0.71
  pass    gpu.contact-shadows   153    0.88    1.21    1.33    1.33
  pass    gpu.craft            153    0.00    0.00    0.00    0.00
  pass    gpu.digging          153    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      153    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         153    0.00    0.05    1.43    1.50
  pass    gpu.horizon-skirt    153    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       153    0.00    0.00    0.00    0.00
  pass    gpu.post             153    0.43    0.52    0.66    0.68
  pass    gpu.prepass          153    2.12    2.25    2.61    2.61
  pass    gpu.reflections      153    0.19    0.62    0.65    0.65
  pass    gpu.resolve          153    0.73    0.89    1.12    1.12
  pass    gpu.scene-copy       153    0.00    0.00    0.00    0.00
  pass    gpu.shadows          153    0.13    0.30    0.32    0.32
  pass    gpu.sky-delighters   153    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         153    0.00    0.00    0.00    0.00
  pass    gpu.terrain          153    4.02    4.41    4.49    4.51
  pass    gpu.tonemap            7    0.42    0.56    0.56    0.56
  pass    gpu.trees            153    0.00    0.00    0.00    0.00
  pass    gpu.water            153    0.51    0.69    0.90    0.90
  pass    gpu.waterfalls       153    0.00    0.05    0.11    0.11
  pass    gpu.world-markings   153    0.00    0.00    0.00    0.00
  pass    render.encode        644    1.54    4.33    5.45   17.31
  pass    render.read          644    0.03    0.05    0.05    0.10
  pass    render.submit        644    0.03    0.04    0.04    0.04
  pass    render.uniforms      644    0.05    0.11    0.28    1.03
  render.interval p50/p95: 17.22/17.87 ms · gpu.* sum p50/p95: 10.02/13.11 ms · internal: 2160x1350 -> 2880x1800 (out 2880x1800, cap=off)

Scene: macbook-into-the-ground-low-uncapped (low, 6s, first-frame 605 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   50.85   52.10   52.10   52.10
  thread  render.frame         659    1.07    3.05    4.33   15.10
  thread  render.interval      658   16.67   17.83   17.89   33.33
  thread  sim.tick             660    0.03    0.08    0.15    2.25
  thread  ui.update             22    0.10    1.11    1.11    1.11
  pass    gpu.ambient          158    0.00    0.00    0.00    0.00
  pass    gpu.atmo-hifi-apply   158    0.00    0.05    0.20    0.20
  pass    gpu.atmosphere-hifi   158    0.03    0.05    0.09    0.09
  pass    gpu.building         158    0.00    0.00    0.00    0.00
  pass    gpu.clouds           158    0.12    0.24    0.52    0.52
  pass    gpu.contact-shadows   158    0.00    0.00    0.00    0.00
  pass    gpu.craft            158    0.00    0.00    0.00    0.00
  pass    gpu.digging          158    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      158    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         158    0.00    0.05    0.90    0.91
  pass    gpu.horizon-skirt    158    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       158    0.00    0.00    0.00    0.00
  pass    gpu.post             158    0.30    0.43    0.71    0.71
  pass    gpu.prepass          158    1.05    1.19    1.23    1.23
  pass    gpu.reflections      158    0.03    0.05    0.07    0.08
  pass    gpu.resolve          158    0.65    0.84    1.67    1.73
  pass    gpu.scene-copy       158    0.00    0.00    0.00    0.00
  pass    gpu.shadows          158    0.19    0.24    0.27    0.27
  pass    gpu.sky-delighters   158    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         158    0.00    0.00    0.00    0.00
  pass    gpu.terrain          158    4.35    5.46    5.46    5.46
  pass    gpu.tonemap            6    0.33    0.33    0.33    0.33
  pass    gpu.trees            158    0.00    0.00    0.00    0.00
  pass    gpu.water            158    0.54    0.91    0.92    0.92
  pass    gpu.waterfalls       158    0.00    0.00    0.00    0.00
  pass    gpu.world-markings   158    0.00    0.00    0.00    0.00
  pass    render.encode        659    0.99    2.97    4.33   14.71
  pass    render.read          659    0.03    0.05    0.05    0.12
  pass    render.submit        659    0.03    0.04    0.04    0.04
  pass    render.uniforms      659    0.06    0.09    0.16    1.17
  render.interval p50/p95: 16.67/17.83 ms · gpu.* sum p50/p95: 7.58/9.86 ms · internal: 2880x1800 -> 1620x1013 (out 2160x1350, cap=off)

Scene: macbook-into-the-ground-high-uncapped (high, 6s, first-frame 781 ms, adapter: apple · metal-3)
  group   metric              n      p50     p95     p99     max
  thread  main.loaf              1   57.44   57.44   57.44   57.44
  thread  render.frame         637    1.52    4.95    7.78   18.45
  thread  render.interval      636   16.67   34.02   35.78   66.67
  thread  sim.tick             600    0.04    0.10    0.23    3.94
  thread  ui.update             22    0.10    1.08    1.08    1.08
  pass    gpu.ambient          152    0.31    0.43    0.44    0.44
  pass    gpu.atmo-hifi-apply   152    0.00    0.00    0.00    0.00
  pass    gpu.atmosphere-hifi   152    0.03    0.06    0.32    0.32
  pass    gpu.building         152    0.00    0.00    0.00    0.00
  pass    gpu.clouds           152    0.10    0.31    0.83    0.83
  pass    gpu.contact-shadows   152    0.11    0.34    0.41    0.41
  pass    gpu.craft            152    0.00    0.00    0.00    0.00
  pass    gpu.digging          152    0.00    0.00    0.00    0.00
  pass    gpu.groundcover      152    0.00    0.00    0.00    0.00
  pass    gpu.hifi-sky         152    0.00    0.00    0.00    0.00
  pass    gpu.horizon-skirt    152    0.00    0.00    0.00    0.00
  pass    gpu.micro-life       152    0.00    0.00    0.00    0.00
  pass    gpu.post             152    0.42    0.54    0.54    0.54
  pass    gpu.prepass          152    2.18    2.73    3.26    3.26
  pass    gpu.reflections      152    0.13    0.38    0.48    0.48
  pass    gpu.resolve          152    0.68    0.78    0.88    0.88
  pass    gpu.scene-copy       152    0.00    0.00    0.00    0.00
  pass    gpu.shadows          152    0.10    0.39    0.54    0.54
  pass    gpu.sky-delighters   152    0.00    0.00    0.00    0.00
  pass    gpu.surfaces         152    0.00    0.00    0.00    0.00
  pass    gpu.terrain          152    5.52    6.76    7.13    7.13
  pass    gpu.tonemap            7    0.57    0.99    1.00    1.00
  pass    gpu.trees            152    0.00    0.00    0.00    0.00
  pass    gpu.water            152    0.50    0.59    0.71    0.71
  pass    gpu.waterfalls       152    0.00    0.00    0.00    0.00
  pass    gpu.world-markings   152    0.00    0.00    0.00    0.00
  pass    render.encode        637    1.44    4.93    7.71   18.04
  pass    render.read          637    0.03    0.05    0.05    0.13
  pass    render.submit        637    0.03    0.05    0.06    0.07
  pass    render.uniforms      637    0.06    0.12    0.25    1.29
  render.interval p50/p95: 16.67/34.02 ms · gpu.* sum p50/p95: 10.66/14.30 ms · internal: 2160x1350 -> 2880x1800 (out 2880x1800, cap=off)
```
