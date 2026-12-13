// Parametric torso, neck, tail, tail-tip, dorsal ornament, and bioluminescence emitters (`#5675`).
import {
  FAUNA_MATERIAL_ID,
  type FaunaLodLevel,
  type FaunaMaterialId,
  type MorphologyGenome,
} from '../types.ts';
import {
  addAirfoil,
  addEllipsoid,
  addPlate,
  addSplineTube,
  clamp,
  lerp,
  normalize3,
  type SplineMeshBuilder,
  type TubeStation,
  type Vec3,
} from './spline-kit.ts';

const MAT = FAUNA_MATERIAL_ID;

export interface LodBudget {
  readonly lod: FaunaLodLevel;
  readonly torsoSides: number;
  readonly torsoSubdiv: number;
  readonly torsoDomeRings: number;
  readonly torsoStationCount: 4 | 5;
  readonly tailSides: number;
  readonly tailSubdiv: number;
  readonly limbSides: number;
  readonly limbSubdiv: number;
  readonly maxLimbPairs: number;
  readonly wingChordSegs: number;
  readonly wingSpanSubdiv: number;
  readonly wingStations: 2 | 3 | 4;
  readonly includeSecondaryWings: boolean;
  readonly ringMajorSegs: number;
  readonly ringMinorSegs: number;
  readonly headSegU: number;
  readonly headSegV: number;
  readonly eyeSegU: number;
  readonly eyeSegV: number;
  readonly includeEyes: boolean;
  readonly includeCrest: boolean;
  readonly maxOrnaments: number;
  readonly maxBiolumNodes: number;
  readonly includeTailTip: boolean;
}

export interface LimbSocket {
  readonly pos: Vec3;
  readonly side: -1 | 1;
  readonly pairIndex: number;
  readonly pairCount: number;
  readonly torsoWidth: number;
  readonly torsoDepth: number;
}

export interface BodyMountPoints {
  readonly baselineBodyZ: number;
  readonly torsoCenter: Vec3;
  readonly chestPos: Vec3;
  readonly chestWidth: number;
  readonly chestDepth: number;
  readonly headPos: Vec3;
  readonly neckDir: Vec3;
  readonly neckRadius: number;
  readonly limbSockets: readonly LimbSocket[];
  readonly wingRoots: readonly [Vec3, Vec3];
  readonly secondaryWingRoots: readonly [Vec3, Vec3];
  readonly tailRoot: Vec3;
  readonly tailTip: Vec3;
}

function spineArchZ(baseZ: number, tBody: number, arch: number): number {
  return baseZ + Math.sin(tBody * Math.PI) * arch;
}

