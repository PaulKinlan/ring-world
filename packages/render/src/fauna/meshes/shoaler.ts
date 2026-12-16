import type { FaunaLodLevel } from '../types.ts';
import type { SculptMeshBuilder } from './sculpt-builder.ts';
import { MAT } from './sculpt-math.ts';
// ============================================================================
// 3. SHOALER (planId = 2) — Smooth hydrofoil swimmer with curved fins & fluke
// ============================================================================
export function buildShoaler(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const bodySides = lod === 0 ? 20 : lod === 1 ? 12 : 6;
  const tailSides = lod === 0 ? 14 : lod === 1 ? 8 : 5;
  const chordSegs = lod === 0 ? 4 : lod === 1 ? 3 : 2;

  // Hydrodynamic teardrop body (`x: -0.26..+0.52`) with sculpted gill flare and dorsal ridge.
  b.addSplineTube(
    [
      {
        pos: [-0.26, 0, 0.0],
        rx: 0.058,
        ry: 0.078,
        topScale: 1.04,
        bottomScale: 0.96,
        ridgeAmp: 0.01,
        tone: 0.18,
        topTone: 0.84,
        bellyTone: 0.05,
        u: 0.3,
      },
      {
        pos: [-0.08, 0, 0.008],
        rx: 0.102,
        ry: 0.132,
        topScale: 1.06,
        bottomScale: 0.96,
        ridgeAmp: 0.016,
        tone: 0.08,
        topTone: 0.88,
        bellyTone: 0.03,
        u: 0.48,
      },
      {
        pos: [0.12, 0, 0.012],
        rx: 0.122,
        ry: 0.146,
        topScale: 1.05,
        bottomScale: 1.02,
        ridgeAmp: 0.014,
        tone: 0.06,
        topTone: 0.92,
        bellyTone: 0.02,
        u: 0.66,
      },
      {
        pos: [0.28, 0, 0.008],
        rx: 0.098,
        ry: 0.114,
        topScale: 1.02,
        bottomScale: 0.98,
        tone: 0.1,
        topTone: 0.88,
        bellyTone: 0.04,
        u: 0.8,
      },
      {
        pos: [0.42, 0, 0.002],
        rx: 0.052,
        ry: 0.062,
        topScale: 0.98,
        bottomScale: 0.94,
        tone: 0.18,
        topTone: 0.84,
        bellyTone: 0.08,
        u: 0.92,
      },
      {
        pos: [0.52, 0, 0.0],
        rx: 0.018,
        ry: 0.022,
        tone: 0.28,
        topTone: 0.86,
        bellyTone: 0.14,
        u: 1.0,
      },
    ],
    {
      part: 0,
      sides: bodySides,
      subdiv: lod === 0 ? 2 : 1,
      mat: MAT.body,
      topMat: MAT.crest,
      bellyMat: MAT.belly,
      dorsalCut: 0.72,
      bellyCut: -0.32,
      capStart: 'open',
      capEnd: 'dome',
      creaseDeg: 60,
    },
  );

  // Seamless tapered caudal peduncle (`part = 5`, matches torso cross-section at `x = -0.26`).
  b.addSplineTube(
    [
      {
        pos: [-0.54, 0, 0.0],
        rx: 0.018,
        ry: 0.032,
        tone: 0.56,
        topTone: 0.96,
        bellyTone: 0.28,
        u: 0.04,
      },
      {
        pos: [-0.4, 0, 0.0],
        rx: 0.034,
        ry: 0.052,
        tone: 0.34,
        topTone: 0.88,
        bellyTone: 0.14,
        u: 0.16,
      },
      {
        pos: [-0.26, 0, 0.0],
        rx: 0.058,
        ry: 0.078,
        topScale: 1.04,
        bottomScale: 0.96,
        ridgeAmp: 0.01,
        tone: 0.18,
        topTone: 0.84,
        bellyTone: 0.05,
        u: 0.3,
      },
    ],
    {
      part: 5,
      sides: tailSides,
      subdiv: lod === 0 ? 2 : 1,
      mat: MAT.body,
      topMat: MAT.crest,
      bellyMat: MAT.belly,
      dorsalCut: 0.72,
      bellyCut: -0.32,
      capStart: 'dome',
      capEnd: 'open',
      creaseDeg: 60,
    },
  );

  // Glossy lateral eyes + sculpted gill operculum ridges (LOD0 & LOD1).
  if (lod <= 1) {
    for (const side of [-1, 1] as const) {
      b.addEllipsoid([0.365, side * 0.068, 0.028], [0.022, 0.016, 0.022], {
        part: 0,
        segU: lod === 0 ? 10 : 6,
        segV: lod === 0 ? 6 : 4,
        tone: 0.05,
        mat: MAT.eye,
      });
      if (lod === 0) {
        // Subtle lateral bioluminescent gill-ridge bar (`crest`).
        b.addSplineTube(
          [
            {
              pos: [0.23, side * 0.104, 0.05],
              rx: 0.008,
              ry: 0.009,
              tone: 0.85,
              mat: MAT.crest,
              u: 0.75,
            },
            {
              pos: [0.26, side * 0.112, 0.0],
              rx: 0.01,
              ry: 0.01,
              tone: 0.92,
              mat: MAT.crest,
              u: 0.78,
            },
            {
              pos: [0.22, side * 0.095, -0.055],
              rx: 0.008,
              ry: 0.009,
              tone: 0.78,
              mat: MAT.crest,
              u: 0.74,
            },
          ],
          {
            part: 0,
            sides: 6,
            upHint: [1, 0, 0],
            capStart: 'dome',
            capEnd: 'dome',
            domeRings: 1,
            creaseDeg: 55,
          },
        );
      }
    }
  }

  // Sweeping curved dorsal sail fin (`membrane` with `crest` leading edge).
  b.addCamberedFoil(
    [
      {
        le: [0.12, 0, 0.12],
        te: [-0.2, 0, 0.08],
        thick: 0.022,
        camber: 0.0,
        tone: 0.58,
        topTone: 0.82,
        mat: MAT.membrane,
        topMat: MAT.crest,
        u: 0.0,
        ao: 0.74,
      },
      {
        le: [-0.04, 0, 0.23],
        te: [-0.24, 0, 0.17],
        thick: 0.014,
        camber: 0.0,
        tone: 0.82,
        topTone: 0.94,
        mat: MAT.membrane,
        topMat: MAT.crest,
        u: 0.55,
      },
      {
        le: [-0.22, 0, 0.33],
        te: [-0.31, 0, 0.29],
        thick: 0.007,
        camber: 0.0,
        tone: 0.96,
        topTone: 1.0,
        mat: MAT.crest,
        topMat: MAT.crest,
        u: 1.0,
      },
    ],
    {
      part: 0,
      chordSegs,
      spanSubdiv: lod === 0 ? 2 : 1,
      upHint: [0, 1, 0],
      creaseDeg: 48,
      capRoot: false,
      capTip: true,
    },
  );

  // Paired curved pectoral hydrofoils (`part 1` left, `part 2` right) + small pelvic fins (`LOD0/1`).
  for (const side of [-1, 1] as const) {
    const part = side < 0 ? 1 : 2;
    b.addCamberedFoil(
      [
        {
          le: [0.16, side * 0.085, -0.025],
          te: [-0.02, side * 0.075, -0.032],
          thick: 0.018,
          camber: 0.06,
          tone: 0.42,
          topTone: 0.72,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.0,
          ao: 0.72,
        },
        {
          le: [0.02, side * 0.23, -0.055],
          te: [-0.14, side * 0.21, -0.062],
          thick: 0.011,
          camber: 0.05,
          tone: 0.72,
          topTone: 0.9,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.55,
        },
        {
          le: [-0.12, side * 0.36, -0.088],
          te: [-0.24, side * 0.33, -0.092],
          thick: 0.006,
          camber: 0.02,
          tone: 0.94,
          topTone: 1.0,
          mat: MAT.crest,
          topMat: MAT.crest,
          u: 1.0,
        },
      ],
      {
        part,
        chordSegs,
        spanSubdiv: lod === 0 ? 2 : 1,
        upHint: [0, 0, 1],
        creaseDeg: 46,
        capRoot: false,
        capTip: true,
      },
    );
    b.addAoAnchor([0.08, side * 0.1, -0.028], 0.06, 0.35);

    if (lod <= 1) {
      b.addCamberedFoil(
        [
          {
            le: [-0.08, side * 0.055, -0.095],
            te: [-0.2, side * 0.045, -0.088],
            thick: 0.01,
            camber: 0.03,
            tone: 0.5,
            topTone: 0.8,
            mat: MAT.membrane,
            topMat: MAT.crest,
            u: 0.0,
          },
          {
            le: [-0.2, side * 0.15, -0.145],
            te: [-0.28, side * 0.135, -0.138],
            thick: 0.005,
            camber: 0.02,
            tone: 0.86,
            topTone: 0.98,
            mat: MAT.crest,
            topMat: MAT.crest,
            u: 1.0,
          },
        ],
        {
          part: 0,
          chordSegs: 2,
          spanSubdiv: 1,
          upHint: [0, 0, 1],
          creaseDeg: 45,
          capRoot: false,
          capTip: true,
        },
      );
    }
  }

  // Sweeping crescent forked caudal fluke (upper + lower lobes, `part = 5`).
  for (const lobe of [-1, 1] as const) {
    b.addCamberedFoil(
      [
        {
          le: [-0.5, 0, lobe * 0.008],
          te: [-0.58, 0, lobe * 0.005],
          thick: 0.018,
          camber: 0.0,
          tone: 0.65,
          topTone: 0.86,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.0,
        },
        {
          le: [-0.57, 0, lobe * 0.12],
          te: [-0.66, 0, lobe * 0.1],
          thick: 0.011,
          camber: 0.0,
          tone: 0.86,
          topTone: 0.96,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.55,
        },
        {
          le: [-0.67, 0, lobe * 0.23],
          te: [-0.73, 0, lobe * 0.21],
          thick: 0.005,
          camber: 0.0,
          tone: 0.98,
          topTone: 1.0,
          mat: MAT.crest,
          topMat: MAT.crest,
          u: 1.0,
        },
      ],
      {
        part: 5,
        chordSegs,
        spanSubdiv: lod === 0 ? 2 : 1,
        upHint: [0, 1, 0],
        creaseDeg: 48,
        capRoot: false,
        capTip: true,
      },
    );
  }

  b.finishSpeciesMesh(0);
}
