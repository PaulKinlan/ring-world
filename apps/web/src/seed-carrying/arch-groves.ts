// Planted groves on the arch (task render-planted-groves-world, #5133, design 56; decision
// 2026-12-11-groves-mark-the-arch, accepted: a full-grown grove marks its own overview texel,
// not to scale, so it can be found on the arch).
// Runs in the render worker, where the worldgen link holds the overview bands. The base bands
// are never changed (they are cached and written to OPFS): a band with grove texels is uploaded
// as a copy with those texels patched, and a band that lost its groves is uploaded plain again.
import type { OverviewData, Planting } from '@arcward/core';
import { groveOverviewPatches, type RingContext } from '@arcward/worldgen';

/**
 * `band` with the texels planted groves change at ring time `timeS` patched in, or `band`
 * itself when no grove changes any texel of it. Never changes `band`.
 */
export function withArchGroves(
  ctx: RingContext,
  band: OverviewData,
  plantings: readonly Planting[],
  timeS: number,
): OverviewData {
  if (plantings.length === 0) return band;
  const patches = groveOverviewPatches(ctx, band, plantings, timeS);
  if (patches.length === 0) return band;
  const albedo = band.albedo.slice();
  for (const p of patches) {
    albedo[p.offset] = p.rgb[0];
    albedo[p.offset + 1] = p.rgb[1];
    albedo[p.offset + 2] = p.rgb[2];
  }
  return { ...band, albedo };
}
