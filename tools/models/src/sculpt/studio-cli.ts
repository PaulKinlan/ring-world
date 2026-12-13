// Dev studio CLI & JSON-stdin runner bridging Wave 44-A `tools/models/src/sculpt/`
// bounded v128 WASM geometry & Wave 44-B Explorer Suit to `/wb/sculpt/` (#5875).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SourceMesh } from '@arcward/core';
import { buildExplorerSuitRecipe } from '../recipes/explorer-suit.ts';
import {
  buildSculptLodsAndGlb,
  computeSculptCreaseNormals,
  meshSdfSurfaceNets,
  sdfCapsule,
  sdfSmoothSubtract,
  sdfSmoothUnion,
  sdfSphere,
  sdfTorus,
  sdfTranslate,
  sdfTwistY,
  subdivideCatmullClark,
  subdivideLoop,
  taubinSmooth,
} from './index.ts';
import type { CreaseEdge, QuadCage, TriCage } from './types.ts';

export type Wave44StudioPresetId =
  | 'wave44/explorer-suit'
  | 'wave44/sdf-beacon-pod'
  | 'wave44/catmull-helm'
  | 'wave44/loop-carapace';

export interface Wave44PresetMeta {
  readonly id: Wave44StudioPresetId;
  readonly label: string;
  readonly description: string;
  readonly defaultCreaseDeg: number;
  readonly reliefUrl?: string;
}

export const WAVE44_STUDIO_PRESETS: readonly Wave44PresetMeta[] = [
  {
    id: 'wave44/explorer-suit',
    label: 'Wave 44-B: Explorer Suit Rig (WASM + QEM 3-LOD)',
    description:
      '18-part articulated Wave 44-A/B Explorer Suit built via Surface-Nets, Catmull-Clark, Loop, Taubin & QEM',
    defaultCreaseDeg: 38,
    reliefUrl: '/_/sculpt/models/relief?presetId=wave44%2Fexplorer-suit',
  },
  {
    id: 'wave44/sdf-beacon-pod',
    label: 'Wave 44-A: Volumetric SDF Beacon Pod (v128 Surface-Nets)',
    description:
      'Smooth CSG + twisted fins via f32x4 SDF bytecode & dual Surface-Nets + Taubin smoothing',
    defaultCreaseDeg: 68,
  },
  {
    id: 'wave44/catmull-helm',
    label: 'Wave 44-A: Survey Helm Cage (Catmull-Clark Semi-Sharp)',
    description: 'Pixar semi-sharp Catmull-Clark quad cage with creased visor aperture',
    defaultCreaseDeg: 36,
  },
  {
    id: 'wave44/loop-carapace',
    label: 'Wave 44-A: Exo Carapace (Loop Triangle Subdivision)',
    description: 'Loop subdivided armored tri shell with creased spine ridge',
    defaultCreaseDeg: 40,
  },
];

const PRESET_SET = new Set<string>(WAVE44_STUDIO_PRESETS.map((p) => p.id));

export interface Wave44BuildRequest {
  readonly presetId: string;
  readonly sdfBlend?: number;
  readonly subdivideLevel?: number;
  readonly taubinIterations?: number;
  readonly creaseDeg?: number;
}

export interface Wave44BuildResponse {
  readonly ok: boolean;
  readonly presetId: string;
  readonly glbBase64?: string;
  readonly vertexCount?: number;
  readonly triangleCounts?: readonly [number, number, number];
  readonly reliefUrl?: string;
  readonly buildMs?: number;
  readonly errorCode?: string;
  readonly error?: string;
}

function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(lo, Math.min(hi, n));
}