/** Emits torso, neck, tail (+ tip), dorsal ornaments, and flank bioluminescent nodes. */
export function buildBodySpine(
  b: SplineMeshBuilder,
  genome: MorphologyGenome,
  lod: LodBudget,
): BodyMountPoints {
  const { bodyPlan, spineProfile, limbTopology, headProfile, dorsalOrnament, surfaceMaterial } =
    genome;
  const isGround = bodyPlan === 'grazer' || bodyPlan === 'burrower';
  const limbReach = limbTopology.upperRatio + limbTopology.lowerRatio;
  const baselineBodyZ =
    bodyPlan === 'grazer'
      ? clamp(0.16 + limbReach * 0.42, 0.24, 0.62)
      : bodyPlan === 'burrower'
        ? clamp(0.12 + limbReach * 0.24, 0.14, 0.3)
        : 0;

  const seg = spineProfile.stationLengths;
  const neckFrac = clamp(seg[0], 0.08, 0.3);
  const chestFrac = clamp(seg[1], 0.14, 0.35);
  const waistFrac = clamp(seg[2], 0.1, 0.32);
  const pelvisFrac = clamp(seg[3], 0.12, 0.32);
  const torsoFracSum = Math.max(0.35, chestFrac + waistFrac + pelvisFrac);

  // Normalize core body torso span inside [-0.34, +0.34] leaving room for neck/head & tail.
  const torsoSpan = clamp(0.56 + (torsoFracSum - 0.58) * 0.35, 0.46, 0.72);
  const xChestFront = torsoSpan * 0.5;
  const xPelvisRear = -torsoSpan * 0.5;
  const xChest = xChestFront - torsoSpan * (chestFrac / torsoFracSum) * 0.45;
  const xWaist = xChestFront - torsoSpan * ((chestFrac + waistFrac * 0.5) / torsoFracSum);
  const xPelvis = xPelvisRear + torsoSpan * (pelvisFrac / torsoFracSum) * 0.4;

  const chestW = clamp(spineProfile.pelvisWidth * 1.12, 0.065, 0.22);
  const chestD = clamp(spineProfile.chestDepth, 0.07, 0.24);
  const waistW = chestW * (bodyPlan === 'burrower' ? 0.94 : 0.78);
  const waistD = chestD * (bodyPlan === 'construct' ? 0.88 : 0.76);
  const pelvisW = clamp(spineProfile.pelvisWidth, 0.055, 0.21);
  const pelvisD = chestD * (bodyPlan === 'grazer' ? 0.88 : 0.74);

  const arch = clamp(spineProfile.dorsalArch, -0.06, 0.14);
  // `#5671` emits standard superellipse exponent `n in [1.7..3.5]` (`|x|^n + |y|^n = 1`);
  // `spline-kit` takes `2 / n`, so convert `n > 1.4` cleanly while preserving legacy `<= 1.4` values.
  const rawSuperExp = spineProfile.ribSuperExp;
  const superExp = clamp(rawSuperExp > 1.4 ? 2 / rawSuperExp : rawSuperExp, 0.55, 1.35);
  const bodyMat: FaunaMaterialId = MAT.body;
  const bellyMat: FaunaMaterialId = bodyPlan === 'construct' ? MAT.trim : MAT.belly;
  const topMat: FaunaMaterialId =
    surfaceMaterial.surface === 'ceramic'
      ? MAT.trim
      : dorsalOrnament.kind !== 'none'
        ? MAT.crest
        : MAT.body;

  const mkSt = (
    x: number,
    tArch: number,
    rx: number,
    ry: number,
    u: number,
    tone: number,
    topTone: number,
    bellyTone: number,
    topScale = 1.04,
    bottomScale = 0.92,
    ridgeAmp = 0,
  ): TubeStation => ({
    pos: [x, 0, spineArchZ(baselineBodyZ, tArch, arch)],
    rx,
    ry,
    topScale,
    bottomScale,
    ridgeAmp,
    superExp,
    tone,
    topTone,
    bellyTone,
    u,
  });

  const fullTorsoStations: TubeStation[] = [
    mkSt(xChestFront, 0.12, chestW * 0.68, chestD * 0.68, 0.2, 0.28, 0.55, 0.12, 1.05, 0.92),
    mkSt(
      xChest,
      0.34,
      chestW,
      chestD,
      0.36,
      0.22,
      0.62,
      0.1,
      1.08,
      0.96,
      dorsalOrnament.kind !== 'none' ? 0.015 : 0.005,
    ),
    mkSt(xWaist, 0.58, waistW, waistD, 0.54, 0.26, 0.58, 0.1, 1.02, 0.9),
    mkSt(xPelvis, 0.8, pelvisW, pelvisD, 0.72, 0.28, 0.56, 0.12, 1.04, 0.9),
    mkSt(xPelvisRear, 0.95, pelvisW * 0.52, pelvisD * 0.54, 0.84, 0.32, 0.52, 0.14, 1, 1),
  ];
  const torsoStations =
    lod.torsoStationCount === 4
      ? [
          fullTorsoStations[0] as TubeStation,
          fullTorsoStations[1] as TubeStation,
          fullTorsoStations[3] as TubeStation,
          fullTorsoStations[4] as TubeStation,
        ]
      : fullTorsoStations;

  addSplineTube(b, torsoStations, {
    part: 0,
    sides: lod.torsoSides,
    subdiv: lod.torsoSubdiv,
    capStart: lod.torsoDomeRings > 0 ? 'dome' : 'flat',
    capEnd: lod.torsoDomeRings > 0 ? 'dome' : 'flat',
    domeRings: lod.torsoDomeRings,
    mat: bodyMat,
    topMat,
    bellyMat,
    dorsalCut: 0.74,
    bellyCut: -0.38,
    creaseDeg: bodyPlan === 'construct' ? 38 : 60,
  });

  // Neck loft from chest front forward/upward to head mount.
  const neckBase = (fullTorsoStations[0] as TubeStation).pos;
  const neckLen = clamp(headProfile.neckRatio * 0.52 + neckFrac * 0.18, 0.05, 0.28);
  const neckRise =
    bodyPlan === 'grazer' ? neckLen * 0.58 : bodyPlan === 'glider' ? neckLen * 0.22 : neckLen * 0.1;
  const headPos: Vec3 = [neckBase[0] + neckLen, 0, neckBase[2] + neckRise];
  const neckRadius = clamp(Math.min(chestW, chestD) * 0.52, 0.028, 0.095);
  const neckDir = normalize3(headPos[0] - neckBase[0], 0, headPos[2] - neckBase[2]);

  if (neckLen >= 0.08 && lod.lod < 2) {
    const midNeck: Vec3 = [
      lerp(neckBase[0], headPos[0], 0.5),
      0,
      lerp(neckBase[2], headPos[2], 0.45) - 0.01 * (bodyPlan === 'grazer' ? 1 : 0),
    ];
    const mkNeck = (pos: Vec3, s: number, tone: number, u: number): TubeStation => ({
      pos,
      rx: neckRadius * s,
      ry: neckRadius * (s + 0.04),
      tone,
      topTone: tone + 0.24,
      bellyTone: 0.12,
      u,
    });
    addSplineTube(
      b,
      [
        mkNeck([neckBase[0] - 0.02, 0, neckBase[2]], 1.15, 0.28, 0.22),
        mkNeck(midNeck, 0.92, 0.3, 0.14),
        mkNeck(headPos, 0.78, 0.32, 0.08),
      ],
      {
        part: 0,
        sides: Math.max(5, Math.floor(lod.torsoSides * 0.7)),
        subdiv: lod.lod === 0 ? 2 : 1,
        capStart: 'flat',
        capEnd: 'flat',
        mat: bodyMat,
        topMat,
        bellyMat,
      },
    );
    b.addAoAnchor(neckBase, neckRadius * 1.4, 0.32);
  }

  // Tail loft (`partId = 5` for WGSL traveling tail undulation / whip).
  const tailRoot = (fullTorsoStations[4] as TubeStation).pos;
  const tailLen = clamp(spineProfile.tailRatio * 0.62, 0.12, 0.46);
  const tailDrop = isGround ? -tailLen * 0.22 : 0.01;
  const tailMid1: Vec3 = [
    tailRoot[0] - tailLen * 0.36,
    0,
    tailRoot[2] + tailDrop * 0.4 + arch * 0.15,
  ];
  const tailMid2: Vec3 = [tailRoot[0] - tailLen * 0.72, 0, tailRoot[2] + tailDrop * 0.85];
  const tailTip: Vec3 = [tailRoot[0] - tailLen, 0, tailRoot[2] + tailDrop];
  const tailBaseR = clamp(Math.min(pelvisW, pelvisD) * 0.48, 0.02, 0.08);
  const tipR = spineProfile.tailTipKind === 'whip' ? 0.005 : tailBaseR * 0.28;

  const mkTail = (pos: Vec3, r: number, tone: number, u: number): TubeStation => ({
    pos,
    rx: r,
    ry: r * 1.04,
    tone,
    topTone: tone + 0.2,
    u,
  });
  const tailControl: TubeStation[] =
    lod.lod === 2
      ? [
          mkTail([tailRoot[0] + 0.02, 0, tailRoot[2]], tailBaseR, 0.3, 0.82),
          mkTail(tailTip, tipR, 0.55, 0.99),
        ]
      : [
          mkTail([tailRoot[0] + 0.02, 0, tailRoot[2]], tailBaseR, 0.3, 0.82),
          mkTail(tailMid1, tailBaseR * 0.68, 0.36, 0.88),
          mkTail(tailMid2, tailBaseR * 0.42, 0.44, 0.94),
          mkTail(tailTip, tipR, 0.55, 0.99),
        ];
  addSplineTube(b, tailControl, {
    part: 5,
    sides: lod.tailSides,
    subdiv: lod.tailSubdiv,
    capStart: 'flat',
    capEnd: lod.lod === 0 ? 'dome' : 'flat',
    domeRings: 1,
    mat: bodyMat,
    topMat,
    bellyMat,
  });

  if (lod.includeTailTip) {
    emitTailTip(b, spineProfile.tailTipKind, tailTip, tailBaseR, bodyPlan, lod);
  }

  // Dorsal ornament emitters along dorsal spine curve (`partId = 0`).
  if (dorsalOrnament.kind !== 'none' && lod.maxOrnaments > 0) {
    emitDorsalOrnament(
      b,
      genome,
      fullTorsoStations,
      dorsalOrnament.kind,
      Math.min(Math.max(1, dorsalOrnament.segmentCount), lod.maxOrnaments),
      clamp(dorsalOrnament.ridgeHeight, 0.02, 0.14),
      lod,
    );
  }

  // Flank dusk bioluminescent sacs/seams (`MAT.emissive`, self-lit `ao = 1.0`).
  if (surfaceMaterial.biolumIntensity > 0.12 && lod.maxBiolumNodes > 0) {
    const pairCount = Math.max(1, Math.min(3, Math.floor(lod.maxBiolumNodes / 2)));
    const nodeR = clamp(0.012 + surfaceMaterial.biolumIntensity * 0.014, 0.012, 0.028);
    for (let i = 0; i < pairCount; i++) {
      const t = (i + 1) / (pairCount + 1);
      const sx = lerp(xChest, xPelvis, t);
      const sz = spineArchZ(baselineBodyZ, lerp(0.32, 0.8, t), arch);
      const sw = lerp(chestW, pelvisW, t) * 0.96;
      for (const side of [-1, 1] as const) {
        addEllipsoid(b, [sx, side * sw, sz + 0.01], [nodeR * 1.4, nodeR * 0.7, nodeR * 0.7], {
          part: 0,
          segU: lod.lod === 0 ? 6 : 4,
          segV: 3,
          tone: 0.95,
          mat: MAT.emissive,
          ao: 1,
          uStart: clamp(0.32 + t * 0.4, 0, 1),
          uEnd: clamp(0.38 + t * 0.4, 0, 1),
        });
      }
    }
  }

  // Compute limb mount sockets distributed cleanly from chest to pelvis.
  const activePairs = Math.min(limbTopology.limbPairs, lod.maxLimbPairs);
  const limbSockets: LimbSocket[] = [];
  for (let p = 0; p < activePairs; p++) {
    const t = activePairs === 1 ? 0.35 : p / (activePairs - 1);
    const lx = lerp(xChest + 0.03, xPelvis - 0.02, t);
    const lz = spineArchZ(baselineBodyZ, lerp(0.28, 0.82, t), arch);
    const lw = lerp(chestW, pelvisW, t);
    const ld = lerp(chestD, pelvisD, t);
    for (const side of [-1, 1] as const) {
      limbSockets.push({
        pos: [lx, side * lw * 0.82, lz - ld * 0.42],
        side,
        pairIndex: p,
        pairCount: activePairs,
        torsoWidth: lw,
        torsoDepth: ld,
      });
    }
  }

  const chestPos = (fullTorsoStations[1] as TubeStation).pos;
  const waistPos = (fullTorsoStations[2] as TubeStation).pos;
  return {
    baselineBodyZ,
    torsoCenter: waistPos,
    chestPos,
    chestWidth: chestW,
    chestDepth: chestD,
    headPos,
    neckDir,
    neckRadius,
    limbSockets,
    wingRoots: [
      [chestPos[0], -chestW * 0.85, chestPos[2] + chestD * 0.25],
      [chestPos[0], chestW * 0.85, chestPos[2] + chestD * 0.25],
    ],
    secondaryWingRoots: [
      [waistPos[0] - 0.04, -waistW * 0.85, waistPos[2] + waistD * 0.18],
      [waistPos[0] - 0.04, waistW * 0.85, waistPos[2] + waistD * 0.18],
    ],
    tailRoot,
    tailTip,
  };
}

