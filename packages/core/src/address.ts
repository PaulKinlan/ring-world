import type { RingOverrides } from './ring-spec.ts';

/** A parsed world address (07). Built and printed by @arcward/address. */
export interface WorldAddress {
  /** Normalised ring name; the seed is a hash of it. */
  ring: string;
  /**
   * True for the ring's canonical shared world (`/w/<ring>/...`, decision
   * `2026-12-08-shared-world-address`). Omitted (or `false`) for an untouched
   * generated ring (`/r/<ring>/...`).
   */
  shared?: boolean;
  sector?: string;
  /** Kilometres from the sector centre: x along the ring, y across. */
  x?: number;
  y?: number;
  /** Fraction through the local day, 0..1. */
  t?: number;
  /** Heading and pitch in degrees. */
  look?: [number, number];
  /** Metres above ground. */
  alt?: number;
  gen?: string;
  overrides: RingOverrides;
  flags: string[];
}
