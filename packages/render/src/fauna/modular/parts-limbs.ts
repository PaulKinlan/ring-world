// Parametric limb (0..4 pairs, 5 stances) and aerodynamic wing/fin/ring-thruster builders (`#5675`).
// Preserves `fauna.wgsl` `partId` (`1..4`) locomotion, wing-flap, pectoral-fin, and collar-spin zones.
import {
  FAUNA_MATERIAL_ID,
  FAUNA_VERTEX_FLOATS,
  type FaunaMaterialId,
  type MorphologyGenome,
} from '../types.ts';
import type { BodyMountPoints, LimbSocket, LodBudget } from './parts-body.ts';
import {
  type AirfoilStation,
  addAirfoil,
  addEllipsoid,
  addRing,
  addSplineTube,
  clamp,
  lerp,
  type SplineMeshBuilder,
  type TubeStation,
  type Vec3,
} from './spline-kit.ts';

const MAT = FAUNA_MATERIAL_ID;
const DEG = Math.PI / 180;

function resolveLegPartId(
  bodyPlan: MorphologyGenome['bodyPlan'],
  pairIndex: number,
  side: -1 | 1,
): number {
  if (bodyPlan === 'glider' || bodyPlan === 'shoaler') {
    return side < 0 ? 3 : 4;
  }
  if (bodyPlan === 'construct') {
    return side < 0 ? 2 : 3;
  }
  // Alternating diagonal quadruped/hexapod/octopod gait matching `fauna.wgsl` signFlip (2||3).
  return pairIndex % 2 === 0 ? (side < 0 ? 1 : 2) : side < 0 ? 3 : 4;
}