function emitTailTip(
  b: SplineMeshBuilder,
  kind: MorphologyGenome['spineProfile']['tailTipKind'],
  tip: Vec3,
  baseR: number,
  bodyPlan: MorphologyGenome['bodyPlan'],
  lod: LodBudget,
): void {
  const cSegs = lod.lod === 0 ? 3 : 2;
  if (kind === 'fluke') {
    const flukeSpan = clamp(0.11 + baseR * 1.4, 0.1, 0.22);
    const flukeChord = clamp(0.08 + baseR * 1.1, 0.07, 0.16);
    for (const side of [-1, 1] as const) {
      addAirfoil(
        b,
        [
          {
            le: [tip[0] + flukeChord * 0.4, 0, tip[2]],
            te: [tip[0] - flukeChord * 0.4, 0, tip[2]],
            thick: baseR * 0.45,
            camber: 0.03,
            tone: 0.6,
            mat: MAT.membrane,
            topMat: MAT.crest,
            u: 0.94,
          },
          {
            le: [tip[0] - flukeChord * 0.15, side * flukeSpan, tip[2] + 0.01],
            te: [tip[0] - flukeChord * 0.72, side * flukeSpan * 1.06, tip[2]],
            thick: 0.008,
            camber: 0.02,
            tone: 0.78,
            mat: MAT.membrane,
            topMat: MAT.crest,
            u: 1.0,
          },
        ],
        { part: 5, chordSegs: cSegs, spanSubdiv: 1, upHint: [0, 0, 1] },
      );
    }
  } else if (kind === 'plume') {
    const blades = lod.lod === 0 ? 3 : 1;
    for (let i = 0; i < blades; i++) {
      const spread = blades === 1 ? 0 : (i - 1) * 0.34;
      addPlate(b, [tip[0] - 0.06, Math.sin(spread) * 0.04, tip[2] + 0.015], [0.065, 0.012, 0.025], {
        part: 5,
        yaw: spread,
        pitch: -0.2,
        tone: 0.62,
        topTone: 0.85,
        mat: MAT.crest,
        topMat: MAT.membrane,
        tipScaleX: 0.7,
        tipScaleY: 0.25,
        uCenter: 0.97,
      });
    }
  } else if (kind === 'club') {
    const r = clamp(baseR * 1.45, 0.032, 0.085);
    addEllipsoid(b, [tip[0] - r * 0.6, 0, tip[2]], [r * 1.25, r, r * 0.92], {
      part: 5,
      segU: lod.lod === 0 ? 8 : 5,
      segV: lod.lod === 0 ? 5 : 3,
      tone: 0.65,
      mat: bodyPlan === 'construct' ? MAT.trim : MAT.horn,
      uStart: 0.92,
      uEnd: 1.0,
    });
  } else if (kind === 'bifurcated') {
    const prongLen = clamp(0.09 + baseR * 1.2, 0.08, 0.18);
    for (const side of [-1, 1] as const) {
      addSplineTube(
        b,
        [
          { pos: tip, rx: baseR * 0.38, ry: baseR * 0.38, tone: 0.5, u: 0.93 },
          {
            pos: [tip[0] - prongLen * 0.55, side * prongLen * 0.38, tip[2] + 0.01],
            rx: baseR * 0.24,
            ry: baseR * 0.24,
            tone: 0.68,
            u: 0.97,
          },
          {
            pos: [tip[0] - prongLen, side * prongLen * 0.62, tip[2] + 0.02],
            rx: 0.006,
            ry: 0.006,
            tone: 0.84,
            u: 1.0,
          },
        ],
        {
          part: 5,
          sides: Math.max(4, lod.tailSides - 1),
          subdiv: 1,
          capStart: 'flat',
          capEnd: 'flat',
          mat: MAT.crest,
        },
      );
    }
  }
}