function buildQuadBoxCage(): QuadCage {
  // Visor-shaped tapered octal helm quad cage (closed manifold, outward CCW).
  const positions = new Float32Array([
    -0.32, 0.0, 0.36, 0.32, 0.0, 0.36, 0.36, 0.0, -0.34, -0.36, 0.0, -0.34, -0.26, 0.62, 0.3, 0.26,
    0.62, 0.3, 0.3, 0.66, -0.28, -0.3, 0.66, -0.28,
  ]);
  const faces = [
    [0, 1, 5, 4], // front visor plate
    [1, 2, 6, 5], // +X cheek
    [2, 3, 7, 6], // back shell
    [3, 0, 4, 7], // -X cheek
    [4, 5, 6, 7], // crown
    [3, 2, 1, 0], // collar base
  ] as const;
  const creases: readonly CreaseEdge[] = [
    { a: 0, b: 1, weight: 0.9 },
    { a: 4, b: 5, weight: 0.75 },
    { a: 0, b: 4, weight: 0.65 },
    { a: 1, b: 5, weight: 0.65 },
    { a: 0, b: 3, weight: 1.0 },
    { a: 1, b: 2, weight: 1.0 },
    { a: 2, b: 3, weight: 1.0 },
  ];
  const faceMaterialIds = new Uint8Array([7, 0, 0, 0, 1, 3]);
  return { positions, faces, creases, faceMaterialIds };
}

function buildTriCarapaceCage(): TriCage {
  // Armored octagonal carapace shell tri cage (closed outward CCW).
  const positions = new Float32Array([
    0, 0.0, 0, 0.42, 0.55, 0.34, -0.42, 0.55, 0.34, -0.46, 0.6, -0.32, 0.46, 0.6, -0.32, 0, 1.38,
    0.04, 0, 1.15, -0.38, 0, 1.15, 0.38,
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 1, 7, 2, 2, 7, 5, 1, 5, 7, 1, 4, 5, 4, 6, 5, 3, 5, 6, 2, 5,
    3, 3, 6, 4,
  ]);
  const creases: readonly CreaseEdge[] = [
    { a: 5, b: 6, weight: 0.95 },
    { a: 5, b: 7, weight: 0.65 },
    { a: 1, b: 2, weight: 0.5 },
  ];
  return { positions, indices, creases };
}

function finalizePostProcess(
  mesh: SourceMesh,
  taubinIters: number,
  creaseDeg: number,
  bakeAoWear: boolean,
): {
  readonly glb: Uint8Array;
  readonly vertexCount: number;
  readonly triangleCounts: readonly [number, number, number];
} {
  const smoothedPos =
    taubinIters > 0
      ? taubinSmooth(mesh.positions, mesh.indices, { iterations: taubinIters, useWasm: true })
      : mesh.positions;
  const normalized = computeSculptCreaseNormals(smoothedPos, mesh.indices, {
    creaseDeg,
    uvs: mesh.uvs,
    materialIds: mesh.materialIds,
  });
  const exported = buildSculptLodsAndGlb(normalized, { kind: 'prop', bakeAoWear });
  const lod0 = exported.lods[0];
  return {
    glb: exported.glb,
    vertexCount: Math.floor(lod0.positions.length / 3),
    triangleCounts: exported.triangleCounts,
  };
}

