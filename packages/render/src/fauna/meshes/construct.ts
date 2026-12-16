import type { FaunaLodLevel } from '../types.ts';
import type { SculptMeshBuilder } from './sculpt-builder.ts';
import { MAT, type TubeStation } from './sculpt-math.ts';
// ============================================================================
// 5. CONSTRUCT (planId = 4) — Cohesive ring-native autonomous surveyor drone
//    ZERO floating parts: beveled ovoid chassis, recessed glass visor + optic
//    core, integrated neck collar + coaxial rotating sensor head, solid arms.
// ============================================================================
export function buildConstruct(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const hullSides = lod === 0 ? 20 : lod === 1 ? 10 : 6;
  const collarSides = lod === 0 ? 16 : lod === 1 ? 8 : 6;
  const armSides = lod === 0 ? 10 : lod === 1 ? 5 : 4;

  // 1. Sleek beveled ovoid ceramic/alloy main chassis (`x: -0.34..+0.32`, `z: 0.28..0.58`, `part = 0`).
  const chassisStations: TubeStation[] =
    lod === 2
      ? [
          { pos: [-0.34, 0, 0.43], rx: 0.125, ry: 0.095, tone: 0.12, topTone: 0.26, u: 0.04 },
          { pos: [-0.02, 0, 0.44], rx: 0.245, ry: 0.165, tone: 0.04, topTone: 0.2, u: 0.5 },
          { pos: [0.3, 0, 0.43], rx: 0.145, ry: 0.095, tone: 0.16, mat: MAT.trim, u: 1.0 },
        ]
      : [
          {
            pos: [-0.34, 0, 0.43],
            rx: 0.125,
            ry: 0.095,
            superExp: 0.84,
            tone: 0.12,
            topTone: 0.26,
            bellyTone: 0.08,
            u: 0.04,
          },
          {
            pos: [-0.22, 0, 0.435],
            rx: 0.215,
            ry: 0.148,
            topScale: 1.04,
            bottomScale: 0.94,
            superExp: 0.84,
            tone: 0.06,
            topTone: 0.22,
            bellyTone: 0.05,
            u: 0.22,
          },
          {
            pos: [-0.02, 0, 0.44],
            rx: 0.245,
            ry: 0.165,
            topScale: 1.05,
            bottomScale: 0.94,
            superExp: 0.84,
            tone: 0.04,
            topTone: 0.2,
            bellyTone: 0.04,
            u: 0.5,
          },
          {
            pos: [0.16, 0, 0.435],
            rx: 0.22,
            ry: 0.15,
            topScale: 1.02,
            bottomScale: 0.94,
            superExp: 0.84,
            tone: 0.06,
            topTone: 0.22,
            bellyTone: 0.05,
            u: 0.74,
          },
          {
            pos: [0.27, 0, 0.43],
            rx: 0.165,
            ry: 0.115,
            superExp: 0.82,
            tone: 0.14,
            topTone: 0.28,
            bellyTone: 0.1,
            mat: MAT.trim,
            topMat: MAT.trim,
            bellyMat: MAT.trim,
            u: 0.9,
            ao: 0.68,
          },
          {
            pos: [0.31, 0, 0.43],
            rx: 0.135,
            ry: 0.085,
            superExp: 0.8,
            tone: 0.18,
            topTone: 0.24,
            bellyTone: 0.14,
            mat: MAT.trim,
            topMat: MAT.trim,
            bellyMat: MAT.trim,
            u: 1.0,
            ao: 0.58,
          },
        ];
  b.addSplineTube(chassisStations, {
    part: 0,
    sides: hullSides,
    subdiv: lod === 0 ? 2 : 1,
    mat: MAT.body,
    topMat: MAT.body,
    bellyMat: MAT.belly,
    dorsalCut: 0.8,
    bellyCut: -0.45,
    capStart: lod === 2 ? 'flat' : 'dome',
    capEnd: 'flat',
    domeRings: lod === 0 ? 2 : 1,
    creaseDeg: 40,
  });

  // 2. Sculpted dark equatorial trim belt (`LOD0` only — subtle detail).
  if (lod === 0) {
    b.addSplineTube(
      [
        {
          pos: [-0.16, 0, 0.43],
          rx: 0.236,
          ry: 0.036,
          superExp: 0.72,
          tone: 0.22,
          mat: MAT.trim,
          u: 0.25,
        },
        {
          pos: [0.0, 0, 0.432],
          rx: 0.254,
          ry: 0.04,
          superExp: 0.72,
          tone: 0.22,
          mat: MAT.trim,
          u: 0.5,
        },
        {
          pos: [0.16, 0, 0.43],
          rx: 0.236,
          ry: 0.036,
          superExp: 0.72,
          tone: 0.22,
          mat: MAT.trim,
          u: 0.75,
        },
      ],
      { part: 0, sides: hullSides, subdiv: 1, capStart: 'open', capEnd: 'open', creaseDeg: 32 },
    );
  }

  // 3. Lower hover-field belly emitter ring (`LOD0/1`, flush on chassis underside `z = 0.27..0.30`).
  if (lod <= 1) {
    b.addSplineTube(
      [
        {
          pos: [-0.01, 0, 0.268],
          rx: 0.088,
          ry: 0.088,
          tone: 0.96,
          mat: MAT.emissive,
          u: 0.5,
          ao: 1.0,
        },
        {
          pos: [-0.01, 0, 0.285],
          rx: 0.115,
          ry: 0.115,
          tone: 0.25,
          mat: MAT.trim,
          u: 0.5,
          ao: 0.65,
        },
        {
          pos: [-0.01, 0, 0.315],
          rx: 0.135,
          ry: 0.135,
          tone: 0.18,
          mat: MAT.trim,
          u: 0.5,
          ao: 0.75,
        },
      ],
      {
        part: 0,
        sides: collarSides,
        subdiv: 1,
        upHint: [1, 0, 0],
        capStart: 'flat',
        capEnd: 'open',
        creaseDeg: 32,
      },
    );
    b.addAoAnchor([-0.01, 0, 0.295], 0.12, 0.35);
  }

  // 4. Recessed forward optical visor housing: curved dark Fresnel glass visor (`eye`) + glowing
  //    precision optic core (`emissive`, `tone = 1.0`) framed inside the nose cowl (`part = 0`).
  if (lod <= 1) {
    b.addEllipsoid([0.275, 0, 0.43], [0.072, 0.122, 0.064], {
      part: 0,
      segU: lod === 0 ? 16 : 8,
      segV: lod === 0 ? 9 : 4,
      tone: 0.12,
      mat: MAT.eye,
      ao: 0.78,
      creaseDeg: 65,
    });
  }
  b.addEllipsoid([0.335, 0, 0.43], [0.022, 0.044, 0.03], {
    part: 0,
    segU: lod === 0 ? 12 : 6,
    segV: lod === 0 ? 7 : 4,
    tone: 1.0,
    mat: MAT.emissive,
    ao: 1.0,
    creaseDeg: 65,
  });
  if (lod === 0) {
    for (const side of [-1, 1] as const) {
      b.addEllipsoid([0.318, side * 0.072, 0.43], [0.015, 0.015, 0.015], {
        part: 0,
        segU: 8,
        segV: 5,
        tone: 0.96,
        mat: MAT.emissive,
        ao: 1.0,
      });
    }
  }
  b.addAoAnchor([0.3, 0, 0.43], 0.09, 0.45);

  // 5. Integrated beveled dorsal neck collar (`part = 0`, EXACTLY centered at `x = 0, y = 0`,
  //    `z = 0.53..0.64`) — welded solidly into chassis top (`z = 0.58`), ZERO floating gap!
  b.addSplineTube(
    lod === 2
      ? [
          { pos: [0, 0, 0.535], rx: 0.145, ry: 0.145, tone: 0.18, mat: MAT.trim, u: 0.5 },
          { pos: [0, 0, 0.645], rx: 0.112, ry: 0.112, tone: 0.22, mat: MAT.trim, u: 0.6 },
        ]
      : [
          {
            pos: [0, 0, 0.535],
            rx: 0.152,
            ry: 0.152,
            tone: 0.14,
            mat: MAT.body,
            u: 0.45,
            ao: 0.75,
          },
          { pos: [0, 0, 0.585], rx: 0.132, ry: 0.132, tone: 0.2, mat: MAT.trim, u: 0.5, ao: 0.62 },
          {
            pos: [0, 0, 0.625],
            rx: 0.106,
            ry: 0.106,
            tone: 0.26,
            mat: MAT.trim,
            u: 0.55,
            ao: 0.58,
          },
          { pos: [0, 0, 0.645], rx: 0.114, ry: 0.114, tone: 0.18, mat: MAT.trim, u: 0.6, ao: 0.7 },
        ],
    {
      part: 0,
      sides: collarSides,
      subdiv: 1,
      upHint: [1, 0, 0],
      capStart: 'open',
      capEnd: 'flat',
      creaseDeg: 32,
    },
  );
  b.addAoAnchor([0, 0, 0.615], 0.11, 0.46);

  // 6. Coaxial articulated upper sensor turret (`part = 1`, EXACTLY centered at `x = 0, y = 0`).
  b.addSplineTube(
    lod === 2
      ? [
          { pos: [0, 0, 0.62], rx: 0.11, ry: 0.11, tone: 0.18, mat: MAT.body, u: 0.0 },
          { pos: [0, 0, 0.72], rx: 0.145, ry: 0.145, tone: 0.22, mat: MAT.trim, u: 0.65 },
          { pos: [0, 0, 0.78], rx: 0.08, ry: 0.08, tone: 1.0, mat: MAT.emissive, u: 1.0, ao: 1.0 },
        ]
      : [
          { pos: [0, 0, 0.62], rx: 0.096, ry: 0.096, tone: 0.24, mat: MAT.trim, u: 0.0, ao: 0.65 },
          {
            pos: [0, 0, 0.655],
            rx: 0.138,
            ry: 0.138,
            superExp: 0.88,
            tone: 0.12,
            mat: MAT.body,
            u: 0.35,
          },
          {
            pos: [0, 0, 0.7],
            rx: 0.146,
            ry: 0.146,
            superExp: 0.88,
            tone: 0.22,
            mat: MAT.trim,
            u: 0.65,
          },
          {
            pos: [0, 0, 0.745],
            rx: 0.122,
            ry: 0.122,
            superExp: 0.88,
            tone: 0.14,
            mat: MAT.body,
            u: 0.88,
          },
          {
            pos: [0, 0, 0.775],
            rx: 0.072,
            ry: 0.072,
            tone: 0.94,
            topTone: 1.0,
            mat: MAT.emissive,
            u: 1.0,
            ao: 1.0,
          },
        ],
    {
      part: 1,
      sides: collarSides,
      subdiv: lod === 0 ? 2 : 1,
      upHint: [1, 0, 0],
      capStart: 'flat',
      capEnd: lod === 2 ? 'flat' : 'dome',
      domeRings: 1,
      creaseDeg: 34,
    },
  );
  if (lod === 0) {
    for (const dirX of [-1, 1] as const) {
      b.addEllipsoid([dirX * 0.138, 0, 0.7], [0.018, 0.032, 0.018], {
        part: 1,
        segU: 10,
        segV: 6,
        tone: 1.0,
        mat: MAT.emissive,
        ao: 1.0,
      });
    }
  }

  // 7. Twin sculpted flank stabilizer pods & precision emitter arms (`part = 2` left, `part = 3` right),
  //    rooted DEEP inside the chassis flanks (`|y| = 0.165` vs hull `rx = 0.245`).
  for (const [side, part] of [
    [-1, 2],
    [1, 3],
  ] as const) {
    const armStations: TubeStation[] =
      lod === 2
        ? [
            {
              pos: [-0.02, side * 0.165, 0.415],
              rx: 0.056,
              ry: 0.048,
              tone: 0.16,
              mat: MAT.body,
              u: 0.0,
            },
            {
              pos: [0.44, side * 0.195, 0.3],
              rx: 0.022,
              ry: 0.02,
              tone: 1.0,
              mat: MAT.emissive,
              u: 1.0,
            },
          ]
        : lod === 1
          ? [
              {
                pos: [-0.02, side * 0.165, 0.415],
                rx: 0.06,
                ry: 0.052,
                tone: 0.18,
                mat: MAT.trim,
                u: 0.0,
              },
              {
                pos: [0.18, side * 0.245, 0.355],
                rx: 0.04,
                ry: 0.036,
                tone: 0.14,
                mat: MAT.body,
                u: 0.5,
              },
              {
                pos: [0.44, side * 0.195, 0.3],
                rx: 0.02,
                ry: 0.018,
                tone: 1.0,
                mat: MAT.emissive,
                u: 1.0,
              },
            ]
          : [
              {
                pos: [-0.02, side * 0.165, 0.415],
                rx: 0.062,
                ry: 0.054,
                superExp: 0.84,
                tone: 0.18,
                mat: MAT.trim,
                u: 0.0,
                ao: 0.6,
              },
              {
                pos: [0.06, side * 0.255, 0.39],
                rx: 0.052,
                ry: 0.044,
                superExp: 0.84,
                tone: 0.1,
                mat: MAT.body,
                u: 0.25,
              },
              {
                pos: [0.22, side * 0.245, 0.345],
                rx: 0.036,
                ry: 0.032,
                superExp: 0.84,
                tone: 0.16,
                mat: MAT.body,
                u: 0.6,
              },
              {
                pos: [0.36, side * 0.215, 0.315],
                rx: 0.028,
                ry: 0.026,
                superExp: 0.8,
                tone: 0.26,
                mat: MAT.trim,
                u: 0.84,
              },
              {
                pos: [0.44, side * 0.195, 0.3],
                rx: 0.02,
                ry: 0.018,
                tone: 1.0,
                mat: MAT.emissive,
                u: 1.0,
                ao: 1.0,
              },
            ];
    b.addSplineTube(armStations, {
      part,
      sides: armSides,
      subdiv: lod === 0 ? 2 : 1,
      capStart: lod === 0 ? 'dome' : 'open',
      capEnd: lod === 2 ? 'flat' : 'dome',
      domeRings: 1,
      creaseDeg: 36,
    });
    b.addAoAnchor([0.02, side * 0.21, 0.41], 0.085, 0.42);

    // Sculpted swept outer stabilizer winglet extending cleanly from each shoulder pod (`LOD0/1`).
    if (lod <= 1) {
      b.addCamberedFoil(
        [
          {
            le: [0.1, side * 0.24, 0.4],
            te: [-0.14, side * 0.21, 0.415],
            thick: 0.026,
            camber: 0.04,
            tone: 0.12,
            topTone: 0.2,
            mat: MAT.body,
            topMat: MAT.body,
            u: 0.0,
            ao: 0.72,
          },
          {
            le: [-0.02, side * 0.39, 0.455],
            te: [-0.22, side * 0.37, 0.465],
            thick: 0.014,
            camber: 0.03,
            tone: 0.24,
            topTone: 0.32,
            mat: MAT.trim,
            topMat: MAT.body,
            u: 0.75,
          },
          {
            le: [-0.12, side * 0.45, 0.485],
            te: [-0.24, side * 0.43, 0.492],
            thick: 0.008,
            camber: 0.02,
            tone: 0.94,
            topTone: 1.0,
            mat: MAT.emissive,
            topMat: MAT.emissive,
            u: 1.0,
          },
        ],
        {
          part,
          chordSegs: lod === 0 ? 3 : 2,
          spanSubdiv: 1,
          upHint: [0, 0, 1],
          creaseDeg: 36,
          capRoot: false,
          capTip: true,
        },
      );
    }
  }

  // 8. Rear sculpted dorsal stabilizer fin (`part = 5`), rooted solidly inside rear hull (`x = -0.20`).
  b.addCamberedFoil(
    lod === 2
      ? [
          {
            le: [-0.18, 0, 0.48],
            te: [-0.34, 0, 0.44],
            thick: 0.03,
            camber: 0.0,
            tone: 0.16,
            topTone: 0.26,
            mat: MAT.body,
            topMat: MAT.trim,
            u: 0.0,
          },
          {
            le: [-0.38, 0, 0.74],
            te: [-0.46, 0, 0.71],
            thick: 0.01,
            camber: 0.0,
            tone: 1.0,
            topTone: 1.0,
            mat: MAT.emissive,
            topMat: MAT.emissive,
            u: 1.0,
          },
        ]
      : [
          {
            le: [-0.18, 0, 0.48],
            te: [-0.34, 0, 0.44],
            thick: 0.034,
            camber: 0.0,
            tone: 0.14,
            topTone: 0.24,
            mat: MAT.body,
            topMat: MAT.trim,
            u: 0.0,
            ao: 0.68,
          },
          {
            le: [-0.29, 0, 0.63],
            te: [-0.41, 0, 0.59],
            thick: 0.02,
            camber: 0.0,
            tone: 0.2,
            topTone: 0.34,
            mat: MAT.body,
            topMat: MAT.trim,
            u: 0.65,
          },
          {
            le: [-0.38, 0, 0.74],
            te: [-0.46, 0, 0.71],
            thick: 0.01,
            camber: 0.0,
            tone: 0.96,
            topTone: 1.0,
            mat: MAT.emissive,
            topMat: MAT.emissive,
            u: 1.0,
          },
        ],
    {
      part: 5,
      chordSegs: lod === 0 ? 3 : 2,
      spanSubdiv: 1,
      upHint: [0, 1, 0],
      creaseDeg: 36,
      capRoot: false,
      capTip: true,
    },
  );
  b.addAoAnchor([-0.26, 0, 0.5], 0.075, 0.38);

  b.finishSpeciesMesh(0);
}
