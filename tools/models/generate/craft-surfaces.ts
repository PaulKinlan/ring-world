/** Local-space sections for craft generators. Each generator owns winding, mirroring and material slots. */
type Ring = [number, number, number][];
type V3 = [number, number, number];

const TAU = Math.PI * 2;
const f32 = (n: number): number => Math.fround(n);
const shipPt = (fwd: number, side: number, up: number): V3 => [f32(fwd), f32(up), f32(-side)];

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

interface CraftLoftSpec {
  readonly rings: Ring[];
  readonly material: 'hull' | 'underside' | 'accent' | 'metal' | 'trim' | 'glass' | 'thruster';
  readonly capMaterial?: 'hull' | 'underside' | 'accent' | 'metal' | 'trim' | 'glass' | 'thruster';
  readonly mirrored: boolean;
}

/**
 * Additional Flycycle chase/profile silhouette solids (#6897):
 * windscreen brow arch, steering stem + front fork struts, rider knee bolsters + footbed heel rails,
 * forward cheek intake scoops, and sculpted tail stabilizer + recessed rear tail-lamp housing.
 * Every solid is a closed convex-capped loft strictly inside the 3.0 x 1.6 x 1.12 m envelope.
 */
export function flycycleDetailSolids(): CraftLoftSpec[] {
  const solids: CraftLoftSpec[] = [];

  // 1. Sculpted windscreen brow frame arch along the rear edge of the glass screen (z ~ 0.44).
  const browRings: Ring[] = [];
  const browSteps = 10;
  for (let k = 0; k <= browSteps; k++) {
    const a = 0.04 + (k / browSteps) * (Math.PI - 0.08);
    const cx = 0.238 * Math.cos(a);
    const cy = 0.77 + 0.315 * Math.sin(a);
    const nx = Math.cos(a);
    const ny = Math.sin(a);
    const r = 0.015;
    browRings.push([
      [cx + nx * r, cy + ny * r, 0.425],
      [cx - nx * r, cy - ny * r, 0.43],
      [cx - nx * r, cy - ny * r, 0.475],
      [cx + nx * r, cy + ny * r, 0.47],
    ]);
  }
  solids.push({ rings: browRings, material: 'trim', mirrored: false });

  // 2. Central handlebar steering stem + yoke anchoring handlebars down into the nose fairing.
  const stemSection = (z: number, y: number, hw: number, hh: number): Ring => [
    [hw, y + hh, z],
    [-hw, y + hh, z],
    [-hw, y - hh, z],
    [hw, y - hh, z],
  ];
  solids.push({
    rings: [
      stemSection(0.26, 0.805, 0.036, 0.022),
      stemSection(0.35, 0.745, 0.042, 0.026),
      stemSection(0.45, 0.65, 0.05, 0.03),
    ],
    material: 'metal',
    mirrored: false,
  });

  // 3. Twin front fork struts descending from fairing shoulders to the forward skid mounting rails.
  const forkRing = (x: number, y: number, z: number, r: number): Ring => [
    [x + r, y, z + r],
    [x - r, y, z + r],
    [x - r, y, z - r],
    [x + r, y, z - r],
  ];
  solids.push({
    rings: [
      forkRing(0.15, 0.69, 0.56, 0.024),
      forkRing(0.22, 0.52, 0.72, 0.022),
      forkRing(0.32, 0.31, 0.84, 0.02),
    ],
    material: 'metal',
    mirrored: true,
  });

  // 4. Sculpted rider knee bolsters flanking the hull waist ahead of the seat.
  const kneeRing = (z: number, xIn: number, xOut: number, yBot: number, yTop: number): Ring => [
    [xIn, yTop, z],
    [xOut, yTop - 0.015, z],
    [xOut, yBot + 0.015, z],
    [xIn, yBot, z],
  ];
  solids.push({
    rings: [
      kneeRing(-0.24, 0.22, 0.315, 0.5, 0.62),
      kneeRing(-0.04, 0.23, 0.345, 0.49, 0.65),
      kneeRing(0.16, 0.22, 0.335, 0.51, 0.66),
      kneeRing(0.3, 0.2, 0.285, 0.54, 0.64),
    ],
    material: 'trim',
    mirrored: true,
  });

  // 5. Raised footbed outer heel-guard rails along the footboards for open-bike silhouette clarity.
  const guardRing = (z: number, x0: number, x1: number, y0: number, y1: number): Ring => [
    [x0, y0, z],
    [x1, y0, z],
    [x1 - 0.008, y1, z],
    [x0 + 0.006, y1, z],
  ];
  solids.push({
    rings: [
      guardRing(-0.54, 0.37, 0.425, 0.355, 0.415),
      guardRing(-0.32, 0.375, 0.43, 0.355, 0.42),
      guardRing(-0.11, 0.37, 0.42, 0.355, 0.395),
    ],
    material: 'accent',
    mirrored: true,
  });

  // 6. Forward twin cheek intake scoops adding front/profile depth on the nose fairing.
  const scoopRing = (z: number, xIn: number, xOut: number, y0: number, y1: number): Ring => [
    [xIn, y1, z],
    [xOut, y1 - 0.012, z],
    [xOut - 0.01, y0, z],
    [xIn, y0 + 0.01, z],
  ];
  solids.push({
    rings: [
      scoopRing(0.48, 0.19, 0.28, 0.46, 0.58),
      scoopRing(0.74, 0.17, 0.295, 0.44, 0.6),
      scoopRing(0.96, 0.14, 0.24, 0.45, 0.56),
    ],
    material: 'trim',
    mirrored: true,
  });

  // 7. Dorsal tail stabilizer fin behind the seat bolster (centerline rear anchor in chase view).
  const tailFinRing = (z: number, hwBase: number, hwTop: number, y0: number, y1: number): Ring => [
    [hwBase, y0, z],
    [hwTop, y1, z],
    [-hwTop, y1, z],
    [-hwBase, y0, z],
  ];
  solids.push({
    rings: [
      tailFinRing(-1.02, 0.045, 0.022, 0.58, 0.72),
      tailFinRing(-1.18, 0.055, 0.024, 0.57, 0.77),
      tailFinRing(-1.34, 0.048, 0.018, 0.54, 0.73),
      tailFinRing(-1.42, 0.03, 0.012, 0.5, 0.62),
    ],
    material: 'accent',
    mirrored: false,
  });

  // 8. Rear center tail-lamp / vent bezel + glass lens seated at the tail bulkhead.
  const tailBox = (z: number, hw: number, y0: number, y1: number): Ring => [
    [hw, y1, z],
    [-hw, y1, z],
    [-hw, y0, z],
    [hw, y0, z],
  ];
  solids.push({
    rings: [tailBox(-1.38, 0.11, 0.43, 0.525), tailBox(-1.46, 0.095, 0.44, 0.515)],
    material: 'metal',
    mirrored: false,
  });
  solids.push({
    rings: [tailBox(-1.445, 0.072, 0.452, 0.502), tailBox(-1.472, 0.064, 0.458, 0.496)],
    material: 'glass',
    mirrored: false,
  });

  return solids;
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

interface ShipDetailSolid {
  readonly rings: Ring[];
  readonly material: 'hull' | 'trim' | 'glass' | 'thruster' | 'underside';
  readonly capMaterial?: 'hull' | 'trim' | 'glass' | 'thruster' | 'underside';
  readonly mirrored: boolean;
  readonly creaseDeg?: number;
}

/**
 * Additional Personal Ship silhouette & rear-chase solids (#6897):
 * continuous forward windshield spine + aft canopy collar, sculpted wing-root strake fillets,
 * articulated wingtip nav-pods with glass lenses, recessed twin rear nacelle shrouds + inner glow
 * throats, forward intake splitter cowlings, bow sensor beacon, and landing-gear oleo collars.
 * Keeps `|side| in [1.55, 2.35]` untouched so the three stepped wing fences stay clean,
 * and stays strictly inside `x in [-4.50, +4.50]`, `y in [0.00, +2.70]`, `z in [-3.10, +3.10]`.
 */
export function personalShipDetailSolids(): ShipDetailSolid[] {
  const solids: ShipDetailSolid[] = [];

  // 1. Continuous forward windshield center spine rib (nose sill -> forward header bow).
  const centerRibRing = (fwd: number, up: number, hw: number, hh: number): Ring => [
    shipPt(fwd, -hw, up + hh),
    shipPt(fwd, -hw, up - hh),
    shipPt(fwd, hw, up - hh),
    shipPt(fwd, hw, up + hh),
  ];
  solids.push({
    rings: [
      centerRibRing(2.62, 1.54, 0.028, 0.024),
      centerRibRing(2.16, 1.89, 0.026, 0.024),
      centerRibRing(1.68, 2.14, 0.026, 0.024),
      centerRibRing(1.12, 2.26, 0.024, 0.022),
      centerRibRing(0.52, 2.25, 0.024, 0.022),
    ],
    material: 'trim',
    mirrored: false,
    creaseDeg: 35,
  });

  // 2. Aft canopy-to-dorsal-spine fairing collar arch (fwd = -0.44).
  const collarArch: Ring[] = [];
  const archSteps = 8;
  for (let k = 0; k <= archSteps; k++) {
    const a = (k / archSteps) * Math.PI;
    const s = 0.43 * Math.cos(a);
    const u = 1.48 + 0.51 * Math.sin(a);
    const ns = Math.cos(a);
    const nu = Math.sin(a);
    const r = 0.032;
    collarArch.push([
      shipPt(-0.38, s + ns * r, u + nu * r),
      shipPt(-0.38, s - ns * r, u - nu * r),
      shipPt(-0.5, s - ns * r, u - nu * r),
      shipPt(-0.5, s + ns * r, u + nu * r),
    ]);
  }
  solids.push({ rings: collarArch, material: 'trim', mirrored: false, creaseDeg: 38 });

  // 3. Wing-root chine fillets blending fuselage smoothly into delta wing roots (side <= 1.42).
  const rootSection = (fwd: number, s0: number, s1: number, uBot: number, uTop: number): Ring => [
    shipPt(fwd, s0, uTop),
    shipPt(fwd, s1, (uBot + uTop) * 0.52),
    shipPt(fwd, s1, uBot + 0.03),
    shipPt(fwd, s0, uBot),
  ];
  solids.push({
    rings: [
      rootSection(1.52, 0.84, 1.06, 0.9, 1.12),
      rootSection(0.88, 0.88, 1.24, 0.88, 1.18),
      rootSection(-0.1, 0.92, 1.38, 0.86, 1.22),
      rootSection(-1.25, 0.94, 1.36, 0.88, 1.19),
      rootSection(-2.55, 0.88, 1.18, 0.92, 1.14),
    ],
    material: 'hull',
    mirrored: true,
    creaseDeg: 35,
  });

  // 4. Articulated wingtip nav-pod fairings + forward glass beacon lenses (side = 2.86..3.04).
  const podSection = (fwd: number, cs: number, cu: number, r: number): Ring => {
    const out: Ring = [];
    for (let j = 0; j < 8; j++) {
      const a = (j / 8) * TAU;
      out.push(shipPt(fwd, cs + Math.cos(a) * r, cu + Math.sin(a) * r * 0.82));
    }
    return out;
  };
  solids.push({
    rings: [
      podSection(-1.42, 2.94, 1.07, 0.045),
      podSection(-1.72, 2.94, 1.07, 0.088),
      podSection(-2.58, 2.94, 1.07, 0.084),
      podSection(-2.98, 2.94, 1.07, 0.052),
    ],
    material: 'trim',
    mirrored: true,
    creaseDeg: 40,
  });
  solids.push({
    rings: [
      podSection(-1.32, 2.94, 1.07, 0.022),
      podSection(-1.46, 2.94, 1.07, 0.052),
      podSection(-1.58, 2.94, 1.07, 0.042),
    ],
    material: 'glass',
    mirrored: true,
    creaseDeg: 45,
  });

  // 5. Forward shoulder intake splitter cowling lips for deeper recessed intake reads.
  const cowlRing = (fwd: number, cs: number, cu: number, hw: number, hh: number): Ring => [
    shipPt(fwd, cs - hw * 0.62, cu + hh),
    shipPt(fwd, cs - hw, cu + hh * 0.55),
    shipPt(fwd, cs - hw, cu + hh * 0.1),
    shipPt(fwd, cs + hw, cu + hh * 0.1),
    shipPt(fwd, cs + hw, cu + hh * 0.55),
    shipPt(fwd, cs + hw * 0.62, cu + hh),
  ];
  solids.push({
    rings: [
      cowlRing(0.62, 1.04, 1.32, 0.22, 0.22),
      cowlRing(0.42, 1.08, 1.33, 0.27, 0.24),
      cowlRing(0.18, 1.12, 1.34, 0.29, 0.25),
    ],
    material: 'trim',
    mirrored: true,
    creaseDeg: 35,
  });

  // 6. Sculpted outer shrouds + recessed glowing thruster throats on the twin aft nacelles.
  const circleAt = (fwd: number, cs: number, cu: number, r: number, sides = 12): Ring => {
    const out: Ring = [];
    for (let j = 0; j < sides; j++) {
      const a = (j / sides) * TAU;
      out.push(shipPt(fwd, cs - Math.sin(a) * r, cu + Math.cos(a) * r));
    }
    return out;
  };
  solids.push({
    rings: [
      circleAt(-3.36, 0.98, 1.21, 0.205, 12),
      circleAt(-3.72, 0.98, 1.21, 0.215, 12),
      circleAt(-4.04, 0.98, 1.21, 0.195, 12),
      circleAt(-4.1, 0.98, 1.21, 0.165, 12),
    ],
    material: 'trim',
    mirrored: true,
    creaseDeg: 40,
  });
  solids.push({
    rings: [
      circleAt(-3.86, 0.98, 1.21, 0.115, 12),
      circleAt(-4.08, 0.98, 1.21, 0.145, 12),
      circleAt(-4.14, 0.98, 1.21, 0.125, 12),
    ],
    material: 'thruster',
    mirrored: true,
    creaseDeg: 45,
  });

  // 7. Recessed bow sensor / nose beacon housing + glass lens on forward chin.
  solids.push({
    rings: [
      centerRibRing(3.78, 0.81, 0.17, 0.06),
      centerRibRing(4.06, 0.84, 0.135, 0.055),
      centerRibRing(4.24, 0.87, 0.085, 0.042),
    ],
    material: 'trim',
    mirrored: false,
    creaseDeg: 35,
  });
  solids.push({
    rings: [
      centerRibRing(4.08, 0.85, 0.075, 0.032),
      centerRibRing(4.26, 0.875, 0.055, 0.026),
      centerRibRing(4.32, 0.885, 0.032, 0.018),
    ],
    material: 'glass',
    mirrored: false,
    creaseDeg: 45,
  });

  // 8. Landing-gear oleo shock-piston collars + reinforced skid footpad brackets (up >= 0.02).
  for (const [fwd0, fwd1, s0, s1] of [
    [1.48, 1.32, 1.03, 0.87],
    [-1.56, -1.42, 1.02, 0.88],
  ] as const) {
    solids.push({
      rings: [
        circleAt(fwd0, s0, 0.26, 0.072, 8),
        circleAt((fwd0 + fwd1) * 0.5, (s0 + s1) * 0.5, 0.38, 0.078, 8),
        circleAt(fwd1, s1, 0.48, 0.068, 8),
      ],
      material: 'trim',
      mirrored: true,
      creaseDeg: 38,
    });
  }
  for (const fwdPad of [1.62, -1.68]) {
    solids.push({
      rings: [
        [
          shipPt(fwdPad + 0.24, 1.05, 0.165),
          shipPt(fwdPad + 0.24, 1.27, 0.165),
          shipPt(fwdPad + 0.24, 1.28, 0.045),
          shipPt(fwdPad + 0.24, 1.04, 0.045),
        ],
        [
          shipPt(fwdPad - 0.24, 1.05, 0.165),
          shipPt(fwdPad - 0.24, 1.27, 0.165),
          shipPt(fwdPad - 0.24, 1.28, 0.045),
          shipPt(fwdPad - 0.24, 1.04, 0.045),
        ],
      ],
      material: 'underside',
      mirrored: true,
      creaseDeg: 32,
    });
  }

  return solids;
}
