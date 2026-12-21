import type { Rgb } from '@arcward/core';
export const DEFAULT_PART_TINTS: readonly Rgb[] = [
  [0.24, 0.16, 0.09], // timber-beam: weathered cedar
  [0.34, 0.32, 0.29], // stone-wall: dressed limestone
  [0.18, 0.21, 0.25], // roof-slate: dark blue-grey slate
  [0.36, 0.38, 0.42], // alloy-strut: brushed builder titanium
  [0.26, 0.24, 0.22], // shelter-beacon: dark hearth basalt
  [0.33, 0.21, 0.11], // floor
  [0.31, 0.29, 0.24], // stair
  [0.25, 0.14, 0.08], // door frame
  [0.44, 0.39, 0.33], // window wall
  [0.45, 0.35, 0.24], // arch
  [0.27, 0.16, 0.09], // post
  [0.36, 0.23, 0.13], // fence
  [0.15, 0.23, 0.26], // railing
  [0.26, 0.16, 0.1], // bridge deck
  [0.19, 0.23, 0.25], // lamp
  [0.2, 0.24, 0.29], // roof ridge
  [0.3, 0.32, 0.3], // ramp
  [0.49, 0.45, 0.37], // column
  [0.23, 0.19, 0.16], // platform
  [0.53, 0.33, 0.15], // canopy
];
// Finish indices 1 and 2 follow the per-kind originals in the WASM tint LUT.
export const DEFAULT_TINTS_FLAT = new Float32Array([
  ...DEFAULT_PART_TINTS.flat(),
  0.08,
  0.37,
  0.31,
  0.51,
  0.19,
  0.095,
]);
