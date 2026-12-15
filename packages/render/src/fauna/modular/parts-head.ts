// Parametric skull, multi-eye sensor array, cranial crest/horn/antler/frill/antenna, and
// cranial bioluminescence emitter (`#5675`).
import { FAUNA_MATERIAL_ID, type FaunaMaterialId, type MorphologyGenome } from '../types.ts';
import type { BodyMountPoints, LodBudget } from './parts-body.ts';
import {
  addEllipsoid,
  addPlate,
  addSplineTube,
  clamp,
  type SplineMeshBuilder,
  type TubeStation,
  type Vec3,
} from './spline-kit.ts';

const MAT = FAUNA_MATERIAL_ID;

// Keep both endpoints when collapsing thin silhouettes to a triangular frustum.
function taper(compact: boolean, stations: [TubeStation, TubeStation, TubeStation]) {
  return compact ? [stations[0], stations[2]] : stations;
}

/** Emits skull, beak/snout/visor, 2/4/6 recessed eyes, cranial crests, and biolum bulbs. */
export function buildHeadAndSensors(
  b: SplineMeshBuilder,
  genome: MorphologyGenome,
  mounts: BodyMountPoints,
  lod: LodBudget,
): void {
  const { bodyPlan, headProfile, surfaceMaterial } = genome;
  const scale = clamp(headProfile.headScale, 0.09, 0.3);
  const rx = scale * (headProfile.skullShape === 'domed' ? 0.52 : 0.62);
  const ry = scale * (headProfile.skullShape === 'domed' ? 0.48 : 0.4);
  const rz = scale * (headProfile.skullShape === 'crested' ? 0.46 : 0.38);

  const center: Vec3 = [mounts.headPos[0] + rx * 0.45, 0, mounts.headPos[2] + rz * 0.12];
  const baseMat: FaunaMaterialId = bodyPlan === 'construct' ? MAT.trim : MAT.body;
  const topMat: FaunaMaterialId =
    headProfile.skullShape === 'crested'
      ? MAT.crest
      : bodyPlan === 'construct'
        ? MAT.trim
        : MAT.body;

  // 1. Primary cranium shell.
  addEllipsoid(b, center, [rx, ry, rz], {
    part: 0,
    segU: lod.headSegU,
    segV: lod.headSegV,
    tone: 0.34,
    topTone: 0.56,
    mat: baseMat,
    topMat,
    pitch: -0.08,
    uStart: 0.02,
    uEnd: 0.16,
  });

  const grazer = bodyPlan === 'grazer';
  const compact = lod.lod === 2 && (grazer || bodyPlan === 'glider' || bodyPlan === 'burrower');
  if (grazer && lod.lod < 2) {
    for (const side of [-1, 1]) {
      addSplineTube(
        b,
        [
          {
            pos: [center[0] - rx * 0.32, side * ry * 0.56, center[2] + rz * 0.32],
            rx: rz * 0.16,
            ry: rz * 0.19,
            tone: 0.32,
            u: 0.1,
          },
          {
            pos: [center[0] - rx * 0.58, side * ry * 1.12, center[2] + rz * 0.65],
            rx: rz * 0.12,
            ry: rz * 0.38,
            tone: 0.48,
            u: 0.12,
          },
          {
            pos: [center[0] - rx * 0.92, side * ry * 1.54, center[2] + rz * 1.15],
            rx: 0.003,
            ry: 0.005,
            tone: 0.64,
            u: 0.15,
          },
        ],
        {
          part: 0,
          sides: lod.lod === 0 ? 6 : 3,
          subdiv: 1,
          capStart: 'flat',
          capEnd: 'flat',
          mat: MAT.membrane,
        },
      );
    }
  }

  // 2. Shape-specific facial muzzle / beak / visor / crest brow.
  if (headProfile.skullShape === 'beaked') {
    const beakLen = rx * 0.95;
    addSplineTube(
      b,
      taper(compact, [
        {
          pos: [center[0] + rx * 0.65, 0, center[2] - rz * 0.08],
          rx: ry * 0.52,
          ry: rz * 0.46,
          tone: 0.52,
          u: 0.03,
        },
        {
          pos: [center[0] + rx * 0.65 + beakLen * 0.55, 0, center[2] - rz * 0.14],
          rx: ry * 0.28,
          ry: rz * 0.24,
          tone: 0.66,
          u: 0.015,
        },
        {
          pos: [center[0] + rx * 0.65 + beakLen, 0, center[2] - rz * 0.34],
          rx: 0.005,
          ry: 0.005,
          tone: 0.78,
          u: 0.0,
        },
      ]),
      {
        part: 0,
        sides: compact ? 3 : Math.max(5, Math.floor(lod.headSegU * 0.6)),
        subdiv: lod.lod === 0 ? 2 : 1,
        capStart: 'flat',
        capEnd: lod.lod === 0 ? 'dome' : 'flat',
        domeRings: 1,
        mat: MAT.horn,
      },
    );
  } else if (headProfile.skullShape === 'snouted') {
    const muzzleLen = rx * 0.85;
    addSplineTube(
      b,
      [
        {
          pos: [center[0] + rx * 0.5, 0, center[2] - rz * 0.1],
          rx: ry * 0.68,
          ry: rz * 0.56,
          tone: 0.32,
          bellyTone: 0.14,
          u: 0.05,
        },
        {
          pos: [center[0] + rx * 0.5 + muzzleLen, 0, center[2] - rz * (grazer ? 0.48 : 0.18)],
          rx: ry * (grazer ? 0.61 : 0.42),
          ry: rz * (grazer ? 0.44 : 0.36),
          superExp: grazer ? 0.65 : 1,
          tone: 0.4,
          bellyTone: 0.16,
          u: 0.0,
        },
      ],
      {
        part: 0,
        sides: compact ? 3 : Math.max(6, Math.floor(lod.headSegU * 0.7)),
        subdiv: lod.lod === 0 ? 2 : 1,
        capStart: 'flat',
        capEnd: lod.lod === 0 ? 'dome' : 'flat',
        domeRings: 1,
        mat: baseMat,
        bellyMat: MAT.belly,
      },
    );
  } else if (headProfile.skullShape === 'crested' && lod.lod < 2) {
    addPlate(
      b,
      [center[0] - rx * 0.12, 0, center[2] + rz * 0.92],
      [rx * 0.75, ry * 0.22, rz * 0.46],
      {
        part: 0,
        pitch: -0.25,
        tone: 0.62,
        topTone: 0.88,
        mat: MAT.crest,
        tipScaleX: 0.55,
        tipScaleY: 0.25,
        uCenter: 0.07,
        sides: lod.lod === 0 ? 6 : 4,
        stacks: lod.lod === 0 ? 2 : 1,
      },
    );
  } else if (headProfile.skullShape === 'sensor-pod') {
    // Glossy recessed visor + glowing central optic core.
    const visorPos: Vec3 = [center[0] + rx * 0.72, 0, center[2] + rz * 0.04];
    addEllipsoid(b, visorPos, [rx * 0.34, ry * 0.72, rz * 0.48], {
      part: 0,
      segU: compact ? 4 : Math.max(5, lod.eyeSegU),
      segV: Math.max(3, lod.eyeSegV),
      tone: 0.85,
      mat: MAT.eye,
      uStart: 0.0,
      uEnd: 0.04,
    });
    if (lod.lod < 2) {
      addEllipsoid(
        b,
        [visorPos[0] + rx * 0.24, 0, visorPos[2]],
        [rx * 0.16, ry * 0.24, rz * 0.22],
        {
          part: 0,
          segU: lod.lod === 0 ? 8 : 5,
          segV: lod.lod === 0 ? 4 : 3,
          tone: 1.0,
          mat: MAT.emissive,
          ao: 1,
          uStart: 0.0,
          uEnd: 0.02,
        },
      );
    }
    b.addAoAnchor(visorPos, ry * 0.85, 0.42);
  }

  // 3. Recessed bilateral eye pairs (`2 | 4 | 6`).
  if (lod.includeEyes && headProfile.skullShape !== 'sensor-pod') {
    const pairCount = Math.max(1, Math.min(3, Math.floor(headProfile.eyeCount / 2)));
    // `#5671` emits head-relative `eyeSize` (`[0.07..0.25]`); scale by head size cleanly.
    const rawEye = headProfile.eyeSize;
    const eyeR = clamp(rawEye > 0.05 ? rawEye * scale * 0.95 : rawEye, 0.009, 0.04);
    for (let p = 0; p < pairCount; p++) {
      const shrink = p === 0 ? 1.0 : p === 1 ? 0.72 : 0.56;
      const r = eyeR * shrink;
      const ex = center[0] + rx * (0.48 - p * 0.28);
      const ey = ry * (0.82 - p * 0.06);
      const ez = center[2] + rz * (0.28 + p * 0.14);
      for (const side of [-1, 1] as const) {
        const pos: Vec3 = [ex, side * ey, ez];
        addEllipsoid(b, pos, [r, r * 0.9, r], {
          part: 0,
          segU: lod.eyeSegU,
          segV: lod.eyeSegV,
          tone: 0.9,
          mat: MAT.eye,
          uStart: 0.02,
          uEnd: 0.06,
        });
        b.addAoAnchor(pos, r * 1.9, 0.45);
      }
    }
  }

  // 4. Head crest / frill / antlers / horn-pair / fin-ridge / antenna-array.
  if (lod.includeCrest && headProfile.crestKind !== 'none') {
    emitHeadCrest(b, genome, center, [rx, ry, rz], lod);
  }

  // 5. Optional cranial dusk bioluminescence brow node when intensely bioluminescent.
  if (
    surfaceMaterial.biolumIntensity > 0.45 &&
    lod.lod === 0 &&
    headProfile.skullShape !== 'sensor-pod'
  ) {
    addEllipsoid(
      b,
      [center[0] + rx * 0.25, 0, center[2] + rz * 0.92],
      [rx * 0.18, ry * 0.2, rz * 0.16],
      {
        part: 0,
        segU: 8,
        segV: 4,
        tone: 1.0,
        mat: MAT.emissive,
        ao: 1,
        uStart: 0.03,
        uEnd: 0.08,
      },
    );
  }
}

