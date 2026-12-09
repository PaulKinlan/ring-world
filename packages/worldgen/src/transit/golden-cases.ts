// Shared transit golden cases across all ring presets so Node and Chromium agree bit for bit.
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { fingerprint64 } from '@arcward/rng';
import { ringContext } from '../context/ring-context.ts';
import { findTransitRoute, getTransitLayout, stationById } from './index.ts';

export interface GoldenTransitPreset {
  readonly cellsS: number;
  readonly rowCount: number;
  readonly hasRimLines: boolean;
  readonly crossStride: number;
  readonly stations: string;
  readonly seamRoute: string;
}

export interface GoldenTransitData {
  readonly presets: Record<string, GoldenTransitPreset>;
}

const enc = new TextEncoder();

export function goldenTransitCases(): GoldenTransitData {
  const out: Record<string, GoldenTransitPreset> = {};
  for (const name of Object.keys(presets).sort()) {
    const ctx = ringContext(ringSpecFromName(`golden-transit-${name}`, presets[name]).spec);
    const layout = getTransitLayout(ctx);

    const sampledStations = [];
    const colSamples = [0, 1, Math.floor(layout.cellsS / 2), layout.cellsS - 1];
    for (const c of colSamples) {
      for (const cu of layout.cellU) {
        sampledStations.push(stationById(ctx, `st:${c}:${cu}`));
      }
    }

    const midCu = layout.cellU[Math.floor(layout.rowCount / 2)] as number;
    const seamFrom = `st:${layout.cellsS - 1}:${midCu}`;
    const seamTo = `st:1:${layout.cellU[0]}`;
    const route = findTransitRoute(ctx, seamFrom, seamTo);

    out[name] = {
      cellsS: layout.cellsS,
      rowCount: layout.rowCount,
      hasRimLines: layout.hasRimLines,
      crossStride: layout.crossStride,
      stations: fingerprint64(enc.encode(JSON.stringify(sampledStations))),
      seamRoute: fingerprint64(enc.encode(JSON.stringify(route))),
    };
  }
  return { presets: out };
}
