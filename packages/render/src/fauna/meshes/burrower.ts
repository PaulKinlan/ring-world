import type { FaunaLodLevel } from '../types.ts';
import type { SculptMeshBuilder } from './sculpt-builder.ts';
import { type FoilStation, MAT, type TubeStation } from './sculpt-math.ts';
// ============================================================================
// 4. BURROWER (planId = 3) — Overlapping beveled chitin plates & grounded legs
// ============================================================================
export function buildBurrower(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const bodySides = lod === 0 ? 16 : lod === 1 ? 8 : 6;
  const legSides = lod === 0 ? 8 : lod === 1 ? 4 : 3;

  // Inner armored body core (holds legs & plates solidly together with zero gaps).
  b.addSplineTube(
    [
      {
        pos: [-0.32, 0, 0.22],
        rx: 0.16,
        ry: 0.105,
        topScale: 1.15,
        bottomScale: 0.65,
        tone: 0.12,
        topTone: 0.72,
        bellyTone: 0.06,
        u: 0.15,
      },
      {
        pos: [-0.08, 0, 0.24],
        rx: 0.215,
        ry: 0.135,
        topScale: 1.2,
        bottomScale: 0.62,
        tone: 0.08,
        topTone: 0.84,
        bellyTone: 0.04,
        u: 0.45,
      },
      {
        pos: [0.18, 0, 0.23],
        rx: 0.195,
        ry: 0.125,
        topScale: 1.15,
        bottomScale: 0.65,
        tone: 0.12,
        topTone: 0.88,
        bellyTone: 0.06,
        u: 0.72,
      },
      {
        pos: [0.36, 0, 0.2],
        rx: 0.135,
        ry: 0.09,
        topScale: 1.05,
        bottomScale: 0.7,
        tone: 0.22,
        topTone: 0.84,
        bellyTone: 0.1,
        u: 0.9,
      },
      {
        pos: [0.47, 0, 0.17],
        rx: 0.065,
        ry: 0.048,
        tone: 0.35,
        topTone: 0.9,
        bellyTone: 0.15,
        u: 1.0,
      },
    ],
    {
      part: 0,
      sides: bodySides,
      subdiv: lod === 0 ? 2 : 1,
      mat: MAT.body,
      topMat: lod === 2 ? MAT.crest : MAT.trim,
      bellyMat: MAT.belly,
      dorsalCut: 0.65,
      bellyCut: -0.2,
      capStart: lod === 2 ? 'flat' : 'dome',
      capEnd: lod === 2 ? 'flat' : 'dome',
      domeRings: lod === 0 ? 2 : 1,
      creaseDeg: 50,
    },
  );

  // Overlapping beveled dorsal chitin carapace plates (`LOD0`: 5 plates, `LOD1`: 3, `LOD2`: 0 —
  // at > 90 m individual overlapping plates are sub-pixel so LOD2 uses the vaulted core directly).
  const plateCount = lod === 0 ? 5 : lod === 1 ? 3 : 0;
  const plateSides = lod === 0 ? 14 : 8;
  for (let i = 0; i < plateCount; i++) {
    const f = i / Math.max(1, plateCount - 1);
    const xFront = 0.34 - f * 0.54;
    const xBack = xFront - 0.155;
    const bulge = Math.sin(Math.PI * (0.15 + 0.75 * f));
    const ry = 0.155 + 0.095 * bulge;
    const rz = 0.105 + 0.065 * bulge;
    const zBase = 0.22 + 0.045 * bulge;
    b.addSplineTube(
      [
        {
          pos: [xBack, 0, zBase + 0.014],
          rx: ry * 1.03,
          ry: rz * 1.02,
          topScale: 1.18,
          bottomScale: 0.32,
          superExp: 0.78,
          ridgeAmp: 0.014,
          tone: 0.18,
          topTone: 0.88,
          bellyTone: 0.1,
          mat: MAT.trim,
          topMat: MAT.emissive,
          bellyMat: MAT.trim,
          u: 1 - f,
          ao: 0.76,
        },
        {
          pos: [0.5 * (xFront + xBack), 0, zBase + 0.018],
          rx: ry * 1.01,
          ry: rz * 1.0,
          topScale: 1.16,
          bottomScale: 0.3,
          superExp: 0.78,
          ridgeAmp: 0.012,
          tone: 0.12,
          topTone: 0.62,
          bellyTone: 0.08,
          mat: MAT.body,
          topMat: MAT.crest,
          bellyMat: MAT.trim,
          u: 1 - f,
        },
        {
          pos: [xFront, 0, zBase],
          rx: ry * 0.92,
          ry: rz * 0.9,
          topScale: 1.1,
          bottomScale: 0.28,
          superExp: 0.78,
          tone: 0.1,
          topTone: 0.55,
          bellyTone: 0.08,
          mat: MAT.body,
          topMat: MAT.body,
          bellyMat: MAT.trim,
          u: 1 - f,
          ao: 0.65,
        },
      ],
      {
        part: 0,
        sides: plateSides,
        subdiv: 1,
        capStart: 'flat',
        capEnd: 'flat',
        dorsalCut: 0.84,
        bellyCut: -0.25,
        creaseDeg: 34,
      },
    );
    b.addAoAnchor([xFront, 0, zBase + rz * 0.6], 0.07, 0.38);
  }

  // Sculpted armored head visor eyes & curved pincer mandibles (`horn`).
  for (const side of [-1, 1] as const) {
    if (lod === 0) {
      b.addEllipsoid([0.41, side * 0.082, 0.215], [0.022, 0.016, 0.018], {
        part: 0,
        segU: 10,
        segV: 6,
        tone: 0.06,
        mat: MAT.eye,
      });
    }
    if (lod <= 1) {
      b.addSplineTube(
        [
          {
            pos: [0.44, side * 0.048, 0.165],
            rx: 0.022,
            ry: 0.018,
            tone: 0.45,
            mat: MAT.horn,
            u: 0.0,
          },
          {
            pos: [0.53, side * 0.072, 0.145],
            rx: 0.016,
            ry: 0.014,
            tone: 0.62,
            mat: MAT.horn,
            u: 0.55,
          },
          {
            pos: [0.58, side * 0.036, 0.135],
            rx: 0.007,
            ry: 0.006,
            tone: 0.78,
            mat: MAT.horn,
            u: 1.0,
          },
        ],
        {
          part: 0,
          sides: lod === 0 ? 8 : 4,
          subdiv: 1,
          upHint: [0, 0, 1],
          capStart: 'open',
          capEnd: 'dome',
          domeRings: 1,
          creaseDeg: 40,
        },
      );
    }
  }

  // Twin heavy curved digging fore-spades (`part 1` left, `part 2` right) rooted in shoulders.
  for (const side of [-1, 1] as const) {
    const part = side < 0 ? 1 : 2;
    const spadeStations: FoilStation[] =
      lod === 2
        ? [
            {
              le: [0.36, side * 0.14, 0.155],
              te: [0.22, side * 0.13, 0.16],
              thick: 0.028,
              camber: 0.08,
              tone: 0.45,
              topTone: 0.65,
              mat: MAT.horn,
              topMat: MAT.horn,
              u: 0.0,
            },
            {
              le: [0.59, side * 0.27, 0.08],
              te: [0.45, side * 0.27, 0.09],
              thick: 0.01,
              camber: 0.06,
              tone: 0.78,
              topTone: 0.96,
              mat: MAT.horn,
              topMat: MAT.crest,
              u: 1.0,
            },
          ]
        : [
            {
              le: [0.36, side * 0.14, 0.155],
              te: [0.22, side * 0.13, 0.16],
              thick: 0.03,
              camber: 0.1,
              tone: 0.35,
              topTone: 0.55,
              mat: MAT.trim,
              topMat: MAT.body,
              u: 0.0,
              ao: 0.72,
            },
            {
              le: [0.52, side * 0.24, 0.115],
              te: [0.35, side * 0.23, 0.125],
              thick: 0.022,
              camber: 0.12,
              tone: 0.58,
              topTone: 0.82,
              mat: MAT.horn,
              topMat: MAT.horn,
              u: 0.6,
            },
            {
              le: [0.6, side * 0.27, 0.075],
              te: [0.47, side * 0.28, 0.085],
              thick: 0.01,
              camber: 0.08,
              tone: 0.78,
              topTone: 0.96,
              mat: MAT.horn,
              topMat: MAT.crest,
              u: 1.0,
            },
          ];
    b.addCamberedFoil(spadeStations, {
      part,
      chordSegs: lod === 0 ? 4 : 2,
      spanSubdiv: 1,
      upHint: [0, 0, 1],
      creaseDeg: 38,
      capRoot: false,
      capTip: true,
    });
  }

  // Segmented rear armored abdomen (`part = 5`) overlapping rear carapace cleanly.
  b.addSplineTube(
    lod === 2
      ? [
          {
            pos: [-0.56, 0, 0.18],
            rx: 0.052,
            ry: 0.045,
            tone: 0.55,
            topTone: 0.95,
            mat: MAT.body,
            topMat: MAT.crest,
            u: 0.0,
          },
          {
            pos: [-0.3, 0, 0.23],
            rx: 0.165,
            ry: 0.11,
            tone: 0.15,
            topTone: 0.72,
            mat: MAT.body,
            topMat: MAT.crest,
            u: 1.0,
          },
        ]
      : [
          {
            pos: [-0.57, 0, 0.18],
            rx: 0.048,
            ry: 0.042,
            superExp: 0.82,
            tone: 0.52,
            topTone: 0.95,
            bellyTone: 0.18,
            mat: MAT.body,
            topMat: MAT.emissive,
            bellyMat: MAT.belly,
            u: 0.0,
          },
          {
            pos: [-0.45, 0, 0.21],
            rx: 0.115,
            ry: 0.088,
            topScale: 1.15,
            bottomScale: 0.6,
            superExp: 0.82,
            tone: 0.3,
            topTone: 0.84,
            bellyTone: 0.1,
            mat: MAT.body,
            topMat: MAT.crest,
            bellyMat: MAT.belly,
            u: 0.5,
          },
          {
            pos: [-0.3, 0, 0.23],
            rx: 0.165,
            ry: 0.11,
            topScale: 1.15,
            bottomScale: 0.62,
            superExp: 0.82,
            tone: 0.15,
            topTone: 0.72,
            bellyTone: 0.08,
            mat: MAT.body,
            topMat: MAT.crest,
            bellyMat: MAT.belly,
            u: 1.0,
          },
        ],
    {
      part: 5,
      sides: lod === 0 ? 14 : lod === 1 ? 8 : 5,
      subdiv: lod === 0 ? 2 : 1,
      capStart: lod === 2 ? 'flat' : 'dome',
      capEnd: 'open',
      dorsalCut: 0.78,
      bellyCut: -0.25,
      creaseDeg: 38,
    },
  );

  // 6 articulated 3-segment armored legs rooted inside lower hull (`z = 0.22`) down to `z = 0.0`!
  const skitterLegs: readonly [number, number, number][] = [
    [0.14, -1, 1],
    [-0.04, -1, 3],
    [-0.22, -1, 1],
    [0.14, 1, 2],
    [-0.04, 1, 4],
    [-0.22, 1, 2],
  ];
  for (const [lx, side, part] of skitterLegs) {
    const legStations: TubeStation[] =
      lod === 0
        ? [
            {
              pos: [lx, side * 0.315, 0.0],
              rx: 0.015,
              ry: 0.016,
              tone: 0.42,
              mat: MAT.horn,
              u: 1.0,
              ao: 0.75,
            },
            {
              pos: [lx, side * 0.315, 0.045],
              rx: 0.017,
              ry: 0.019,
              tone: 0.36,
              mat: MAT.horn,
              u: 0.82,
            },
            {
              pos: [lx, side * 0.28, 0.185],
              rx: 0.026,
              ry: 0.028,
              tone: 0.26,
              mat: MAT.trim,
              u: 0.42,
            },
            {
              pos: [lx, side * 0.16, 0.225],
              rx: 0.032,
              ry: 0.034,
              tone: 0.18,
              mat: MAT.body,
              u: 0.0,
              ao: 0.62,
            },
          ]
        : lod === 1
          ? [
              {
                pos: [lx, side * 0.315, 0.0],
                rx: 0.016,
                ry: 0.017,
                tone: 0.4,
                mat: MAT.horn,
                u: 1.0,
              },
              {
                pos: [lx, side * 0.28, 0.18],
                rx: 0.025,
                ry: 0.027,
                tone: 0.26,
                mat: MAT.trim,
                u: 0.45,
              },
              {
                pos: [lx, side * 0.16, 0.225],
                rx: 0.032,
                ry: 0.034,
                tone: 0.18,
                mat: MAT.body,
                u: 0.0,
              },
            ]
          : [
              {
                pos: [lx, side * 0.31, 0.0],
                rx: 0.018,
                ry: 0.018,
                tone: 0.35,
                mat: MAT.horn,
                u: 1.0,
              },
              {
                pos: [lx, side * 0.16, 0.22],
                rx: 0.03,
                ry: 0.03,
                tone: 0.18,
                mat: MAT.body,
                u: 0.0,
              },
            ];
    b.addSplineTube(legStations, {
      part,
      sides: legSides,
      subdiv: lod === 0 ? 2 : 1,
      upHint: [1, 0, 0],
      capStart: 'flat',
      capEnd: lod === 0 ? 'dome' : 'open',
      domeRings: 1,
      creaseDeg: 40,
    });
    b.addAoAnchor([lx, side * 0.19, 0.21], 0.06, 0.42);
  }

  b.finishSpeciesMesh(0.32, true);
}
