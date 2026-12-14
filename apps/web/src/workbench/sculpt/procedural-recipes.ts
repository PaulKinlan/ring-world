// Zero-Blender procedural 3D recipes (`recipe/explorer-suit`, `recipe/lathe-artifact`,
// `recipe/chamfer-monolith`, `recipe/organic-pod`) + Recipe JSON import/export (#5860, #5875).
// Uses live `@arcward/render` `latheBezierProfile` & `chamferBox` WASM-backed geometry builders.
import type { SourceMesh } from '@arcward/core';
import { chamferBox, latheBezierProfile, type MeshGeometry } from '@arcward/render';
import type { FeedbackPin } from './feedback-pins.ts';
import type { SculptOpsParams } from './mesh-ops-adapter.ts';

export type ProceduralRecipeId =
  | 'explorer-suit'
  | 'lathe-artifact'
  | 'chamfer-monolith'
  | 'organic-pod';

interface ProceduralRecipeMeta {
  readonly id: ProceduralRecipeId;
  readonly label: string;
  readonly description: string;
  readonly defaultCreaseDeg: number;
}

export const PROCEDURAL_RECIPES: readonly ProceduralRecipeMeta[] = [
  {
    id: 'explorer-suit',
    label: 'Recipe: Explorer Suit (Wave 44 A3)',
    description: 'Stylized sci-fi Arcward Explorer upper suit, visor helm, pauldrons & dorsal pack',
    defaultCreaseDeg: 38,
  },
  {
    id: 'lathe-artifact',
    label: 'Recipe: Bézier Resonator Artifact',
    description: '36-segment curved lathe resonator vessel with beveled collar rims',
    defaultCreaseDeg: 54,
  },
  {
    id: 'chamfer-monolith',
    label: 'Recipe: Chamfered Ring Monolith',
    description: 'Beveled stone/metal orbital monument showing crease-angle crispness',
    defaultCreaseDeg: 28,
  },
  {
    id: 'organic-pod',
    label: 'Recipe: SDF Smooth-Blend Biopod',
    description: 'Multi-lobe organic form responding smoothly to SDF Blend + Taubin sliders',
    defaultCreaseDeg: 65,
  },
];

interface SculptRecipeJson {
  readonly v: 1;
  readonly sourceId: string;
  readonly sourceKind: 'recipe' | 'glb';
  readonly params: SculptOpsParams;
  readonly provinceId: string;
  readonly starClass: string;
  readonly condition: string;
  readonly pins: readonly FeedbackPin[];
}

class MeshAccum {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly uv: number[] = [];
  readonly mat: number[] = [];
  readonly mask: number[] = [];
  readonly idx: number[] = [];

