// Meshes built in code for the tests: a cube with hard edges and a smooth UV sphere.
import type { SourceMesh } from './contract-mirror.ts';

/** An axis-aligned cube of edge `size` sitting on y = 0, 24 vertices (one set per face). */
export function makeCube(size = 2, materialPerFace = true): SourceMesh {
  const h = size / 2;
  // Each face: normal, then the two axes spanning it (u, v) with u × v = normal.
  const faces: [number[], number[], number[]][] = [
    [
      [1, 0, 0],
      [0, 0, -1],
      [0, 1, 0],
    ],
    [
      [-1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ],
    [
      [0, 1, 0],
      [1, 0, 0],
      [0, 0, -1],
    ],
    [
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, 1],
    ],
    [
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, -1],
      [-1, 0, 0],
      [0, 1, 0],
    ],
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const materialIds: number[] = [];
  const indices: number[] = [];
  faces.forEach(([n, u, v], f) => {
    const base = positions.length / 3;
    for (const [su, sv] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      for (let k = 0; k < 3; k++) {
        const c = (n[k] ?? 0) * h + (u[k] ?? 0) * su * h + (v[k] ?? 0) * sv * h;
        positions.push(k === 1 ? c + h : c);
      }
      normals.push(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0);
      uvs.push((su + 1) / 2, (sv + 1) / 2);
      materialIds.push(materialPerFace ? f % 8 : 0);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    materialIds: new Uint8Array(materialIds),
    indices: new Uint32Array(indices),
  };
}

/** A UV sphere of `radius` resting on y = 0, with shared seam vertices duplicated for uvs. */
export function makeSphere(radius = 1, rings = 16, segments = 32): SourceMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const materialIds: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const theta = (r / rings) * Math.PI;
    for (let s = 0; s <= segments; s++) {
      const phi = (s / segments) * Math.PI * 2;
      const nx = Math.sin(theta) * Math.cos(phi);
      const ny = Math.cos(theta);
      const nz = -Math.sin(theta) * Math.sin(phi);
      positions.push(nx * radius, ny * radius + radius, nz * radius);
      normals.push(nx, ny, nz);
      uvs.push(s / segments, r / rings);
      materialIds.push(r < rings / 2 ? 0 : 1);
    }
  }
  const row = segments + 1;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = r * row + s;
      const b = a + row;
      if (r !== 0) indices.push(a, b, a + 1);
      if (r !== rings - 1) indices.push(a + 1, b, b + 1);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    materialIds: new Uint8Array(materialIds),
    indices: new Uint32Array(indices),
  };
}