function emitDorsalOrnament(
  b: SplineMeshBuilder,
  genome: MorphologyGenome,
  torso: readonly TubeStation[],
  kind: MorphologyGenome['dorsalOrnament']['kind'],
  count: number,
  ridgeHeight: number,
  lod: LodBudget,
): void {
  const sFront = torso[1] as TubeStation;
  const sMid = torso[2] as TubeStation;
  const sRear = torso[3] as TubeStation;
  const biolumMat: FaunaMaterialId =
    genome.surfaceMaterial.biolumIntensity > 0.35 ? MAT.emissive : MAT.crest;

  if (kind === 'sail-fin') {
    const baseZ1 = sFront.pos[2] + sFront.ry * 0.82;
    const baseZ2 = sMid.pos[2] + sMid.ry * 0.85;
    const baseZ3 = sRear.pos[2] + sRear.ry * 0.78;
    addAirfoil(
      b,
      [
        {
          le: [sFront.pos[0] + 0.04, 0, baseZ1],
          te: [sRear.pos[0] - 0.03, 0, baseZ3],
          thick: 0.022,
          camber: 0.01,
          tone: 0.55,
          mat: MAT.crest,
          u: 0.45,
        },
        {
          le: [sFront.pos[0] - 0.02, 0, baseZ1 + ridgeHeight * 1.15],
          te: [sRear.pos[0] - 0.08, 0, baseZ2 + ridgeHeight * 0.9],
          thick: 0.008,
          camber: 0.01,
          tone: 0.82,
          mat: MAT.membrane,
          topMat: biolumMat,
          u: 0.58,
        },
      ],
      { part: 0, chordSegs: lod.lod === 0 ? 4 : 2, spanSubdiv: 1, upHint: [0, 1, 0] },
    );
    return;
  }

  if (kind === 'sensor-mast') {
    const root: Vec3 = [sMid.pos[0] + 0.03, 0, sMid.pos[2] + sMid.ry * 0.85];
    const mastTop: Vec3 = [root[0] - 0.03, 0, root[2] + ridgeHeight * 1.65];
    addSplineTube(
      b,
      [
        { pos: root, rx: 0.018, ry: 0.018, tone: 0.45, u: 0.45 },
        { pos: mastTop, rx: 0.008, ry: 0.008, tone: 0.75, u: 0.5 },
      ],
      { part: 0, sides: lod.lod === 0 ? 6 : 4, subdiv: 1, capStart: 'flat', mat: MAT.trim },
    );
    addEllipsoid(b, mastTop, [0.022, 0.022, 0.022], {
      part: 0,
      segU: lod.lod === 0 ? 6 : 4,
      segV: 3,
      tone: 1,
      mat: MAT.emissive,
      ao: 1,
      uStart: 0.46,
      uEnd: 0.52,
    });
    return;
  }

  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0.5 : i / (count - 1);
    const x = lerp(sFront.pos[0], sRear.pos[0], t);
    const ry = lerp(sFront.ry, sRear.ry, t);
    const rx = lerp(sFront.rx, sRear.rx, t);
    const z = lerp(sFront.pos[2], sRear.pos[2], t) + ry * 0.86;
    const scale = 0.72 + 0.28 * Math.sin(t * Math.PI);
    const h = ridgeHeight * scale;
    const uC = lerp(0.32, 0.74, t);

    if (kind === 'shell-carapace') {
      addEllipsoid(b, [x, 0, z - ry * 0.18], [0.075, rx * 1.04, h * 0.72], {
        part: 0,
        segU: lod.lod === 0 ? 8 : 5,
        segV: 3,
        tone: 0.58,
        topTone: 0.78,
        mat: MAT.horn,
        topMat: MAT.trim,
        uStart: clamp(uC - 0.06, 0, 1),
        uEnd: clamp(uC + 0.06, 0, 1),
      });
    } else {
      const isPlume = kind === 'plume-tufts';
      addPlate(b, [x, 0, z + h * 0.42], [isPlume ? 0.022 : 0.032, 0.012, h * 0.55], {
        part: 0,
        pitch: isPlume ? -0.45 : -0.22,
        tone: 0.56,
        topTone: 0.84,
        mat: isPlume ? MAT.crest : MAT.horn,
        topMat: biolumMat,
        tipScaleX: isPlume ? 0.28 : 0.42,
        tipScaleY: 0.25,
        uCenter: uC,
      });
    }
  }
}
