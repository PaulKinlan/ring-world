// Physical light sources of a closed cylinder (decision 2026-12-10-cylinder-light-sources): the
// star entering through window strips via their mirrors, and a lamp along the spin axis. Plain
// serialisable data: the light package models them and the render passes draw them.

/** The star entering an Option B cylinder through its window strips, redirected by their mirrors. */
export interface SunThroughWindows {
  kind: 'sun-through-windows';
  /** Circumferential strip count, an even integer >= 2: odd strips are windows, even are land. */
  bands: number;
  /** Seconds in one mirror cycle (the habitat's day). */
  dayLengthS: number;
  /** Day fraction at `timeS = 0`, in [0, 1). */
  phase: number;
  /**
   * Largest angle in radians between a beam and its window's inward normal over the lit half of
   * the day, in (0, pi/2): the mirror swings the beam from one side of the cylinder to the other.
   */
  maxTiltRad: number;
}

/** A lamp along the spin axis (an axial light line, a topopolis rod). */
export interface AxialLine {
  kind: 'axial-line';
  /** Radiant power per unit length of the lamp, in W per metre. */
  powerWPerM: number;
  /** Seconds in one lamp cycle. */
  dayLengthS: number;
  /** Day fraction at `timeS = 0`, in [0, 1). */
  phase: number;
}

/** One physical source of a closed cylinder's light. */
export type CylinderLightSource = SunThroughWindows | AxialLine;

/** True when `value` is a well-formed source: a known `kind` and finite, in-range numbers. */
export function isCylinderLightSource(value: unknown): value is CylinderLightSource {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  const finite = (k: string): number | undefined =>
    typeof s[k] === 'number' && Number.isFinite(s[k]) ? (s[k] as number) : undefined;
  const dayLengthS = finite('dayLengthS');
  const phase = finite('phase');
  if (dayLengthS === undefined || dayLengthS <= 0 || phase === undefined) return false;
  if (phase < 0 || phase >= 1) return false;
  if (s.kind === 'axial-line') {
    const power = finite('powerWPerM');
    return power !== undefined && power >= 0;
  }
  if (s.kind === 'sun-through-windows') {
    const bands = finite('bands');
    const tilt = finite('maxTiltRad');
    return (
      bands !== undefined &&
      Number.isInteger(bands) &&
      bands >= 2 &&
      bands % 2 === 0 &&
      tilt !== undefined &&
      tilt > 0 &&
      tilt < Math.PI / 2
    );
  }
  return false;
}
