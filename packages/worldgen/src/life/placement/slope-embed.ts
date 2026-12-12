/**
 * Slope- and convex-ridge-aware downward trunk base embed (`#5432`).
 * Seats flared collars flush on steep slopes and convex ridge crests even under coarser
 * terrain clipmap LODs while preserving `h > waterLevelM` and leaving flat ground untouched.
 */
export function applySlopeRidgeEmbed(
  h: number,
  sumS: number,
  sumU: number,
  slope: number,
  waterLevelM: number,
): number {
  const lapS = Math.max(0, h - sumS * 0.5);
  const lapU = Math.max(0, h - sumU * 0.5);
  const ridgeDrop = (lapS + lapU) * 0.5;
  const slopeEmbed = Math.min(0.45, Math.max(0, (slope - 0.15) * 0.45));
  const ridgeEmbed = Math.min(0.55, Math.max(0, (ridgeDrop - 0.05) * 0.85));
  const totalEmbed = Math.min(0.75, slopeEmbed + ridgeEmbed);
  const waterCap = Math.max(0, (h - waterLevelM) * 0.5);
  return h - Math.min(totalEmbed, waterCap);
}
