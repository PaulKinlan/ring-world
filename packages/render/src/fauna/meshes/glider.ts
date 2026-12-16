import type { FaunaLodLevel } from '../types.ts';
import type { SculptMeshBuilder } from './sculpt-builder.ts';
import { MAT } from './sculpt-math.ts';
// ============================================================================
// 2. GLIDER (planId = 1) — Streamlined avian/raptor soarer with feathered wings
// ============================================================================
export function buildGlider(b: SculptMeshBuilder, lod: FaunaLodLevel): void {
  b.beginSpeciesMesh();
  const bodySides = lod === 0 ? 18 : lod === 1 ? 10 : 6;
  const chordSegs = lod === 0 ? 5 : lod === 1 ? 3 : 2;
  const spanSubdiv = lod === 0 ? 2 : 1;

  // Sleek aerodynamic avian torso, deep breast keel, streamlined neck, and raptor head.
  b.addSplineTube(
    [
      {
        pos: [-0.39, 0, 0.0],
        rx: 0.034,
        ry: 0.026,
        tone: 0.2,
        topTone: 0.72,
        bellyTone: 0.08,
        u: 0.06,
      },
      {
        pos: [-0.22, 0, 0.008],
        rx: 0.078,
        ry: 0.062,
        topScale: 0.95,
        bottomScale: 1.12,
        tone: 0.1,
        topTone: 0.78,
        bellyTone: 0.04,
        u: 0.25,
      },
      {
        pos: [0.02, 0, 0.014],
        rx: 0.098,
        ry: 0.084,
        topScale: 0.92,
        bottomScale: 1.24,
        ridgeAmp: 0.012,
        tone: 0.08,
        topTone: 0.85,
        bellyTone: 0.03,
        u: 0.48,
      },
      {
        pos: [0.22, 0, 0.026],
        rx: 0.078,
        ry: 0.068,
        topScale: 1.0,
        bottomScale: 1.12,
        tone: 0.14,
        topTone: 0.9,
        bellyTone: 0.06,
        u: 0.68,
      },
      {
        pos: [0.35, 0, 0.044],
        rx: 0.048,
        ry: 0.046,
        topScale: 1.08,
        bottomScale: 0.95,
        ridgeAmp: 0.015,
        tone: 0.22,
        topTone: 0.94,
        bellyTone: 0.1,
        u: 0.84,
      },
      {
        pos: [0.45, 0, 0.05],
        rx: 0.044,
        ry: 0.042,
        topScale: 1.05,
        bottomScale: 0.92,
        tone: 0.28,
        topTone: 0.96,
        bellyTone: 0.14,
        u: 0.95,
      },
    ],
    {
      part: 0,
      sides: bodySides,
      subdiv: lod === 0 ? 2 : 1,
      mat: MAT.body,
      topMat: MAT.crest,
      bellyMat: MAT.belly,
      dorsalCut: 0.74,
      bellyCut: -0.28,
      creaseDeg: 58,
    },
  );

  // Curved raptor beak (`horn`) rooted smoothly into the head.
  b.addSplineTube(
    [
      { pos: [0.45, 0, 0.048], rx: 0.026, ry: 0.026, tone: 0.35, mat: MAT.horn, u: 0.0 },
      { pos: [0.53, 0, 0.044], rx: 0.016, ry: 0.018, tone: 0.48, mat: MAT.horn, u: 0.55 },
      { pos: [0.59, 0, 0.026], rx: 0.005, ry: 0.006, tone: 0.62, mat: MAT.horn, u: 1.0 },
    ],
    {
      part: 0,
      sides: lod === 0 ? 10 : 6,
      subdiv: 1,
      capStart: 'open',
      capEnd: 'dome',
      domeRings: 1,
      creaseDeg: 44,
    },
  );

  // Glossy forward-angled eyes (LOD0 & LOD1).
  if (lod <= 1) {
    for (const side of [-1, 1] as const) {
      b.addEllipsoid([0.445, side * 0.036, 0.06], [0.015, 0.012, 0.014], {
        part: 0,
        segU: lod === 0 ? 10 : 6,
        segV: lod === 0 ? 6 : 4,
        tone: 0.05,
        mat: MAT.eye,
      });
    }
  }

  // Swept cambered soaring wings (`part 1` left, `part 2` right) rooted solidly inside chest (`|y| = 0.05`).
  for (const side of [-1, 1] as const) {
    const part = side < 0 ? 1 : 2;
    b.addCamberedFoil(
      [
        {
          le: [0.22, side * 0.055, 0.022],
          te: [-0.2, side * 0.055, 0.01],
          thick: 0.036,
          camber: 0.09,
          tone: 0.1,
          topTone: 0.25,
          mat: MAT.body,
          topMat: MAT.body,
          u: 0.0,
          ao: 0.68,
        },
        {
          le: [0.18, side * 0.32, 0.048],
          te: [-0.22, side * 0.32, 0.028],
          thick: 0.028,
          camber: 0.085,
          tone: 0.16,
          topTone: 0.42,
          mat: MAT.membrane,
          topMat: MAT.body,
          u: 0.32,
        },
        {
          le: [0.06, side * 0.62, 0.082],
          te: [-0.28, side * 0.62, 0.064],
          thick: 0.019,
          camber: 0.07,
          tone: 0.34,
          topTone: 0.72,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.65,
        },
        {
          le: [-0.14, side * 0.9, 0.118],
          te: [-0.36, side * 0.88, 0.105],
          thick: 0.011,
          camber: 0.05,
          tone: 0.68,
          topTone: 0.94,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 0.92,
        },
        {
          le: [-0.26, side * 1.04, 0.138],
          te: [-0.39, side * 1.01, 0.132],
          thick: 0.006,
          camber: 0.03,
          tone: 0.88,
          topTone: 1.0,
          mat: MAT.crest,
          topMat: MAT.crest,
          u: 1.0,
        },
      ],
      {
        part,
        chordSegs,
        spanSubdiv,
        upHint: [0, 0, 1],
        creaseDeg: 48,
        capRoot: false,
        capTip: true,
      },
    );
    b.addAoAnchor([0.02, side * 0.09, 0.015], 0.08, 0.38);

    // Sculpted fanned primary wingtip feathers (`LOD0`: 4 feathers, `LOD1`: 2 feathers).
    const featherCount = lod === 0 ? 4 : lod === 1 ? 2 : 0;
    for (let f = 0; f < featherCount; f++) {
      const frac = f / Math.max(1, featherCount - 1);
      const rootX = -0.14 - frac * 0.17;
      const rootY = side * (0.86 - frac * 0.08);
      const rootZ = 0.114 - frac * 0.012;
      const tipX = rootX - 0.12 - frac * 0.06;
      const tipY = side * (1.14 - frac * 0.12);
      const tipZ = rootZ + 0.036 - frac * 0.01;
      b.addCamberedFoil(
        [
          {
            le: [rootX + 0.024, rootY, rootZ],
            te: [rootX - 0.024, rootY, rootZ],
            thick: 0.008,
            camber: 0.04,
            tone: 0.72,
            topTone: 0.92,
            mat: MAT.membrane,
            topMat: MAT.crest,
            u: 0.85,
          },
          {
            le: [tipX + 0.01, tipY, tipZ],
            te: [tipX - 0.01, tipY, tipZ],
            thick: 0.004,
            camber: 0.02,
            tone: 0.92,
            topTone: 1.0,
            mat: MAT.crest,
            topMat: MAT.crest,
            u: 1.0,
          },
        ],
        {
          part,
          chordSegs: 2,
          spanSubdiv: 1,
          upHint: [0, 0, 1],
          creaseDeg: 44,
          capRoot: false,
          capTip: true,
        },
      );
    }
  }

  // Sculpted fanned tail feathers (`part = 5`), rooted smoothly into the rear torso.
  const tailPlumes = lod === 0 ? 5 : lod === 1 ? 3 : 2;
  for (let i = 0; i < tailPlumes; i++) {
    const spread = (i / Math.max(1, tailPlumes - 1)) * 2 - 1;
    const tipY = spread * 0.25;
    const tipX = -0.62 + Math.abs(spread) * 0.06;
    const tipZ = 0.025 + Math.abs(spread) * 0.028;
    const halfW = lod === 0 ? 0.036 : 0.055;
    b.addCamberedFoil(
      [
        {
          le: [-0.34, spread * 0.02 + halfW * 0.5, 0.004],
          te: [-0.34, spread * 0.02 - halfW * 0.5, 0.002],
          thick: 0.012,
          camber: 0.04,
          tone: 0.4,
          topTone: 0.72,
          mat: MAT.body,
          topMat: MAT.crest,
          u: 0.1,
        },
        {
          le: [tipX, tipY + halfW, tipZ],
          te: [tipX, tipY - halfW, tipZ],
          thick: 0.005,
          camber: 0.02,
          tone: 0.78,
          topTone: 1.0,
          mat: MAT.membrane,
          topMat: MAT.crest,
          u: 1.0,
        },
      ],
      {
        part: 5,
        chordSegs: lod === 0 ? 3 : 2,
        spanSubdiv: 1,
        upHint: [0, 0, 1],
        creaseDeg: 45,
        capRoot: false,
        capTip: true,
      },
    );
  }

  b.finishSpeciesMesh(0);
}