function emitHeadCrest(
  b: SplineMeshBuilder,
  genome: MorphologyGenome,
  headCenter: Vec3,
  radii: Vec3,
  lod: LodBudget,
): void {
  const { crestKind, crestScale } = genome.headProfile;
  const sc = clamp(crestScale, 0.25, 1.5);
  const [rx, ry, rz] = radii;
  const [cx, , cz] = headCenter;
  const biolum = genome.surfaceMaterial.biolumIntensity > 0.15;

  const distantPair = lod.lod === 2 && genome.bodyPlan === 'grazer';
  if (crestKind === 'frill') {
    const vanes = lod.lod === 0 ? 5 : 3;
    for (let i = 0; i < vanes; i++) {
      const f = (i / (vanes - 1)) * 2 - 1;
      const roll = f * 1.15;
      const frillH = rz * (0.95 + 0.55 * sc) * (1 - 0.18 * Math.abs(f));
      addPlate(
        b,
        [
          cx - rx * 0.42,
          Math.sin(roll) * (ry + frillH * 0.42),
          cz + Math.cos(roll) * (rz + frillH * 0.42),
        ],
        [rx * 0.2, 0.012, frillH * 0.55],
        {
          part: 0,
          roll,
          pitch: -0.35,
          tone: 0.62,
          topTone: 0.9,
          mat: MAT.crest,
          topMat: MAT.membrane,
          tipScaleX: 0.65,
          tipScaleY: 0.3,
          uCenter: 0.1,
          sides: lod.lod === 0 ? 6 : 4,
          stacks: lod.lod === 0 && lod.tailSubdiv >= 3 ? 2 : 1,
        },
      );
    }
  } else if (crestKind === 'fin-ridge') {
    const h = rz * (0.85 + 0.7 * sc);
    addPlate(b, [cx - rx * 0.28, 0, cz + rz + h * 0.35], [rx * 0.95, 0.011, h * 0.55], {
      part: 0,
      pitch: -0.4,
      tone: 0.62,
      topTone: 0.92,
      mat: MAT.crest,
      topMat: biolum ? MAT.emissive : MAT.membrane,
      tipScaleX: 0.45,
      tipScaleY: 0.2,
      uCenter: 0.08,
      sides: lod.lod === 0 ? 8 : 4,
      stacks: lod.lod === 0 ? 3 : 1,
    });
  } else if (crestKind === 'horn-pair' || crestKind === 'antler') {
    const hornLen = clamp(rx * (1.1 + 0.85 * sc), 0.06, 0.26);
    const rBase = clamp(ry * 0.22, 0.008, 0.025);
    const leaf = genome.bodyPlan === 'grazer' && crestKind === 'horn-pair';
    const rich = lod.lod === 0 && lod.tailSubdiv >= 3;
    for (const side of [-1, 1] as const) {
      const base: Vec3 = [
        cx - rx * 0.12,
        side * ry * (distantPair ? 0.32 : 0.52),
        cz + rz * (distantPair ? 0.34 : 0.64),
      ];
      const mid: Vec3 = [
        base[0] - hornLen * 0.32,
        base[1] + side * hornLen * 0.42,
        base[2] + hornLen * 0.55,
      ];
      const tip: Vec3 = [
        base[0] - hornLen * (leaf ? 0.88 : 0.2),
        base[1] + side * hornLen * 0.62,
        base[2] + hornLen * 0.95,
      ];
      addSplineTube(
        b,
        taper(distantPair, [
          { pos: base, rx: rBase, ry: rBase, tone: 0.5, u: 0.08 },
          {
            pos: mid,
            rx: rBase * (leaf ? 1.82 : 0.68),
            ry: rBase * (leaf ? 0.5 : 0.68),
            tone: 0.66,
            u: 0.06,
          },
          { pos: tip, rx: 0.004, ry: 0.004, tone: 0.85, u: 0.04 },
        ]),
        {
          part: 0,
          sides: lod.lod === 0 ? (rich ? 8 : 6) : distantPair ? 3 : 4,
          subdiv: lod.lod === 0 ? 2 : 1,
          capStart: 'flat',
          capEnd: lod.lod === 0 ? 'dome' : 'flat',
          domeRings: 1,
          mat: MAT.horn,
        },
      );
      if (crestKind === 'antler' && lod.lod === 0) {
        addPlate(
          b,
          [mid[0] + hornLen * 0.22, mid[1] + side * hornLen * 0.14, mid[2] + hornLen * 0.24],
          [0.012, 0.008, hornLen * 0.26],
          {
            part: 0,
            pitch: 0.55,
            roll: side * 0.35,
            tone: 0.72,
            mat: MAT.horn,
            tipScaleX: 0.3,
            tipScaleY: 0.3,
            uCenter: 0.05,
            sides: 6,
            stacks: 1,
          },
        );
      }
    }
  } else if (crestKind === 'antenna-array') {
    const antLen = clamp(rx * (1.2 + 0.9 * sc), 0.07, 0.28);
    for (const side of [-1, 1] as const) {
      const base: Vec3 = [cx + rx * 0.15, side * ry * 0.4, cz + rz * 0.53];
      const tip: Vec3 = [
        base[0] + antLen * 0.58,
        base[1] + side * antLen * 0.52,
        base[2] + antLen * 0.65,
      ];
      addSplineTube(
        b,
        taper(distantPair, [
          { pos: base, rx: 0.008, ry: 0.008, tone: 0.55, u: 0.05 },
          {
            pos: [
              (base[0] + tip[0]) * 0.5,
              (base[1] + tip[1]) * 0.5,
              (base[2] + tip[2]) * 0.5 + antLen * 0.14,
            ],
            rx: 0.006,
            ry: 0.006,
            tone: 0.72,
            u: 0.03,
          },
          { pos: tip, rx: 0.004, ry: 0.004, tone: 0.88, u: 0.01 },
        ]),
        {
          part: 0,
          sides: lod.lod === 0 ? 6 : distantPair ? 3 : 4,
          subdiv: lod.lod === 0 ? 2 : 1,
          capStart: 'flat',
          capEnd: lod.lod === 0 ? 'dome' : 'flat',
          domeRings: 1,
          mat: MAT.crest,
        },
      );
      if (biolum && lod.lod === 0) {
        addEllipsoid(b, tip, [0.012, 0.012, 0.012], {
          part: 0,
          segU: 8,
          segV: 4,
          tone: 1.0,
          mat: MAT.emissive,
          ao: 1,
          uStart: 0.0,
          uEnd: 0.03,
        });
      }
    }
  }
}
