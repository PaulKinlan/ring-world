import type { FaunaLodLevel } from '../types.ts';
import type { SculptMeshBuilder } from './sculpt-builder.ts';
import { MAT, type TubeStation } from './sculpt-math.ts';
// ============================================================================
// 1. GRAZER (planId = 0) — Sculpted ring ungulate with grounded hooves (z = 0)
// ============================================================================
export function buildGrazer(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const bodySides = lod === 0 ? 18 : lod === 1 ? 8 : 6;
  const bodySubdiv = lod === 0 ? 2 : 1;
  const legSides = lod === 0 ? 10 : lod === 1 ? 5 : 4;
  const hornSides = lod === 0 ? 8 : lod === 1 ? 4 : 3;
  const tailSides = lod === 0 ? 8 : lod === 1 ? 4 : 3;

  // Sculpted torso -> broad muscled chest/withers -> arched graceful neck -> distinct head & muzzle.
  const torsoStations: TubeStation[] =
    lod === 2
      ? [
          {
            pos: [-0.39, 0, 0.56],
            rx: 0.085,
            ry: 0.09,
            tone: 0.14,
            topTone: 0.62,
            bellyTone: 0.05,
            u: 0.08,
          },
          {
            pos: [-0.14, 0, 0.6],
            rx: 0.155,
            ry: 0.155,
            tone: 0.06,
            topTone: 0.84,
            bellyTone: 0.02,
            u: 0.35,
          },
          {
            pos: [0.16, 0, 0.64],
            rx: 0.16,
            ry: 0.17,
            tone: 0.09,
            topTone: 0.9,
            bellyTone: 0.04,
            u: 0.58,
          },
          {
            pos: [0.36, 0, 0.84],
            rx: 0.075,
            ry: 0.085,
            tone: 0.18,
            topTone: 0.88,
            bellyTone: 0.08,
            u: 0.82,
          },
          {
            pos: [0.58, 0, 0.83],
            rx: 0.034,
            ry: 0.038,
            tone: 0.3,
            topTone: 0.76,
            bellyTone: 0.18,
            u: 1.0,
          },
        ]
      : [
          {
            pos: [-0.39, 0, 0.56],
            rx: 0.085,
            ry: 0.09,
            topScale: 1.05,
            bottomScale: 0.9,
            tone: 0.14,
            topTone: 0.62,
            bellyTone: 0.05,
            u: 0.08,
          },
          {
            pos: [-0.26, 0, 0.61],
            rx: 0.155,
            ry: 0.145,
            topScale: 1.08,
            bottomScale: 0.92,
            ridgeAmp: 0.014,
            tone: 0.08,
            topTone: 0.78,
            bellyTone: 0.03,
            u: 0.22,
          },
          {
            pos: [-0.08, 0, 0.59],
            rx: 0.145,
            ry: 0.155,
            topScale: 1.02,
            bottomScale: 1.06,
            ridgeAmp: 0.012,
            tone: 0.06,
            topTone: 0.84,
            bellyTone: 0.02,
            u: 0.38,
          },
          {
            pos: [0.12, 0, 0.62],
            rx: 0.165,
            ry: 0.175,
            topScale: 1.12,
            bottomScale: 1.04,
            ridgeAmp: 0.022,
            tone: 0.09,
            topTone: 0.9,
            bellyTone: 0.04,
            u: 0.54,
          },
          {
            pos: [0.25, 0, 0.68],
            rx: 0.12,
            ry: 0.135,
            topScale: 1.1,
            bottomScale: 0.95,
            ridgeAmp: 0.024,
            tone: 0.14,
            topTone: 0.92,
            bellyTone: 0.06,
            u: 0.66,
          },
          {
            pos: [0.34, 0, 0.81],
            rx: 0.072,
            ry: 0.088,
            topScale: 1.12,
            bottomScale: 0.9,
            ridgeAmp: 0.02,
            tone: 0.18,
            topTone: 0.88,
            bellyTone: 0.08,
            u: 0.78,
          },
          {
            pos: [0.42, 0, 0.91],
            rx: 0.076,
            ry: 0.082,
            topScale: 1.06,
            bottomScale: 0.96,
            tone: 0.22,
            topTone: 0.9,
            bellyTone: 0.1,
            u: 0.87,
          },
          {
            pos: [0.51, 0, 0.88],
            rx: 0.052,
            ry: 0.056,
            topScale: 0.95,
            bottomScale: 0.92,
            tone: 0.26,
            topTone: 0.82,
            bellyTone: 0.12,
            u: 0.94,
          },
          {
            pos: [0.59, 0, 0.83],
            rx: 0.032,
            ry: 0.036,
            topScale: 0.92,
            bottomScale: 0.88,
            tone: 0.3,
            topTone: 0.76,
            bellyTone: 0.18,
            mat: MAT.body,
            topMat: MAT.body,
            bellyMat: MAT.horn,
            u: 1.0,
          },
        ];
  b.addSplineTube(torsoStations, {
    part: 0,
    sides: bodySides,
    subdiv: bodySubdiv,
    mat: MAT.body,
    topMat: MAT.crest,
    bellyMat: MAT.belly,
    dorsalCut: 0.78,
    bellyCut: -0.35,
    capStart: lod === 2 ? 'flat' : 'dome',
    capEnd: lod === 2 ? 'flat' : 'dome',
    domeRings: lod === 0 ? 2 : 1,
    creaseDeg: 58,
  });

  // Glossy inset eyes & cupped mobile ears (`LOD0` only for tiny details; `LOD1` keeps eyes).
  if (lod <= 1) {
    for (const side of [-1, 1] as const) {
      b.addEllipsoid([0.455, side * 0.062, 0.915], [0.022, 0.017, 0.02], {
        part: 0,
        segU: lod === 0 ? 10 : 6,
        segV: lod === 0 ? 6 : 4,
        tone: 0.06,
        mat: MAT.eye,
        ao: 0.85,
      });
      b.addAoAnchor([0.455, side * 0.056, 0.915], 0.032, 0.35);
    }
  }
  if (lod === 0) {
    for (const side of [-1, 1] as const) {
      b.addCamberedFoil(
        [
          {
            le: [0.39, side * 0.05, 0.945],
            te: [0.355, side * 0.052, 0.935],
            thick: 0.016,
            camber: 0.12,
            tone: 0.2,
            topTone: 0.32,
            mat: MAT.membrane,
            topMat: MAT.body,
            u: 0.0,
            ao: 0.75,
          },
          {
            le: [0.37, side * 0.115, 0.985],
            te: [0.325, side * 0.11, 0.965],
            thick: 0.01,
            camber: 0.1,
            tone: 0.28,
            topTone: 0.42,
            mat: MAT.membrane,
            topMat: MAT.body,
            u: 0.65,
          },
          {
            le: [0.345, side * 0.155, 1.005],
            te: [0.32, side * 0.148, 0.995],
            thick: 0.005,
            camber: 0.04,
            tone: 0.36,
            topTone: 0.48,
            mat: MAT.body,
            topMat: MAT.body,
            u: 1.0,
          },
        ],
        { part: 0, chordSegs: 3, upHint: [0.3, 0, 1], creaseDeg: 48 },
      );
    }
  }

  // Swept curved keratin horns with glowing crest tips.
  for (const side of [-1, 1] as const) {
    const hornStations: TubeStation[] =
      lod === 2
        ? [
            {
              pos: [0.41, side * 0.042, 0.95],
              rx: 0.022,
              ry: 0.02,
              tone: 0.6,
              mat: MAT.horn,
              u: 0.0,
            },
            {
              pos: [0.29, side * 0.1, 1.15],
              rx: 0.006,
              ry: 0.006,
              tone: 1.0,
              mat: MAT.crest,
              u: 1.0,
            },
          ]
        : [
            {
              pos: [0.41, side * 0.042, 0.95],
              rx: 0.022,
              ry: 0.02,
              tone: 0.55,
              topTone: 0.65,
              mat: MAT.horn,
              u: 0.0,
              ao: 0.72,
            },
            {
              pos: [0.37, side * 0.075, 1.03],
              rx: 0.017,
              ry: 0.015,
              tone: 0.72,
              topTone: 0.85,
              mat: MAT.horn,
              u: 0.45,
            },
            {
              pos: [0.31, side * 0.105, 1.11],
              rx: 0.011,
              ry: 0.01,
              tone: 0.9,
              topTone: 0.98,
              mat: MAT.horn,
              topMat: MAT.crest,
              u: 0.8,
            },
            {
              pos: [0.27, side * 0.095, 1.17],
              rx: 0.005,
              ry: 0.005,
              tone: 1.0,
              topTone: 1.0,
              mat: MAT.crest,
              u: 1.0,
            },
          ];
    b.addSplineTube(hornStations, {
      part: 0,
      sides: hornSides,
      subdiv: lod === 0 ? 2 : 1,
      upHint: [1, 0, 0],
      capStart: 'open',
      capEnd: lod === 2 ? 'flat' : 'dome',
      domeRings: 1,
      creaseDeg: 45,
    });
  }

  // 4 articulated 3-segment legs rooted deep inside shoulders/hips (z = 0.58) down to flat hooves at z = 0.0!
  const legs: readonly { x: number; y: number; part: number; front: boolean }[] = [
    { x: 0.17, y: -0.115, part: 1, front: true },
    { x: 0.17, y: 0.115, part: 2, front: true },
    { x: -0.24, y: -0.11, part: 3, front: false },
    { x: -0.24, y: 0.11, part: 4, front: false },
  ];
  for (const leg of legs) {
    const kneeX = leg.front ? leg.x + 0.025 : leg.x - 0.055;
    const ankleX = leg.front ? leg.x - 0.01 : leg.x - 0.03;
    const hoofX = leg.front ? leg.x + 0.015 : leg.x - 0.015;
    const legStations: TubeStation[] =
      lod === 0
        ? [
            {
              pos: [hoofX, leg.y * 1.04, 0.0],
              rx: 0.027,
              ry: 0.032,
              tone: 0.12,
              mat: MAT.horn,
              u: 1.0,
              ao: 0.72,
            },
            {
              pos: [hoofX, leg.y * 1.04, 0.042],
              rx: 0.022,
              ry: 0.025,
              tone: 0.14,
              mat: MAT.horn,
              u: 0.92,
              ao: 0.8,
            },
            {
              pos: [ankleX, leg.y * 1.03, 0.095],
              rx: 0.019,
              ry: 0.021,
              tone: 0.16,
              mat: MAT.body,
              u: 0.8,
            },
            {
              pos: [kneeX, leg.y * 1.0, 0.29],
              rx: 0.028,
              ry: 0.032,
              tone: 0.13,
              mat: MAT.body,
              u: 0.48,
            },
            {
              pos: [leg.x, leg.y * 0.92, 0.46],
              rx: 0.048,
              ry: 0.056,
              tone: 0.1,
              mat: MAT.body,
              u: 0.2,
            },
            {
              pos: [leg.x, leg.y * 0.78, 0.58],
              rx: 0.058,
              ry: 0.068,
              tone: 0.08,
              mat: MAT.body,
              u: 0.0,
              ao: 0.65,
            },
          ]
        : lod === 1
          ? [
              {
                pos: [hoofX, leg.y * 1.04, 0.0],
                rx: 0.026,
                ry: 0.03,
                tone: 0.12,
                mat: MAT.horn,
                u: 1.0,
                ao: 0.74,
              },
              {
                pos: [kneeX, leg.y * 1.0, 0.28],
                rx: 0.028,
                ry: 0.032,
                tone: 0.13,
                mat: MAT.body,
                u: 0.5,
              },
              {
                pos: [leg.x, leg.y * 0.82, 0.57],
                rx: 0.054,
                ry: 0.064,
                tone: 0.08,
                mat: MAT.body,
                u: 0.0,
                ao: 0.66,
              },
            ]
          : [
              {
                pos: [hoofX, leg.y * 1.04, 0.0],
                rx: 0.025,
                ry: 0.028,
                tone: 0.14,
                mat: MAT.horn,
                u: 1.0,
              },
              {
                pos: [leg.x, leg.y * 0.84, 0.56],
                rx: 0.05,
                ry: 0.058,
                tone: 0.08,
                mat: MAT.body,
                u: 0.0,
              },
            ];
    b.addSplineTube(legStations, {
      part: leg.part,
      sides: legSides,
      subdiv: lod === 0 ? 2 : 1,
      upHint: [1, 0, 0],
      capStart: 'flat',
      capEnd: lod === 0 ? 'dome' : 'open',
      domeRings: 1,
      creaseDeg: 48,
    });
    b.addAoAnchor([leg.x, leg.y * 0.95, 0.5], 0.085, 0.42);
  }

  // Sweeping counter-balance tail with sculpted bioluminescent plume (`part = 5`).
  const tailStations: TubeStation[] =
    lod === 2
      ? [
          { pos: [-0.35, 0, 0.58], rx: 0.042, ry: 0.042, tone: 0.35, mat: MAT.body, u: 0.0 },
          { pos: [-0.64, 0, 0.42], rx: 0.016, ry: 0.018, tone: 1.0, mat: MAT.crest, u: 1.0 },
        ]
      : [
          {
            pos: [-0.35, 0, 0.58],
            rx: 0.044,
            ry: 0.044,
            tone: 0.25,
            topTone: 0.65,
            mat: MAT.body,
            topMat: MAT.crest,
            u: 0.0,
            ao: 0.7,
          },
          {
            pos: [-0.46, 0, 0.54],
            rx: 0.028,
            ry: 0.03,
            tone: 0.48,
            topTone: 0.82,
            mat: MAT.body,
            topMat: MAT.crest,
            u: 0.4,
          },
          {
            pos: [-0.57, 0, 0.46],
            rx: 0.034,
            ry: 0.038,
            tone: 0.78,
            topTone: 0.96,
            mat: MAT.crest,
            u: 0.78,
          },
          {
            pos: [-0.66, 0, 0.41],
            rx: 0.012,
            ry: 0.014,
            tone: 0.95,
            topTone: 1.0,
            mat: MAT.crest,
            u: 1.0,
          },
        ];
  b.addSplineTube(tailStations, {
    part: 5,
    sides: tailSides,
    subdiv: lod === 0 ? 2 : 1,
    capStart: 'open',
    capEnd: lod === 2 ? 'flat' : 'dome',
    domeRings: 1,
    creaseDeg: 58,
  });
  b.addAoAnchor([-0.36, 0, 0.56], 0.07, 0.35);

  b.finishSpeciesMesh(0.28, true);
}