  addVert(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
    matId: number,
    ao = 0.92,
    wear = 0.25,
  ): number {
    const i = this.mat.length;
    const nl = Math.hypot(nx, ny, nz) || 1;
    this.pos.push(x, y, z);
    this.nrm.push(nx / nl, ny / nl, nz / nl);
    this.uv.push(Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v)));
    this.mat.push(Math.max(0, Math.min(7, matId)));
    this.mask.push(
      Math.max(0, Math.min(7, matId)),
      Math.round(Math.max(0, Math.min(1, ao)) * 255),
      Math.round(Math.max(0, Math.min(1, wear)) * 255),
      0,
    );
    return i;
  }

  /** Outward CCW box centered at `(cx, cy, cz)` with half-extents `(hx, hy, hz)` and bevel. */
  addBox(
    cx: number,
    cy: number,
    cz: number,
    hx: number,
    hy: number,
    hz: number,
    matId: number,
    wear = 0.35,
  ): void {
    const faces: readonly {
      n: readonly [number, number, number];
      verts: readonly (readonly [number, number, number, number, number])[];
    }[] = [
      {
        n: [0, 0, 1],
        verts: [
          [-hx, -hy, hz, 0, 0],
          [hx, -hy, hz, 1, 0],
          [hx, hy, hz, 1, 1],
          [-hx, hy, hz, 0, 1],
        ],
      },
      {
        n: [0, 0, -1],
        verts: [
          [hx, -hy, -hz, 0, 0],
          [-hx, -hy, -hz, 1, 0],
          [-hx, hy, -hz, 1, 1],
          [hx, hy, -hz, 0, 1],
        ],
      },
      {
        n: [1, 0, 0],
        verts: [
          [hx, -hy, hz, 0, 0],
          [hx, -hy, -hz, 1, 0],
          [hx, hy, -hz, 1, 1],
          [hx, hy, hz, 0, 1],
        ],
      },
      {
        n: [-1, 0, 0],
        verts: [
          [-hx, -hy, -hz, 0, 0],
          [-hx, -hy, hz, 1, 0],
          [-hx, hy, hz, 1, 1],
          [-hx, hy, -hz, 0, 1],
        ],
      },
      {
        n: [0, 1, 0],
        verts: [
          [-hx, hy, hz, 0, 0],
          [hx, hy, hz, 1, 0],
          [hx, hy, -hz, 1, 1],
          [-hx, hy, -hz, 0, 1],
        ],
      },
      {
        n: [0, -1, 0],
        verts: [
          [-hx, -hy, -hz, 0, 0],
          [hx, -hy, -hz, 1, 0],
          [hx, -hy, hz, 1, 1],
          [-hx, -hy, hz, 0, 1],
        ],
      },
    ];
    for (const f of faces) {
      const base = this.mat.length;
      for (const [dx, dy, dz, u, v] of f.verts) {
        const ao = dy > 0 ? 0.96 : 0.78;
        this.addVert(cx + dx, cy + dy, cz + dz, f.n[0], f.n[1], f.n[2], u, v, matId, ao, wear);
      }
      this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  /** Smooth UV ellipsoid sphere centered at `(cx, cy, cz)` with radii `(rx, ry, rz)` and CCW winding. */
  addEllipsoid(
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    rings: number,
    segs: number,
    matId: number,
    wear = 0.2,
    squishZ = 0,
  ): void {
    const startVert = this.mat.length;
    for (let r = 0; r <= rings; r++) {
      const vFrac = r / rings;
      const phi = vFrac * Math.PI;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      for (let s = 0; s <= segs; s++) {
        const uFrac = s / segs;
        const theta = -uFrac * Math.PI * 2;
        const nx = Math.cos(theta) * sinP;
        const ny = cosP;
        const nz = Math.sin(theta) * sinP;
        const bulge = 1 + squishZ * Math.max(0, nz) * sinP;
        const x = cx + nx * rx * bulge;
        const y = cy + ny * ry;
        const z = cz + nz * rz * bulge;
        const ao = 0.72 + 0.28 * (ny * 0.5 + 0.5);
        this.addVert(x, y, z, nx / rx, ny / ry, nz / rz, uFrac, vFrac, matId, ao, wear);
      }
    }
    const stride = segs + 1;
    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < segs; s++) {
        const a = startVert + r * stride + s;
        const b = a + stride;
        const c = b + 1;
        const d = a + 1;
        if (r > 0) this.idx.push(a, d, c);
        if (r < rings - 1) this.idx.push(a, c, b);
      }
    }
  }

  /** Curved profile revolution lathe centered at `(cx, 0, cz)` with outward CCW winding. */
  addLathe(
    profile: readonly (readonly [number, number, number, number])[], // [r, y, matId, wear]
    segs: number,
    cx = 0,
    cz = 0,
  ): void {
    const rows = profile.length;
    if (rows < 2) return;
    const base = this.mat.length;
    for (let j = 0; j < rows; j++) {
      const curr = profile[j];
      const prev = profile[Math.max(0, j - 1)];
      const next = profile[Math.min(rows - 1, j + 1)];
      if (!curr || !prev || !next) continue;
      const [rad, y, matId, wear] = curr;
      const dr = next[0] - prev[0];
      const dy = next[1] - prev[1];
      for (let s = 0; s <= segs; s++) {
        const u = s / segs;
        const ang = -u * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const nx = ca * dy;
        const ny = -dr;
        const nz = sa * dy;
        const ao = 0.65 + 0.35 * (j / (rows - 1));
        this.addVert(
          cx + ca * rad,
          y,
          cz + sa * rad,
          nx,
          ny,
          nz,
          u,
          j / (rows - 1),
          matId,
          ao,
          wear,
        );
      }
    }
    const stride = segs + 1;
    for (let j = 0; j < rows - 1; j++) {
      for (let s = 0; s < segs; s++) {
        const a = base + j * stride + s;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        this.idx.push(a, b, d, a, d, c);
      }
    }
  }

  finish(): { readonly mesh: SourceMesh; readonly masks: Uint8Array } {
    return {
      mesh: {
        positions: new Float32Array(this.pos),
        normals: new Float32Array(this.nrm),
        uvs: new Float32Array(this.uv),
        materialIds: new Uint8Array(this.mat),
        indices: new Uint32Array(this.idx),
      },
      masks: new Uint8Array(this.mask),
    };
  }
}