function emitTerrestrialLeg(
  b: SplineMeshBuilder,
  genome: MorphologyGenome,
  socket: LimbSocket,
  lod: LodBudget,
): void {
  const { bodyPlan, limbTopology } = genome;
  const { legStance, upperRatio, lowerRatio, footSpread, limbThickness } = limbTopology;
  const part = resolveLegPartId(bodyPlan, socket.pairIndex, socket.side);
  const s = socket.side;
  const [hx, hy, hz] = socket.pos;

  const rTop = clamp(limbThickness * (legStance === 'columnar' ? 1.25 : 1.0), 0.014, 0.075);
  const rMid = rTop * (legStance === 'columnar' ? 0.88 : 0.72);
  const rFoot = rTop * (legStance === 'columnar' ? 1.05 : 0.58);
  const footMat: FaunaMaterialId = bodyPlan === 'construct' ? MAT.trim : MAT.horn;

  // Target z = 0 for grounded terrestrial plans (`grazer`, `burrower`); tucked under torso for gliders.
  const isGround = bodyPlan === 'grazer' || bodyPlan === 'burrower';
  const footZ = isGround ? 0 : hz - clamp((upperRatio + lowerRatio) * 0.16, 0.08, 0.18);
  const drop = Math.max(0.06, hz - footZ);
  const spreadOut = clamp(footSpread, 0.05, 0.28);
  const uBase = clamp(0.35 + (socket.pairIndex / Math.max(1, socket.pairCount)) * 0.35, 0.25, 0.8);

  const fracUpper = clamp(upperRatio / Math.max(0.2, upperRatio + lowerRatio), 0.32, 0.68);
  const kneeZ = hz - drop * fracUpper;
  const ankleZ = hz - drop * lerp(fracUpper, 1, 0.62);
  const isFront = socket.pairIndex < Math.ceil(socket.pairCount / 2);

  let kneePos: Vec3;
  let anklePos: Vec3;
  let footPos: Vec3;
  if (legStance === 'columnar') {
    const outY = hy + s * spreadOut * 0.28;
    kneePos = [hx + (isFront ? 0.01 : -0.015), outY, kneeZ];
    anklePos = [hx, outY * 1.04, ankleZ];
    footPos = [hx + 0.015, outY * 1.05, footZ + rFoot * 0.35];
  } else if (legStance === 'sprawled') {
    const outKneeY = hy + s * spreadOut * 0.95;
    const outFootY = hy + s * spreadOut * 1.12;
    const xFan = (isFront ? 0.045 : -0.045) * (1 - 0.25 * (socket.pairIndex % 2));
    kneePos = [hx + xFan * 0.65, outKneeY, hz + drop * 0.12];
    anklePos = [hx + xFan * 0.95, outFootY * 0.98, lerp(hz, footZ, 0.55)];
    footPos = [hx + xFan, outFootY, footZ + rFoot * 0.3];
  } else if (legStance === 'hover-strut') {
    const outY = hy + s * spreadOut * 0.65;
    kneePos = [hx + (isFront ? 0.03 : -0.03), outY, hz - drop * 0.38];
    anklePos = [hx + (isFront ? 0.01 : -0.02), outY * 1.08, hz - drop * 0.78];
    footPos = [hx, outY * 1.02, footZ + 0.02];
  } else {
    // Digitigrade: athletic S-curve knee/hock bend.
    const outY = hy + s * spreadOut * 0.32;
    const kneeShift = isFront ? -0.04 : 0.055;
    const hockShift = isFront ? 0.02 : -0.055;
    kneePos = [hx + kneeShift, outY, kneeZ];
    anklePos = [hx + hockShift, outY * 1.04, ankleZ];
    footPos = [hx + (isFront ? 0.035 : 0.01), outY * 1.02, footZ + rFoot * 0.35];
  }

  const start = b.vertFloatCount;
  const grazer = bodyPlan === 'grazer';
  const shovel = bodyPlan === 'burrower' && socket.pairIndex === 0;
  if (isGround) {
    // Bring the wrist back over the toe. Leave a broader heel for the digging blade.
    const lift = Math.min(drop * 0.22, rTop * 0.68);
    if (shovel) {
      kneePos = [hx - 0.025, hy + s * spreadOut * 0.8, hz * 0.82];
      anklePos = [hx + 0.04, hy + s * spreadOut, hz * 0.43];
      footPos = [hx + 0.07 + (lod.lod === 0 ? 0 : rTop * 0.7), anklePos[1], 0];
    }
    // The last ring is perpendicular to the shin. Keep it horizontal where it
    // doubles as a sole; only the close model stands on separate toes/blades.
    if (lod.lod === 1 || (!grazer && !shovel && lod.lod === 0)) {
      anklePos = [footPos[0], footPos[1], anklePos[2]];
    }
    footPos = [footPos[0], footPos[1], lod.lod === 0 && (grazer || shovel) ? lift : 0];
  }
  const hip: TubeStation = {
    pos: [hx, hy, hz + 0.02],
    rx: rTop * (isGround ? 1.22 : 1),
    ry: rTop * (isGround ? 1.32 : 1),
    tone: 0.28,
    u: uBase,
  };
  const knee: TubeStation = {
    pos: kneePos,
    rx: rMid,
    ry: rMid * (grazer ? 1.28 : 1),
    tone: 0.36,
    u: uBase + 0.035,
  };
  const ankle: TubeStation = {
    pos: anklePos,
    rx: rMid * 0.78,
    ry: rMid * (grazer ? 1.12 : 0.8),
    tone: 0.44,
    u: uBase + 0.06,
  };
  const heel: TubeStation = {
    pos: footPos,
    rx: rTop * (shovel ? 1.55 : 0.76),
    ry: rTop * (shovel ? (lod.lod === 0 ? 1.1 : 1.38) : 0.88),
    tone: 0.54,
    mat: footMat,
    u: uBase + 0.08,
  };
  const stations: TubeStation[] = isGround
    ? [
        hip,
        ...(lod.lod < 2 || socket.pairCount <= 2 ? [knee] : []),
        ...(lod.lod < 2 ? [ankle] : []),
        heel,
      ]
    : lod.lod === 2
      ? [
          { pos: [hx, hy, hz + 0.02], rx: rTop, ry: rTop, tone: 0.28, u: uBase },
          { pos: footPos, rx: rFoot, ry: rFoot, tone: 0.52, mat: footMat, u: uBase + 0.08 },
        ]
      : lod.lod === 1
        ? [
            { pos: [hx, hy, hz + 0.02], rx: rTop, ry: rTop, tone: 0.28, u: uBase },
            { pos: kneePos, rx: rMid, ry: rMid, tone: 0.36, u: uBase + 0.04 },
            { pos: footPos, rx: rFoot, ry: rFoot, tone: 0.54, mat: footMat, u: uBase + 0.08 },
          ]
        : [
            { pos: [hx, hy, hz + 0.025], rx: rTop * 1.15, ry: rTop * 1.15, tone: 0.25, u: uBase },
            { pos: kneePos, rx: rMid * 1.05, ry: rMid * 1.05, tone: 0.34, u: uBase + 0.03 },
            { pos: anklePos, rx: rMid * 0.76, ry: rMid * 0.76, tone: 0.44, u: uBase + 0.06 },
            {
              pos: footPos,
              rx: rFoot * 1.15,
              ry: rFoot * 0.9,
              tone: 0.58,
              mat: footMat,
              u: uBase + 0.09,
            },
          ];

  addSplineTube(b, stations, {
    part,
    sides: lod.limbSides,
    subdiv: lod.limbSubdiv,
    upHint: [1, 0, 0],
    capStart: 'flat',
    capEnd: !isGround && lod.lod === 0 ? 'dome' : 'flat',
    domeRings: 1,
    mat: bodyPlan === 'construct' ? MAT.trim : MAT.body,
    creaseDeg: bodyPlan === 'construct' ? 40 : 62,
  });

  if (lod.lod === 0 && (grazer || shovel)) {
    const [x, y, z] = footPos;
    if (grazer) {
      // Two splayed, flat-soled keratin lobes share the animated heel.
      for (const toe of [-1, 1]) {
        const tx = x + rTop * 0.34,
          ty = y + toe * rTop * 0.44;
        addSplineTube(
          b,
          [
            {
              pos: [tx, ty, z * 1.35],
              rx: rTop * 0.35,
              ry: rTop * 0.54,
              tone: 0.48,
              u: uBase + 0.08,
            },
            { pos: [tx, ty, 0], rx: rTop * 0.39, ry: rTop * 0.92, tone: 0.66, u: uBase + 0.1 },
          ],
          {
            part,
            mat: footMat,
            upHint: [1, 0, 0],
            sides: 5,
            subdiv: 1,
            capStart: 'flat',
            capEnd: 'flat',
          },
        );
      }
    } else {
      // Flatten and turn up the cutting edge ahead of the carpal pad.
      addSplineTube(
        b,
        [
          { pos: footPos, rx: rTop, ry: z * 0.64, tone: 0.42, u: uBase + 0.08 },
          {
            pos: [x + rTop, y, z * 0.45],
            rx: rTop * 1.62,
            ry: z * 0.45,
            tone: 0.56,
            u: uBase + 0.09,
          },
          {
            pos: [x + rTop * 2, y, z * 0.82],
            rx: rTop * 1.3,
            ry: z * 0.16,
            tone: 0.74,
            u: uBase + 0.1,
          },
        ],
        { part, mat: footMat, sides: 8, subdiv: 2, capStart: 'flat', capEnd: 'flat' },
      );
    }
  }
  if (isGround) {
    // A sloped shin tilts its terminal ring. Seat each complete leg (including
    // split toes) independently, without shearing the baked normals or UVs.
    let sole = Infinity;
    for (let i = start + 2; i < b.vertFloatCount; i += FAUNA_VERTEX_FLOATS)
      sole = Math.min(sole, b.verts[i] as number);
    for (let i = start + 2; i < b.vertFloatCount; i += FAUNA_VERTEX_FLOATS)
      b.verts[i] = (b.verts[i] as number) - sole;
  }
  b.addAoAnchor(socket.pos, rTop * 2.2, 0.44);
  if (legStance === 'hover-strut' && lod.lod === 0) {
    addEllipsoid(b, [footPos[0], footPos[1], footPos[2] - 0.012], [rFoot, rFoot, rFoot * 0.6], {
      part,
      segU: 8,
      segV: 4,
      tone: 1,
      mat: MAT.emissive,
      ao: 1,
      uStart: uBase,
      uEnd: uBase + 0.05,
    });
  }
}

