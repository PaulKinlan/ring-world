// One rigidly partitioned model: no separately streamed wing can outlive its pilot.
import type { SourceMesh } from '@arcward/core';
import { buildExplorerParts, EXPLORER_SUIT_BONE } from '../src/recipes/explorer-suit-parts.ts';
import { simplifyQemFast } from '../src/sculpt/index.ts';
import { addClosedLoft, addStrut, addSweptBeam, type MeshAcc, pt, TAU } from './craft-loft.ts';
import { buildFlightRigModel } from './flight-rig.ts';
import { GLIDER_WING_SIZE } from './glider-wing.ts';

// Keep the bind pose and remove unused vertices after Explorer part simplification.
function append(acc: MeshAcc, mesh: SourceMesh) {
  const remap = new Map<number, number>();
  for (const i of mesh.indices) {
    let index = remap.get(i);
    if (index === undefined) {
      index = acc.positions.length / 3;
      remap.set(i, index);
      acc.positions.push(
        mesh.positions[i * 3] ?? 0,
        Math.max(0, mesh.positions[i * 3 + 1] ?? 0),
        mesh.positions[i * 3 + 2] ?? 0,
      );
      acc.normals.push(...mesh.normals.subarray(i * 3, i * 3 + 3));
      acc.uvs.push(...mesh.uvs.subarray(i * 2, i * 2 + 2));
      const mat = mesh.materialIds[i] ?? 0;
      acc.materialIds.push(mat === 7 ? 5 : mat);
    }
    acc.indices.push(index);
  }
}

function sail(acc: MeshAcc, side: number) {
  // The fixed yoke meets the movable spar at |x|=.35. Keep triangles on
  // their own side of this joint (model-attitude.wgsl.ts), including ribs.
  addStrut(acc, pt(side * 0.139, 1.254, -0.27), pt(side * 0.325, 1.48, -0.28), 0.035, 0.026, 10, 3);
  addStrut(acc, pt(side * 0.3, 1.48, -0.28), pt(side * 0.3499, 1.48, -0.28), 0.052, 0.052, 16, 2);
  const spine = [];
  const rings = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const x = side * (0.3501 + (GLIDER_WING_SIZE.spanM / 2 - 0.3501) * t);
    const y = 1.48 + 0.16 * Math.sin(t * Math.PI) + 0.13 * t ** 5;
    const z = -0.28 - 0.42 * t * t;
    const chord = (0.52 + 0.62 * Math.sin(Math.PI * t)) * (1 - 0.72 * t ** 4);
    const radius = 0.032 - 0.02 * t;
    spine.push({ pos: pt(i === 0 ? side * 0.36 : x, y, z), rx: radius, ry: radius });
    // Lenticular sections form a continuous cambered membrane between battens.
    rings.push(
      Array.from({ length: 16 }, (_, j) => {
        const a = (j * TAU) / 16;
        const u = (1 - Math.cos(a)) / 2;
        return pt(
          x,
          y + chord * (0.24 * u * (1 - u) + 0.014 * Math.sin(a)),
          z + chord * (0.18 - u),
        );
      }),
    );
    if (i % 3 === 0) {
      addSweptBeam(
        acc,
        Array.from({ length: 9 }, (_, j) => {
          const u = j / 8;
          return {
            pos: pt(
              i === 0 ? side * 0.37 : x,
              y + chord * 0.24 * u * (1 - u),
              z + chord * (0.18 - u),
            ),
            rx: 0.018,
            ry: 0.018,
          };
        }),
        8,
        () => 3,
        2,
      );
    }
  }
  addClosedLoft(
    acc,
    rings,
    (i, j) => (i >= 22 || j === 0 || j === 15 ? 2 : Math.floor(i / 3) % 2),
    3,
    2,
  );
  addSweptBeam(acc, spine, 12, () => 3, 2);
}

export function buildWingSuit() {
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };
  const rig = buildFlightRigModel();
  append(acc, rig.mesh);
  for (const part of buildExplorerParts()) {
    if (part.boneId === EXPLORER_SUIT_BONE.backpack) continue;
    append(acc, simplifyQemFast(part.mesh, part.lodTargets[0]).mesh);
  }
  for (const side of [-1, 1]) sail(acc, side);
  return {
    materials: rig.materials,
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      indices: new Uint32Array(acc.indices),
      materialIds: new Uint8Array(acc.materialIds),
    },
  };
}
