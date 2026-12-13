// Pure deterministic transit station display-name formatter split out of `transit/contract.ts`
// so bare `/` world-screens (`world-screens/transit-board`) never transitively import dormant
// `@arcward/sim` transit ride kinematics (`transit/wasm`) or `transit/source.ts` (#5751).
import type { RingSpec } from '@arcward/core';
import type { TransitStation } from '@arcward/worldgen';

/** Formats a deterministic human-readable name for a ring transit station. */
export function formatStationName(spec: RingSpec, station: TransitStation): string {
  const circKm =
    spec &&
    typeof spec.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM / 1000
      : 0;
  const ts0 = Number.isFinite(station?.surfacePos?.ts0) ? station.surfacePos.ts0 : 0;
  const s = Number.isFinite(station?.surfacePos?.s) ? station.surfacePos.s : 0;
  const rawKm = circKm > 0 ? ((ts0 * 64 + s) / 1000) % circKm : 0;
  const wrappedKm = circKm > 0 ? ((rawKm % circKm) + circKm) % circKm : 0;
  const roundedKm = Math.round(wrappedKm);
  const sKm = roundedKm === 0 ? 0 : roundedKm;
  const seedVal =
    typeof station?.nameSeed === 'number' && Number.isFinite(station.nameSeed)
      ? station.nameSeed
      : 0;
  const tag = (Math.abs(seedVal) >>> 0).toString(36).toUpperCase().slice(0, 3).padStart(2, '0');
  if (station?.kind === 'rim-terminal') {
    const side = (station.surfacePos?.u ?? 0) >= 0 ? 'North Rim' : 'South Rim';
    return `${side} Terminal ${tag} (${sKm} km)`;
  }
  if (station?.kind === 'buried-undercroft') {
    return `Undercroft Vault ${tag} (${sKm} km)`;
  }
  return `Surface Hub ${tag} (${sKm} km)`;
}