function emitFinLimb(
  b: SplineMeshBuilder,
  socket: LimbSocket,
  genome: MorphologyGenome,
  lod: LodBudget,
): void {
  const part = resolveLegPartId(genome.bodyPlan, socket.pairIndex, socket.side);
  const s = socket.side;
  const [hx, hy, hz] = socket.pos;
  const finSpan = clamp(genome.limbTopology.footSpread * 0.95, 0.06, 0.22);
  const chord = clamp(genome.limbTopology.limbThickness * 2.4, 0.04, 0.14);
  addAirfoil(
    b,
    [
      {
        le: [hx + chord * 0.5, hy, hz],
        te: [hx - chord * 0.5, hy, hz],
        thick: 0.014,
        camber: 0.04,
        tone: 0.38,
        mat: MAT.body,
        topMat: MAT.crest,
        u: 0.45,
      },
      {
        le: [hx - chord * 0.15, hy + s * finSpan, hz - 0.03],
        te: [hx - chord * 0.85, hy + s * finSpan * 1.05, hz - 0.035],
        thick: 0.005,
        camber: 0.02,
        tone: 0.68,
        mat: MAT.membrane,
        topMat: MAT.crest,
        u: 0.62,
      },
    ],
    {
      part,
      chordSegs: Math.max(2, lod.wingChordSegs - 1),
      spanSubdiv: lod.lod === 0 ? 2 : 1,
      upHint: [0, 0, 1],
    },
  );
  b.addAoAnchor(socket.pos, 0.05, 0.35);
}

