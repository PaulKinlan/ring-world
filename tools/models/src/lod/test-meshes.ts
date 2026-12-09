// Meshes built in code for the level-of-detail tests. Counter-clockwise front faces, +y up.
import type { SourceMesh } from '@arcward/core';

class MeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  materialIds: number[] = [];
  indices: number[] = [];

  vertex(
    p: readonly number[],
    n: readonly number[],
    uv: readonly number[],
    material: number,
  ): number {
    this.positions.push(p[0] as number, p[1] as number, p[2] as number);
    const l = Math.hypot(n[0] as number, n[1] as number, n[2] as number) || 1;
    this.normals.push((n[0] as number) / l, (n[1] as number) / l, (n[2] as number) / l);
    this.uvs.push(uv[0] as number, uv[1] as number);
    this.materialIds.push(material);
    return this.positions.length / 3 - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.indices.push(a, b, c);
  }

  build(): SourceMesh {
    return {
      positions: Float32Array.from(this.positions),
      normals: Float32Array.from(this.normals),
      uvs: Float32Array.from(this.uvs),
      materialIds: Uint8Array.from(this.materialIds),
      indices: Uint32Array.from(this.indices),
    };
  }
}

/**
 * A closed uv sphere with a uv seam, split poles, and two materials (northern half 0, southern
 * half 1) whose border at the equator is a vertex split. 2 * segments * (rings - 1) triangles.
 */
export function uvSphere(
  rings: number,
  segments: number,
  radius = 1,
  centreY = radius,
): SourceMesh {
  const m = new MeshBuilder();
  const half = Math.floor(rings / 2);
  // rowVerts[r][material side] -> first vertex index of that row copy.
  const rows: number[][] = [];
  for (let r = 0; r <= rings; r++) {
    const theta = (Math.PI * r) / rings;
    const y = Math.cos(theta);
    const s = Math.sin(theta);
    const materials = r === half ? [0, 1] : [r < half ? 0 : 1];
    const copies: number[] = [];
    for (const mat of materials) {
      const first = m.positions.length / 3;
      for (let c = 0; c <= segments; c++) {
        const phi = (2 * Math.PI * (c % segments)) / segments; // c = segments closes the seam exactly
        const x = r === 0 || r === rings ? 0 : s * Math.cos(phi);
        const z = r === 0 || r === rings ? 0 : -s * Math.sin(phi);
        m.vertex(
          [x * radius, y * radius + centreY, z * radius],
          [x, y, z],
          [c / segments, r / rings],
          mat,
        );
      }
      copies[mat] = first;
    }
    rows.push(copies);
  }
  const at = (r: number, c: number, mat: number) => {
    const row = rows[r] as number[];
    return ((row[mat] ?? row[r < half ? 0 : 1]) as number) + c;
  };
  for (let r = 0; r < rings; r++) {
    const mat = r < half ? 0 : 1;
    for (let c = 0; c < segments; c++) {
      const a = at(r, c, mat);
      const b = at(r + 1, c, mat);
      const cc = at(r + 1, c + 1, mat);
      const d = at(r, c + 1, mat);
      if (r !== 0) m.tri(a, b, d);
      if (r !== rings - 1) m.tri(d, b, cc);
    }
  }
  return m.build();
}

/**
 * A closed box, `n` by `n` quads on each face, every face its own vertices (hard edges) and
 * its own material id (0..5). 12 * n * n triangles.
 */
export function box(n: number, size: readonly [number, number, number] = [2, 1, 1]): SourceMesh {
  const m = new MeshBuilder();
  const faces: [number[], number[], number[]][] = [
    // normal, u axis, v axis (u x v = normal)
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
  faces.forEach(([nrm, u, v], f) => {
    const first = m.positions.length / 3;
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const s = (2 * i) / n - 1;
        const t = (2 * j) / n - 1;
        const p = [0, 1, 2].map(
          (k) =>
            (((nrm[k] as number) + s * (u[k] as number) + t * (v[k] as number)) *
              (size[k] as number)) /
            2,
        );
        p[1] = (p[1] as number) + (size[1] as number) / 2; // base at y = 0
        m.vertex(p, nrm, [i / n, j / n], f);
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = first + j * (n + 1) + i;
        m.tri(a, a + 1, a + n + 2);
        m.tri(a, a + n + 2, a + n + 1);
      }
    }
  });
  return m.build();
}

/**
 * An open, wavy ground sheet, `n` by `n` quads, `size` metres across; west half material 2,
 * east half material 3, split by a vertex seam down the middle. 2 * n * n triangles.
 */
export function sheet(n: number, size = 10): SourceMesh {
  const m = new MeshBuilder();
  const h = (x: number, z: number) => 0.4 * Math.sin(x * 0.9) * Math.cos(z * 0.7);
  const mid = Math.floor(n / 2);
  const grid: number[][] = []; // grid[j][i] for the west copy; east copy in eastGrid
  const eastMid: number[] = [];
  for (let j = 0; j <= n; j++) {
    const row: number[] = [];
    for (let i = 0; i <= n; i++) {
      const x = (i / n - 0.5) * size;
      const z = (j / n - 0.5) * size;
      const y = h(x, z);
      const e = 1e-3;
      const nx = -(h(x + e, z) - h(x - e, z)) / (2 * e);
      const nz = -(h(x, z + e) - h(x, z - e)) / (2 * e);
      row.push(m.vertex([x, y, z], [nx, 1, nz], [i / n, j / n], i <= mid ? 2 : 3));
      if (i === mid) eastMid[j] = m.vertex([x, y, z], [nx, 1, nz], [i / n, j / n], 3);
    }
    grid.push(row);
  }
  const at = (j: number, i: number, east: boolean) =>
    east && i === mid ? (eastMid[j] as number) : ((grid[j] as number[])[i] as number);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const east = i >= mid;
      const a = at(j, i, east);
      const b = at(j, i + 1, east);
      const c = at(j + 1, i + 1, east);
      const d = at(j + 1, i, east);
      // +y faces: counter-clockwise seen from above.
      m.tri(a, d, c);
      m.tri(a, c, b);
    }
  }
  return m.build();
}
