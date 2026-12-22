import { lightAt, timeForDayFraction } from '@arcward/light';
import { evalNearAtmosphere } from '../sky/atmosphere.ts';
import { skyPresetById } from '../sky/presets.ts';

const ring = skyPresetById('orbital').spec;
export const light = lightAt(ring, 0, 0, timeForDayFraction(ring, 0, 0.34));
export const sky = evalNearAtmosphere(
  1,
  ring.atmosphere.tintRGB,
  ring.star.colorRGB,
  light.skyLight,
  0,
  0,
).inScatter;
export const star = ring.star.colorRGB.map((c) => c * light.sunVisible);
export const views = { near: [2, 16, 8], grazing: [8, 4, 7], far: [-28, 10, 24] } as const;
export type View = keyof typeof views;
export function camera(view: View, pan: number) {
  const [s, u, h] = views[view];
  const delta = [16 - s, 16 - u - pan, 10 - h];
  const len = Math.hypot(...delta);
  return { eye: [s, u + pan, h], forward: delta.map((x) => x / len) };
}