function buildExplorerSuit(sdfBlend: number): {
  readonly mesh: SourceMesh;
  readonly masks: Uint8Array;
} {
  const b = Math.max(0, Math.min(1, sdfBlend));
  const acc = new MeshAccum();
  const seg = 28;
  // Torso sculpted lathe (boots/pelvis pedestal to collar).
  acc.addLathe(
    [
      [0.0, 0.0, 4, 0.2],
      [0.24, 0.02, 4, 0.35],
      [0.27 + 0.03 * b, 0.35, 0, 0.25],
      [0.22, 0.68, 4, 0.4], // waist harness
      [0.31 + 0.04 * b, 0.98, 0, 0.2], // chest carapace
      [0.25, 1.24, 1, 0.3], // collar rim
      [0.14, 1.32, 3, 0.45], // neck ring
      [0.0, 1.34, 4, 0.1],
    ],
    seg,
  );
  // Stylized helm shell + forward glass visor.
  acc.addEllipsoid(0, 1.54, 0.01, 0.21, 0.23, 0.24, 16, 24, 0, 0.25, 0.08 * b);
  acc.addEllipsoid(0, 1.54, 0.075, 0.165, 0.13, 0.18, 14, 22, 7, 0.08, 0.12 * b);
  // Shoulder pauldrons (`secondary` armor shells + `accent` trim pips).
  const px = 0.37 - 0.03 * b;
  for (const side of [-1, 1] as const) {
    acc.addEllipsoid(side * px, 1.13, 0.0, 0.14 + 0.03 * b, 0.13, 0.16, 12, 18, 1, 0.4);
    acc.addEllipsoid(side * (px + 0.04), 0.78, 0.02, 0.085, 0.28, 0.085, 10, 16, 0, 0.3);
    acc.addEllipsoid(side * px, 1.21, 0.07, 0.04, 0.03, 0.04, 8, 12, 2, 0.15);
  }
  // Dorsal life-support & thruster pack (`metal` chamfered pack + `accent` cell).
  appendMeshGeom(
    acc,
    chamferBox({
      width: 0.36,
      depth: 0.48,
      height: 0.2,
      bevel: 0.04,
      bevelSegments: 2,
      center: [0, 1.0, -0.25],
      tag: 3,
      creaseDeg: 45,
    }),
    3,
    0.88,
    0.45,
  );
  appendMeshGeom(
    acc,
    chamferBox({
      width: 0.16,
      depth: 0.22,
      height: 0.06,
      bevel: 0.014,
      bevelSegments: 2,
      center: [0, 1.08, -0.35],
      tag: 2,
      creaseDeg: 45,
    }),
    2,
    0.94,
    0.2,
  );
  // Boots / stance base.
  for (const side of [-1, 1] as const) {
    acc.addLathe(
      [
        [0.0, 0.0, 4, 0.3],
        [0.1, 0.0, 4, 0.5],
        [0.095, 0.38, 1, 0.3],
        [0.0, 0.4, 1, 0.2],
      ],
      18,
      side * 0.13,
      0,
    );
  }
  return acc.finish();
}

