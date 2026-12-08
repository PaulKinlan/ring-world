import type { Rgb } from '@arcward/core';

/**
 * How water looks in a province theme (35, 15). One JSON file per look in
 * `src/water/`; schema `schemas/water-look.schema.json`. All colours are linear RGB.
 */
export interface WaterLook {
  /** Same as the file name. Province styles name a look by this key. */
  key: string;
  name: string;
  /** Absorption per metre for R, G, B: light left after d m is exp(-absorptionPerM * d). */
  absorptionPerM: Rgb;
  /** Colour scattered back up out of the water body (0..1). */
  scatterRGB: Rgb;
  /** Albedo of foam and white water (0..1). */
  foamRGB: Rgb;
  /** Surface roughness between waves, 0 mirror to 1 matte. */
  roughness: number;
  /** Light given off, in units of the light model's reference white. Zero unless it glows. */
  emissiveRGB: Rgb;
  /** 0 still as glass to 1 open sea. */
  waveScale: number;
  /** Where the numbers come from, in one line. */
  note: string;
}
