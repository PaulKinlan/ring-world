// Dorsal ornament emitters (sail fins, sensor masts, carapace plates, and spine/plume crests).
import { FAUNA_MATERIAL_ID, type FaunaMaterialId, type MorphologyGenome } from '../types.ts';
import type { LodBudget } from './parts-body.ts';
import {
  addAirfoil,
  addEllipsoid,
  addPlate,
  addSplineTube,
  clamp,
  lerp,
  type SplineMeshBuilder,
  type TubeStation,
  type Vec3,
} from './spline-kit.ts';

const MAT = FAUNA_MATERIAL_ID;

/** Emits parametric dorsal ridge ornaments anchored along the torso spine curve (`partId = 0`). */
export function emitDorsalOrnament(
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

  const native = genome.bodyPlan !== 'construct' && genome.bodyPlan !== 'shoaler';
  if (kind === 'sail-fin') {
    // Sink the entire chord below the waist, not only the two end stations.
    const baseZ2 = sMid.pos[2] + sMid.ry * 0.85;
    const ceiling = native ? baseZ2 : Infinity;
    const baseZ1 = Math.min(ceiling, sFront.pos[2] + sFront.ry * 0.82);
    const baseZ3 = Math.min(ceiling, sRear.pos[2] + sRear.ry * 0.78);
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
      {
        part: 0,
        chordSegs: lod.lod === 0 ? 5 : 2,
        spanSubdiv: lod.lod === 0 ? 2 : 1,
        upHint: [0, 1, 0],
      },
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
      {
        part: 0,
        sides: lod.lod === 0 ? 8 : 4,
        subdiv: lod.lod === 0 ? 2 : 1,
        capStart: 'flat',
        mat: MAT.trim,
      },
    );
    addEllipsoid(b, mastTop, [0.022, 0.022, 0.022], {
      part: 0,
      segU: lod.lod === 0 ? 8 : 4,
      segV: lod.lod === 0 ? 4 : 3,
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
    const a = native && t >= 0.5 ? sMid : sFront;
    const bEnd = native && t < 0.5 ? sMid : sRear;
    const f = native ? (t < 0.5 ? 2 * t : 2 * t - 1) : t;
    const x = lerp(a.pos[0], bEnd.pos[0], f);
    const ry = lerp(a.ry, bEnd.ry, f);
    const rx = lerp(a.rx, bEnd.rx, f);
    const z = lerp(a.pos[2], bEnd.pos[2], f) + ry * (native ? 0.78 : 0.86);
    const scale = 0.72 + 0.28 * Math.sin(t * Math.PI);
    const h = ridgeHeight * scale;
    const uC = lerp(0.32, 0.74, t);

    if (kind === 'shell-carapace') {
      addEllipsoid(b, [x, 0, z - ry * 0.18], [0.075, rx * 1.04, h * 0.72], {
        part: 0,
        segU: lod.lod === 0 ? 10 : 5,
        segV: lod.lod === 0 ? 4 : 3,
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
        sides: lod.lod === 0 ? 6 : 4,
        stacks: lod.lod === 0 && count <= 5 ? 2 : 1,
      });
    }
  }
}