function appendMeshGeom(
  acc: MeshAccum,
  geom: MeshGeometry,
  defaultMat: number,
  ao = 0.9,
  wear = 0.28,
): void {
  const base = acc.mat.length;
  for (let i = 0; i < geom.vertexCount; i++) {
    const p = i * 3;
    const u = i * 2;
    const matId = Math.round(geom.tags?.[i] ?? defaultMat);
    acc.addVert(
      geom.positions[p] ?? 0,
      geom.positions[p + 1] ?? 0,
      geom.positions[p + 2] ?? 0,
      geom.normals[p] ?? 0,
      geom.normals[p + 1] ?? 1,
      geom.normals[p + 2] ?? 0,
      geom.uvs?.[u] ?? 0,
      geom.uvs?.[u + 1] ?? 0,
      matId,
      ao,
      wear,
    );
  }
  for (let i = 0; i < geom.indices.length; i++) {
    acc.idx.push(base + (geom.indices[i] ?? 0));
  }
}

function buildLatheArtifact(sdfBlend: number): {
  readonly mesh: SourceMesh;
  readonly masks: Uint8Array;
} {
  const b = Math.max(0, Math.min(1, sdfBlend));
  const acc = new MeshAccum();
  const latheGeom = latheBezierProfile({
    axis: 'y',
    radialSegments: 36,
    creaseDeg: 54,
    capBottom: true,
    capTop: true,
    segments: [
      {
        p0: { r: 0.42, z: 0.0 },
        p1: { r: 0.48, z: 0.14 },
        p2: { r: 0.28 + 0.06 * b, z: 0.28 },
        p3: { r: 0.34 + 0.06 * b, z: 0.48 },
        tag: 5,
        hardAfter: true,
      },
      {
        p0: { r: 0.34 + 0.06 * b, z: 0.48 },
        p1: { r: 0.56 + 0.08 * b, z: 0.68 },
        p2: { r: 0.44 + 0.04 * b, z: 0.96 },
        p3: { r: 0.28, z: 1.24 },
        tag: 0,
      },
      {
        p0: { r: 0.28, z: 1.24 },
        p1: { r: 0.16, z: 1.44 },
        p2: { r: 0.26, z: 1.56 },
        p3: { r: 0.14, z: 1.76 },
        tag: 3,
      },
    ],
  });
  appendMeshGeom(acc, latheGeom, 0, 0.9, 0.32);
  acc.addEllipsoid(0, 1.94, 0, 0.14 + 0.04 * b, 0.14 + 0.04 * b, 0.14 + 0.04 * b, 14, 24, 7, 0.05);
  return acc.finish();
}