/** Builds a Wave 44-A/B preset strictly from allowlisted preset IDs. */
export function buildWave44StudioPreset(req: Wave44BuildRequest): Wave44BuildResponse {
  if (!req || typeof req.presetId !== 'string' || !PRESET_SET.has(req.presetId)) {
    return {
      ok: false,
      presetId: String(req?.presetId ?? ''),
      errorCode: 'INVALID_PRESET',
      error: `Unknown Wave 44 preset '${String(req?.presetId ?? '')}'`,
    };
  }

  const presetId = req.presetId as Wave44StudioPresetId;
  const sdfBlend = clampNum(req.sdfBlend, 0, 1, 0.35);
  const subdivRaw = Math.round(clampNum(req.subdivideLevel, 0, 2, 1));
  const taubinIters = Math.round(clampNum(req.taubinIterations, 0, 20, 4));
  const creaseDeg = clampNum(req.creaseDeg, 0, 179, 38);
  const t0 = performance.now();

  if (presetId === 'wave44/explorer-suit') {
    const suit = buildExplorerSuitRecipe();
    const out =
      taubinIters !== 4 || creaseDeg !== 38
        ? finalizePostProcess(suit.mesh, Math.max(0, taubinIters - 4), creaseDeg, false)
        : {
            glb: suit.glb,
            vertexCount: suit.vertexCount,
            triangleCounts: suit.triangleCounts,
          };
    return {
      ok: true,
      presetId,
      glbBase64: Buffer.from(out.glb).toString('base64'),
      vertexCount: out.vertexCount,
      triangleCounts: out.triangleCounts,
      reliefUrl: '/_/sculpt/models/relief?presetId=wave44%2Fexplorer-suit',
      buildMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  if (presetId === 'wave44/sdf-beacon-pod') {
    const k = 0.06 + sdfBlend * 0.2;
    const core = sdfSmoothUnion(
      sdfCapsule([0, 0.4, 0], [0, 1.42, 0], 0.28, 0.2),
      sdfTranslate(sdfTorus(0.38, 0.13), [0, 0.86, 0]),
      k,
    );
    const crown = sdfSmoothUnion(core, sdfSphere(0.24, [0, 1.56, 0]), k * 0.85);
    const fins = sdfTwistY(
      sdfCapsule([-0.38, 0.56, 0], [0.38, 0.56, 0], 0.11, 0.11),
      sdfBlend * 0.5,
    );
    const carved = sdfSmoothSubtract(
      sdfSmoothUnion(crown, fins, k),
      sdfSphere(0.16, [0, 1.02, 0.34]),
      0.04,
    );
    const sdfMesh = meshSdfSurfaceNets(carved, {
      bounds: { min: [-0.85, -0.05, -0.85], max: [0.85, 1.95, 0.85] },
      resolution: 33,
      taubinIterations: taubinIters,
      creaseDeg: Math.max(creaseDeg, 58),
      materialId: 0,
      useWasm: true,
    });
    const out = buildSculptLodsAndGlb(sdfMesh, { kind: 'prop', bakeAoWear: true });
    return {
      ok: true,
      presetId,
      glbBase64: Buffer.from(out.glb).toString('base64'),
      vertexCount: Math.floor(out.lods[0].positions.length / 3),
      triangleCounts: out.triangleCounts,
      buildMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  if (presetId === 'wave44/catmull-helm') {
    const levels = Math.max(1, subdivRaw);
    const mesh = subdivideCatmullClark(buildQuadBoxCage(), {
      levels,
      creaseDeg,
      useWasm: true,
    });
    const out = finalizePostProcess(mesh, taubinIters, creaseDeg, true);
    return {
      ok: true,
      presetId,
      glbBase64: Buffer.from(out.glb).toString('base64'),
      vertexCount: out.vertexCount,
      triangleCounts: out.triangleCounts,
      buildMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  const levels = Math.max(1, subdivRaw);
  const mesh = subdivideLoop(buildTriCarapaceCage(), {
    levels,
    creaseDeg,
    materialId: 1,
    useWasm: true,
  });
  const out = finalizePostProcess(mesh, taubinIters, creaseDeg, true);
  return {
    ok: true,
    presetId,
    glbBase64: Buffer.from(out.glb).toString('base64'),
    vertexCount: out.vertexCount,
    triangleCounts: out.triangleCounts,
    buildMs: Number((performance.now() - t0).toFixed(2)),
  };
}

function writeStdoutLine(value: string): Promise<void> {
  return new Promise((resolveWrite, rejectWrite) => {
    process.stdout.write(`${value}\n`, (err) => {
      if (err) rejectWrite(err);
      else resolveWrite();
    });
  });
}

export async function runSculptStudioCli(argv: readonly string[]): Promise<number> {
  if (argv.includes('--list')) {
    await writeStdoutLine(JSON.stringify({ ok: true, presets: WAVE44_STUDIO_PRESETS }));
    return 0;
  }
  if (argv.includes('--json-stdin')) {
    let parsed: Wave44BuildRequest;
    try {
      parsed = JSON.parse(readFileSync(0, 'utf8')) as Wave44BuildRequest;
    } catch {
      await writeStdoutLine(
        JSON.stringify({
          ok: false,
          presetId: '',
          errorCode: 'INVALID_INPUT',
          error: 'invalid stdin JSON',
        }),
      );
      return 1;
    }
    const res = buildWave44StudioPreset(parsed);
    await writeStdoutLine(JSON.stringify(res));
    return res.ok ? 0 : 1;
  }
  await writeStdoutLine('Usage: studio-cli.ts <--list | --json-stdin>');
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) {
  runSculptStudioCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
