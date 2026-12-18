import type { SourceMesh } from '@arcward/core';
import {
  addClosedLoft,
  addStrut,
  addSweptBeam,
  type MeshAcc,
  pt,
  TAU,
  type Vec3,
} from './craft-loft.ts';

const materials = ['primary', 'secondary', 'accent', 'metal', 'trim', 'glass'] as const;
const ceramic = 0,
  fabric = 1,
  safety = 2,
  alloy = 3,
  gasket = 4,
  lens = 5;

// Stations in Explorer bind pose, +Z toward the chest. Use a rounded rectangular
// section to leave flat mating surfaces on the pack and the folded wing leaves.
type Station = [y: number, x: number, z: number, halfWidth: number, halfDepth: number];
function shell(acc: MeshAcc, profile: Station[], mat: number, bands: number[] = []) {
  const rings = profile.map(([y, x, z, w, d]) =>
    Array.from({ length: 16 }, (_, i) => {
      const a = (i * TAU) / 16;
      const curve = (v: number) => Math.sign(v) * Math.abs(v) ** 0.54;
      return pt(x + w * curve(Math.cos(a)), y, z + d * curve(Math.sin(a)));
    }),
  );
  addClosedLoft(acc, rings, (i) => bands[i] ?? mat, mat, mat, 36);
}

function shoulder(acc: MeshAcc, s: number) {
  // Load-bearing loop wraps the top of each shoulder and meets the sternum buckle.
  const path: Vec3[] = [
    [s * 0.119, 1.13, -0.19],
    [s * 0.13, 1.38, -0.146],
    [s * 0.129, 1.461, -0.093],
    [s * 0.123, 1.48, 0.012],
    [s * 0.113, 1.447, 0.104],
    [s * 0.098, 1.357, 0.158],
    [s * 0.087, 1.23, 0.15],
    [s * 0.13, 1.105, 0.085],
    [s * 0.148, 1.09, -0.018],
    [s * 0.122, 1.109, -0.17],
  ];
  addSweptBeam(
    acc,
    path.map((pos) => ({ pos, rx: 0.022, ry: 0.011 })),
    12,
    (i) => (i === 4 || i === 7 ? safety : fabric),
    gasket,
  );
  addStrut(acc, [0, 1.292, 0.162], [s * 0.105, 1.292, 0.154], 0.014, 0.013, 10, gasket);
  // Hip-mounted vectored exhaust with a recessed throat.
  const x = s * 0.132;
  const rings = [
    [1.305, 0.031],
    [1.27, 0.049],
    [1.086, 0.045],
    [1.068, 0.038],
    [1.027, 0.051],
    [1.019, 0.05],
    [1.019, 0.041],
    [1.059, 0.027],
  ].map(([y = 0, r = 0]) =>
    Array.from({ length: 20 }, (_, j) =>
      pt(x + r * Math.cos((j * TAU) / 20), y, -0.25 + r * Math.sin((j * TAU) / 20)),
    ),
  );
  const band = [alloy, ceramic, safety, gasket, alloy, alloy, gasket];
  addClosedLoft(acc, rings, (i) => band[i] ?? gasket, alloy, safety);
}

function foldedWing(acc: MeshAcc, s: number) {
  // Two nested blades fan out from each transverse hinge. Stowed only.
  for (const outer of [false, true]) {
    const z = outer ? -0.241 : -0.291;
    const x = outer ? 0.29 : 0.218;
    shell(
      acc,
      [
        [1.174, s * 0.12, z, 0.035, 0.015],
        [1.264, s * 0.151, z, 0.058, 0.028],
        [1.427, s * (x - 0.056), z, 0.055, 0.024],
        [1.536, s * (x - 0.015), z, 0.031, 0.016],
        [1.56, s * x, z, 0.022, 0.012],
        [1.574, s * (x + 0.009), z, 0.011, 0.008],
      ],
      ceramic,
      [gasket, outer ? ceramic : fabric, outer ? ceramic : fabric, safety, alloy],
    );
    addStrut(
      acc,
      [s * 0.121, 1.235, z - 0.022],
      [s * (x - 0.021), 1.53, z - 0.014],
      0.012,
      0.006,
      10,
      alloy,
    );
  }
  const pivot = (z: number) => pt(s * 0.139, 1.254, z);
  addStrut(acc, pivot(-0.19), pivot(-0.328), 0.051, 0.047, 16, gasket);
  addStrut(acc, pivot(-0.326), pivot(-0.335), 0.036, 0.034, 16, safety);
  addStrut(acc, pivot(-0.334), pivot(-0.342), 0.019, 0.016, 12, alloy);
}

export function buildFlightRigModel(): { mesh: SourceMesh; materials: readonly string[] } {
  const acc: MeshAcc = { positions: [], normals: [], uvs: [], materialIds: [], indices: [] };
  shell(
    acc,
    [
      [1.066, 0, -0.194, 0.088, 0.061],
      [1.119, 0, -0.196, 0.135, 0.085],
      [1.401, 0, -0.187, 0.141, 0.101],
      [1.459, 0, -0.189, 0.098, 0.071],
    ],
    fabric,
    [gasket, fabric, alloy],
  );
  shell(
    acc,
    [
      [1.087, 0, -0.276, 0.046, 0.018],
      [1.143, 0, -0.279, 0.076, 0.047],
      [1.356, 0, -0.284, 0.083, 0.055],
      [1.379, 0, -0.282, 0.084, 0.053],
      [1.431, 0, -0.266, 0.065, 0.032],
    ],
    ceramic,
    [alloy, ceramic, safety, ceramic],
  );
  for (const s of [-1, 1]) {
    shoulder(acc, s);
    foldedWing(acc, s);
  }
  shell(
    acc,
    [
      [1.269, 0, 0.165, 0.026, 0.012],
      [1.277, 0, 0.165, 0.034, 0.018],
      [1.308, 0, 0.165, 0.034, 0.018],
      [1.315, 0, 0.165, 0.026, 0.012],
    ],
    alloy,
    [alloy, safety, alloy],
  );
  for (let i = 0; i < 5; i++) {
    const y = 1.17 + i * 0.027;
    const z = -0.327 - i * 0.0016;
    addStrut(acc, [-0.049, y, z], [0.049, y, z], 0.009, 0.009, 8, gasket);
  }
  addStrut(acc, [0, 1.326, -0.332], [0, 1.326, -0.349], 0.028, 0.022, 16, lens);
  return {
    mesh: {
      positions: new Float32Array(acc.positions),
      normals: new Float32Array(acc.normals),
      uvs: new Float32Array(acc.uvs),
      indices: new Uint32Array(acc.indices),
      materialIds: new Uint8Array(acc.materialIds),
    },
    materials,
  };
}