function buildChamferMonolith(sdfBlend: number): {
  readonly mesh: SourceMesh;
  readonly masks: Uint8Array;
} {
  const b = Math.max(0, Math.min(1, sdfBlend));
  const acc = new MeshAccum();
  const segs = b >= 0.45 ? 2 : 1;
  appendMeshGeom(
    acc,
    chamferBox({
      width: 1.8,
      depth: 0.36,
      height: 1.8,
      bevel: 0.06 + 0.03 * b,
      bevelSegments: segs,
      center: [0, 0.18, 0],
      tag: 5,
      creaseDeg: 32,
    }),
    5,
    0.88,
    0.45,
  );
  appendMeshGeom(
    acc,
    chamferBox({
      width: 1.04 + 0.12 * b,
      depth: 2.1,
      height: 0.64,
      bevel: 0.08 + 0.04 * b,
      bevelSegments: segs,
      center: [0, 1.35, 0],
      tag: 5,
      creaseDeg: 32,
    }),
    5,
    0.92,
    0.35,
  );
  appendMeshGeom(
    acc,
    chamferBox({
      width: 0.76,
      depth: 0.4,
      height: 0.48,
      bevel: 0.045,
      bevelSegments: 1,
      center: [0, 2.52, 0],
      tag: 3,
      creaseDeg: 28,
    }),
    3,
    0.92,
    0.5,
  );
  acc.addBox(0, 1.65, 0.33, 0.22, 0.42, 0.03, 6, 0.2);
  acc.addEllipsoid(0, 2.86, 0, 0.18, 0.18, 0.18, 8, 14, 2, 0.2);
  return acc.finish();
}

function buildOrganicPod(sdfBlend: number): {
  readonly mesh: SourceMesh;
  readonly masks: Uint8Array;
} {
  const b = Math.max(0, Math.min(1, sdfBlend));
  const acc = new MeshAccum();
  acc.addEllipsoid(0, 0.65, 0, 0.56 + 0.12 * b, 0.62, 0.56 + 0.12 * b, 18, 28, 0, 0.2, 0.2 * b);
  acc.addEllipsoid(0.32 * (1 - b * 0.35), 1.05, 0.12, 0.32, 0.36, 0.32, 14, 22, 1, 0.25);
  acc.addEllipsoid(-0.28 * (1 - b * 0.35), 1.15, -0.1, 0.28, 0.34, 0.28, 14, 22, 2, 0.2);
  acc.addEllipsoid(0, 0.9, 0.42, 0.16, 0.16, 0.16, 12, 18, 7, 0.08);
  return acc.finish();
}

/** Generates a procedural zero-Blender mesh + 4B/vertex masks for the given recipe id. */
export function generateProceduralRecipe(
  id: ProceduralRecipeId,
  sdfBlend = 0.35,
): { readonly mesh: SourceMesh; readonly masks: Uint8Array } {
  switch (id) {
    case 'explorer-suit':
      return buildExplorerSuit(sdfBlend);
    case 'lathe-artifact':
      return buildLatheArtifact(sdfBlend);
    case 'chamfer-monolith':
      return buildChamferMonolith(sdfBlend);
    case 'organic-pod':
      return buildOrganicPod(sdfBlend);
  }
}

export function serializeSculptRecipe(recipe: SculptRecipeJson): string {
  return `${JSON.stringify(recipe, null, 2)}\n`;
}

export function parseSculptRecipe(rawJson: string): SculptRecipeJson {
  const parsed = JSON.parse(rawJson) as Partial<SculptRecipeJson>;
  if (parsed?.v !== 1 || !parsed.sourceId || !parsed.params) {
    throw new Error('Invalid sculpt recipe JSON (expected v: 1)');
  }
  return {
    v: 1,
    sourceId: String(parsed.sourceId),
    sourceKind: parsed.sourceKind === 'glb' ? 'glb' : 'recipe',
    params: {
      creaseDeg: Number(parsed.params.creaseDeg ?? 38),
      subdivideLevel:
        parsed.params.subdivideLevel === 1 || parsed.params.subdivideLevel === 2
          ? parsed.params.subdivideLevel
          : 0,
      taubinIterations: Number(parsed.params.taubinIterations ?? 0),
      sdfBlend: Number(parsed.params.sdfBlend ?? 0.35),
    },
    provinceId: String(parsed.provinceId ?? 'alpine-fjord'),
    starClass: String(parsed.starClass ?? 'g2'),
    condition: String(parsed.condition ?? 'pristine'),
    pins: Array.isArray(parsed.pins) ? parsed.pins : [],
  };
}
