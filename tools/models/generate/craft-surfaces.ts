/** Local-space sections. Each generator owns winding, mirroring and material slots. */
type Ring = [number, number, number][];

/** Flycycle looks along +Z. Bury the vane roots in the curved pod skin. */
export function podSurfaces(x: number, y: number): Ring[][] {
  // Tail fin on top of each pod.
  const fin: Ring[] = [];
  for (let k = 0; k <= 8; k++) {
    const s = k / 8;
    const z = -1.32 + 0.5 * s;
    const top = y + 0.17 + 0.15 * (1 - s) ** 2 * (1 + 2 * s);
    const thick = 0.018 * (1 - 0.6 * s);
    fin.push([
      [x + thick, y + 0.12, z],
      [x + thick * 0.6, top, z],
      [x - thick * 0.6, top, z],
      [x - thick, y + 0.12, z],
    ]);
  }

  const surfaces = [fin];
  for (const aft of [-0.85, -0.67, -0.49, -0.31]) {
    const section = (z: number, h: number): Ring => [
      [x + 0.136, y + 0.076, z],
      [x + 0.155, y + h - 0.05, z],
      [x + 0.038, y + h, z],
      [x + 0.028, y + 0.136, z],
    ];
    surfaces.push([section(aft, 0.225), section(aft + 0.045, 0.22), section(aft + 0.14, 0.17)]);
  }
  return surfaces;
}

export const wingStations: readonly [number, number, number, number, number, number][] = [
  [0.82, 0.78, -3.18, 0.99, 0.21, 0.05],
  [1.38, 0.05, -3.16, 1.0, 0.17, 0.04],
  [2.05, -0.78, -3.1, 1.02, 0.13, 0.03],
  [2.65, -1.36, -3.02, 1.05, 0.095, 0.02],
  [2.98, -1.56, -2.96, 1.07, 0.075, 0.015],
];

/** Ship looks along +X. Sweep the leading edges with the delta wing.
 * The narrow trailing ends sink into the airfoil ahead of its thin lip. */
export function wingFences(): Ring[][] {
  return [1.63, 1.93, 2.23].map((side, i) => {
    const section = (x: number, top: number, halfWidth: number): Ring => [
      [x, top, -side + halfWidth * 0.55],
      [x, 1.06, -side + halfWidth],
      [x, 1.06, -side - halfWidth],
      [x, top, -side - halfWidth * 0.55],
    ];
    return [
      section(-0.82 - i * 0.36, 1.13, 0.036),
      section(-1.6 - i * 0.23, 1.36 - i * 0.035, 0.072),
      section(-2.39, 1.28 - i * 0.025, 0.055),
      section(-2.73, 1.085, 0.032),
    ];
  });
}