function emitWingPair(
  b: SplineMeshBuilder,
  roots: readonly [Vec3, Vec3],
  genome: MorphologyGenome,
  lod: LodBudget,
  scaleFactor: number,
  xOffset: number,
): void {
  const { wingOrFin, bodyPlan } = genome;
  const span = clamp(wingOrFin.spanRatio * 0.42 * scaleFactor, 0.18, 2.2);
  const aspect = clamp(wingOrFin.aspectRatio, 1.5, 13.5);
  const rootChord = clamp((span * 2) / aspect, 0.09, 0.36) * scaleFactor;
  const sweepRad = clamp(wingOrFin.sweepDeg, -12, 45) * DEG;
  const dihedralRad = clamp(wingOrFin.dihedralDeg, -14, 30) * DEG;

  const isSail = wingOrFin.kind === 'membrane-sail' || wingOrFin.kind === 'double-vane';
  const isFoil = wingOrFin.kind === 'pectoral-foil';
  const baseMat: FaunaMaterialId = isSail ? MAT.membrane : isFoil ? MAT.body : MAT.body;
  const topMat: FaunaMaterialId = isSail ? MAT.membrane : MAT.crest;
  const camber = isSail ? 0.09 : isFoil ? 0.04 : 0.07;

  const nSt = lod.wingStations;
  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const s = sideIdx === 0 ? -1 : 1;
    const part = bodyPlan === 'construct' ? (sideIdx === 0 ? 2 : 3) : sideIdx === 0 ? 1 : 2;
    const root = roots[sideIdx] as Vec3;
    const rx = root[0] + xOffset;
    const ry = root[1];
    const rz = root[2];

    const stations: AirfoilStation[] = [];
    for (let k = 0; k < nSt; k++) {
      // Pin the fold at half span at every detail; the fourth sample resolves the tip.
      const f = bodyPlan === 'glider' && nSt === 4 && k === 1 ? 0.5 : k / (nSt - 1);
      const y = ry + s * span * f;
      // A raised carpal fold breaks the resting outline even at three span samples.
      const fold = bodyPlan === 'glider' ? 1 - Math.abs(2 * f - 1) : 0;
      const archDihedral =
        Math.sin(dihedralRad) * span * f + (isSail ? Math.sin(f * Math.PI) * 0.04 : 0);
      const sweepBack = Math.tan(sweepRad) * span * f * (0.45 + 0.55 * f);
      const chordScale = isSail ? 1 - 0.62 * f * f + 0.14 * Math.sin(f * Math.PI) : 1 - 0.72 * f;
      const chord = Math.max(0.028, rootChord * chordScale);
      const leX = rx + rootChord * (0.35 + fold * 0.23) - sweepBack;
      const teX = leX - chord;
      const thick = clamp(rootChord * 0.14 * (1 - 0.75 * f), 0.005, 0.04);
      stations.push({
        le: [leX, y, rz + archDihedral + fold * span * 0.14],
        te: [teX, y, rz + archDihedral + fold * span * 0.09 - (isSail ? 0.008 : 0.004)],
        thick,
        camber: camber * (1 - 0.3 * f),
        tone: lerp(0.32, 0.78, f),
        topTone: lerp(0.42, 0.88, f),
        mat: f > 0.35 && isSail ? MAT.membrane : baseMat,
        topMat: f > 0.55 ? MAT.membrane : topMat,
        u: clamp(0.28 + f * 0.48, 0, 1),
      });
    }

    addAirfoil(b, stations, {
      part,
      chordSegs: lod.wingChordSegs,
      spanSubdiv: lod.wingSpanSubdiv,
      upHint: [0, 0, 1],
      creaseDeg: isSail ? 44 : 52,
    });

    // Leading-edge wing spar on membrane sails at LOD0 for unmistakable biological structure.
    if (isSail && lod.lod === 0) {
      addSplineTube(
        b,
        stations.map((st, i) => {
          const f = i / (nSt - 1),
            r = lerp(0.015, 0.006, f);
          return { pos: st.le, rx: r, ry: r, tone: lerp(0.28, 0.52, f), u: st.u };
        }),
        {
          part,
          sides: wingOrFin.kind === 'double-vane' ? 5 : 6,
          subdiv: lod.wingSpanSubdiv,
          capStart: 'dome',
          capEnd: 'dome',
          domeRings: 1,
          mat: MAT.horn,
        },
      );
    }
    b.addAoAnchor(root, rootChord * 0.42, 0.36);
  }
}

