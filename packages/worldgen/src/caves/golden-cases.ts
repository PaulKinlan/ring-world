// Deterministic golden fingerprints for `worldgen-caves` across all 5 ring classes.
import { GEN_VERSION } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64 } from '@arcward/rng';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { baseFoundationHeightAt, FOUNDATION_SHELL_MARGIN_M } from '../volume/foundation.ts';
import { caveEntrancesNear } from './entrances.ts';
import { applyCavesToDensity, caveSampleInto } from './sdf.ts';
import { type CaveKind, type CaveTheme, createCaveSample } from './types.ts';

export interface GoldenCavePresetEntry {
  readonly entranceCount: number;
  readonly sampleFingerprint: string;
  readonly entranceFingerprint: string;
  readonly kindsSeen: string[];
  readonly themesSeen: string[];
}

export interface GoldenCavesData {
  readonly gen: string;
  readonly presets: Record<string, GoldenCavePresetEntry>;
}

const KIND_INDEX: Readonly<Record<CaveKind, number>> = {
  none: 0,
  tunnel: 1,
  cavern: 2,
  sinkhole: 3,
  undercroft: 4,
  starwell: 5,
};

const THEME_INDEX: Readonly<Record<CaveTheme, number>> = {
  'root-hall': 0,
  'ember-tube': 1,
  'ice-hollow': 2,
  'sea-cave': 3,
  'slot-cave': 4,
  undercroft: 5,
};

// Preallocated byte buffers for IEEE-754 little-endian deterministic fingerprinting.
const SAMPLE_STRIDE = 20;
const SAMPLE_COUNT = 240;
const SAMPLE_BUF = new Uint8Array(SAMPLE_COUNT * SAMPLE_STRIDE);
const SAMPLE_VIEW = new DataView(SAMPLE_BUF.buffer);

export function computeCaveGoldenReport(): GoldenCavesData {
  const result: Record<string, GoldenCavePresetEntry> = {};
  const out = createCaveSample();

  for (const presetName of Object.keys(presets).sort()) {
    const { spec } = ringSpecFromName(`golden-caves-${presetName}`, presets[presetName]);
    const ctx = ringContext(spec);
    const kinds = new Set<string>();
    const themes = new Set<string>();
    const halfSafeU = ctx.halfWidthM * 0.45;

    let writeIdx = 0;
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      // Mix of deep probes, s = 0 wrap seam points, and 512 m undercroft grid lines.
      const ts0 =
        i < 16
          ? i % 2 === 0
            ? ctx.tilesAround0 - 1
            : 0
          : i % 8 === 0
            ? (i * 8) % ctx.tilesAround0
            : (i * 41) % ctx.tilesAround0;
      const s = i < 16 ? (i % 2 === 0 ? 63.5 : 0.5) : (i * 11) % 64;
      const u = i % 8 === 0 ? 0.5 : (((i * 19) % 100) / 50 - 1) * halfSafeU;

      const surfH = heightAt(ctx, ts0, s, u);
      const foundH = baseFoundationHeightAt(ctx, ts0, s, u, surfH);
      const floorH = foundH + FOUNDATION_SHELL_MARGIN_M;
      const cover = surfH - floorH;
      const h =
        i % 8 === 0 ? floorH + 2 : floorH + Math.max(2, cover * (0.2 + 0.5 * ((i % 3) / 2)));

      caveSampleInto(ctx, ts0, s, u, h, surfH, foundH, out);
      const density = applyCavesToDensity(surfH - h, out);

      const byteBase = writeIdx * SAMPLE_STRIDE;
      SAMPLE_VIEW.setFloat64(byteBase, out.carveM, true);
      SAMPLE_VIEW.setFloat64(byteBase + 8, density, true);
      SAMPLE_BUF[byteBase + 16] = KIND_INDEX[out.kind];
      SAMPLE_BUF[byteBase + 17] = THEME_INDEX[out.theme];
      SAMPLE_BUF[byteBase + 18] = Math.round(out.skylightFactor * 255);
      SAMPLE_BUF[byteBase + 19] = out.flooded ? 1 : 0;

      if (out.carveM > 0) {
        kinds.add(out.kind);
        themes.add(out.theme);
      }
      writeIdx++;
    }

    const entrances = caveEntrancesNear(ctx, { ts0: 0, s: 0, u: 0, h: 50 }, 8000);
    const entBuf = new Uint8Array(Math.max(1, entrances.length * 32));
    const entView = new DataView(entBuf.buffer);
    for (let i = 0; i < entrances.length; i++) {
      const e = entrances[i] as (typeof entrances)[number];
      const off = i * 32;
      entView.setInt32(off, e.id, true);
      entView.setFloat32(off + 4, e.radiusM, true);
      entView.setFloat64(off + 8, e.topHM, true);
      entView.setFloat64(off + 16, e.bottomHM, true);
      entView.setFloat64(off + 24, e.depthM, true);
    }

    result[presetName] = {
      entranceCount: entrances.length,
      sampleFingerprint: fingerprint64(SAMPLE_BUF),
      entranceFingerprint: fingerprint64(entBuf.subarray(0, Math.max(1, entrances.length * 32))),
      kindsSeen: [...kinds].sort(),
      themesSeen: [...themes].sort(),
    };
  }

  return {
    gen: GEN_VERSION,
    presets: result,
  };
}
