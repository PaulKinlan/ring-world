// Shared golden test cases for @arcward/worldgen overview maps (all presets).
import { GEN_VERSION, type OverviewData } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64 } from '@arcward/rng';
import { ringContext } from '../context/ring-context.ts';
import { generateOverview } from './overview.ts';

export const GOLDEN_OVERVIEW_WIDTH = 1024;
export const GOLDEN_OVERVIEW_HEIGHT = 32;

export interface GoldenOverviewEntry {
  width: number;
  height: number;
  albedo: string;
  heights: string;
}

export interface GoldenOverviewData {
  gen: string;
  presets: Record<string, GoldenOverviewEntry>;
}

/** Compute 64-bit fingerprints over the albedo and height arrays of an overview map. */
export function fingerprintOverview(ov: OverviewData): { albedo: string; heights: string } {
  const hBytes = new Uint8Array(ov.heights.buffer, ov.heights.byteOffset, ov.heights.byteLength);
  return {
    albedo: fingerprint64(ov.albedo),
    heights: fingerprint64(hBytes),
  };
}

/** Generate golden fingerprints for all presets at 1024x32 (covers every band, province and rim). */
export function goldenOverviewCases(): GoldenOverviewData {
  const out: Record<string, GoldenOverviewEntry> = {};
  for (const presetName of Object.keys(presets).sort()) {
    const { spec } = ringSpecFromName(`golden-overview-${presetName}`, presets[presetName]);
    const ctx = ringContext(spec);
    const ov = generateOverview(ctx, GOLDEN_OVERVIEW_WIDTH, GOLDEN_OVERVIEW_HEIGHT);
    const fp = fingerprintOverview(ov);
    out[presetName] = {
      width: ov.width,
      height: ov.height,
      albedo: fp.albedo,
      heights: fp.heights,
    };
  }
  return { gen: GEN_VERSION, presets: out };
}