/** Emits all articulated limb pairs and aerodynamic wing/fin/ring-thruster modules. */
export function buildLimbsAndFoils(
  b: SplineMeshBuilder,
  genome: MorphologyGenome,
  mounts: BodyMountPoints,
  lod: LodBudget,
): void {
  for (let i = 0; i < mounts.limbSockets.length; i++) {
    const socket = mounts.limbSockets[i] as LimbSocket;
    if (genome.limbTopology.legStance === 'fin') {
      emitFinLimb(b, socket, genome, lod);
    } else {
      emitTerrestrialLeg(b, genome, socket, lod);
    }
  }

  const wingKind = genome.wingOrFin.kind;
  if (wingKind === 'none') return;

  if (wingKind === 'ring-thruster') {
    const majorR = clamp(mounts.chestWidth * 1.55 + genome.wingOrFin.spanRatio * 0.14, 0.18, 0.42);
    const minorR = clamp(majorR * 0.11, 0.014, 0.038);
    // `partId = 1` matches `fauna.wgsl` construct slow counter-rotating collar/ring animation!
    addRing(b, mounts.torsoCenter, majorR, minorR, {
      part: 1,
      majorSegs: lod.ringMajorSegs,
      minorSegs: lod.ringMinorSegs,
      tone: 0.65,
      mat: MAT.trim,
      pitch: clamp(genome.wingOrFin.dihedralDeg * DEG * 0.4, -0.35, 0.35),
      uBase: 0.5,
    });
    if (lod.lod === 0) {
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2;
        addEllipsoid(
          b,
          [
            mounts.torsoCenter[0] + Math.cos(ang) * majorR,
            mounts.torsoCenter[1] + Math.sin(ang) * majorR,
            mounts.torsoCenter[2],
          ],
          [minorR * 1.35, minorR * 1.35, minorR * 1.35],
          {
            part: 1,
            segU: 8,
            segV: 4,
            tone: 1,
            mat: MAT.emissive,
            ao: 1,
            uStart: 0.46,
            uEnd: 0.54,
          },
        );
      }
    }
    return;
  }

  const primaryScale = wingKind === 'pectoral-foil' ? 0.52 : 1.0;
  emitWingPair(b, mounts.wingRoots, genome, lod, primaryScale, 0);
  if (wingKind === 'double-vane' && lod.includeSecondaryWings) {
    emitWingPair(b, mounts.secondaryWingRoots, genome, lod, 0.72, -0.05);
  }
}
