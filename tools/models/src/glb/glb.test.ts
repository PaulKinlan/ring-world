import { MODEL_MASK, MODEL_MASK_BYTES, MODEL_VERTEX_LAYOUT, type SourceMesh } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { decodeModelGlb, encodeModelGlb, GlbFormatError } from './glb.ts';
import { bakeMasks } from './masks.ts';
import { octDecode, octEncode } from './octahedral.ts';
import { makeCube, makeSphere } from './test-meshes.ts';

const OCT_TOLERANCE = 1e-3; // radians-ish: snorm16 octahedral error is ~5e-5
const UV_TOLERANCE = 0.5 / 65535 + 1e-9;

function readJson(bytes: Uint8Array): Record<string, unknown> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
}

function windingIsOutward(mesh: SourceMesh, centre: [number, number, number]): boolean {
  const p = mesh.positions;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [mesh.indices[t] ?? 0, mesh.indices[t + 1] ?? 0, mesh.indices[t + 2] ?? 0];
    const e1 = [0, 1, 2].map((k) => (p[b * 3 + k] ?? 0) - (p[a * 3 + k] ?? 0));
    const e2 = [0, 1, 2].map((k) => (p[c * 3 + k] ?? 0) - (p[a * 3 + k] ?? 0));
    const n = [
      (e1[1] ?? 0) * (e2[2] ?? 0) - (e1[2] ?? 0) * (e2[1] ?? 0),
      (e1[2] ?? 0) * (e2[0] ?? 0) - (e1[0] ?? 0) * (e2[2] ?? 0),
      (e1[0] ?? 0) * (e2[1] ?? 0) - (e1[1] ?? 0) * (e2[0] ?? 0),
    ];
    const out = [0, 1, 2].map((k) => (p[a * 3 + k] ?? 0) - (centre[k] ?? 0));
    if (
      (n[0] ?? 0) * (out[0] ?? 0) + (n[1] ?? 0) * (out[1] ?? 0) + (n[2] ?? 0) * (out[2] ?? 0) <=
      0
    )
      return false;
  }
  return true;
}

describe('test meshes', () => {
  it('have counter-clockwise, outward front faces', () => {
    expect(windingIsOutward(makeCube(), [0, 1, 0])).toBe(true);
    expect(windingIsOutward(makeSphere(), [0, 1, 0])).toBe(true);
  });
});

describe('octahedral normals', () => {
  it('round-trip unit vectors within quantisation error', () => {
    const out = new Float32Array(3);
    const enc = new Int16Array(2);
    for (let i = 0; i < 2000; i++) {
      // Fibonacci sphere, covering both hemispheres and the poles.
      const y = 1 - (2 * (i + 0.5)) / 2000;
      const r = Math.sqrt(1 - y * y);
      const phi = i * 2.399963229728653;
      const v = [r * Math.cos(phi), y, r * Math.sin(phi)] as const;
      octEncode(v[0], v[1], v[2], enc, 0);
      octDecode(enc[0] ?? 0, enc[1] ?? 0, out, 0);
      const dot = v[0] * (out[0] ?? 0) + v[1] * (out[1] ?? 0) + v[2] * (out[2] ?? 0);
      expect(Math.acos(Math.min(1, dot))).toBeLessThan(OCT_TOLERANCE);
    }
  });

  it('handles the axes exactly', () => {
    const enc = new Int16Array(2);
    const out = new Float32Array(3);
    for (const v of [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ] as const) {
      octEncode(v[0], v[1], v[2], enc, 0);
      octDecode(enc[0] ?? 0, enc[1] ?? 0, out, 0);
      expect(Array.from(out).map((x) => Math.round(x * 1e4) / 1e4 + 0)).toEqual([...v]);
    }
  });
});

describe('encodeModelGlb / decodeModelGlb', () => {
  for (const [name, mesh] of [
    ['cube', makeCube()],
    ['sphere', makeSphere()],
  ] as const) {
    it(`round-trips a ${name} within quantisation error`, () => {
      const masks = bakeMasks(mesh);
      const bytes = encodeModelGlb(mesh, masks);
      const model = decodeModelGlb(bytes);
      const n = mesh.positions.length / 3;

      expect(model.positions).toEqual(mesh.positions);
      expect(Array.from(model.indices)).toEqual(Array.from(mesh.indices));
      expect(model.masks).toEqual(masks);
      expect(model.lods).toEqual([{ firstIndex: 0, indexCount: mesh.indices.length }]);

      const out = new Float32Array(3);
      for (let i = 0; i < n; i++) {
        octDecode(model.normalsOct[i * 2] ?? 0, model.normalsOct[i * 2 + 1] ?? 0, out, 0);
        const dot =
          (out[0] ?? 0) * (mesh.normals[i * 3] ?? 0) +
          (out[1] ?? 0) * (mesh.normals[i * 3 + 1] ?? 0) +
          (out[2] ?? 0) * (mesh.normals[i * 3 + 2] ?? 0);
        expect(Math.acos(Math.min(1, dot))).toBeLessThan(OCT_TOLERANCE);
        for (let k = 0; k < 2; k++) {
          const uv = (model.uvs[i * 2 + k] ?? 0) / 65535;
          expect(Math.abs(uv - (mesh.uvs[i * 2 + k] ?? 0))).toBeLessThanOrEqual(UV_TOLERANCE);
        }
      }
    });

    it(`writes a ${name} byte-identically on a second run`, () => {
      const a = encodeModelGlb(mesh, bakeMasks(mesh));
      const b = encodeModelGlb(mesh, bakeMasks(mesh));
      expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    });
  }

  it('writes the bounds, a 4-byte-aligned file and the layout exactly', () => {
    const mesh = makeCube(2);
    const bytes = encodeModelGlb(mesh, bakeMasks(mesh));
    expect(bytes.byteLength % 4).toBe(0);
    const model = decodeModelGlb(bytes);
    expect(model.boundsM.min).toEqual([-1, 0, -1]);
    expect(model.boundsM.max).toEqual([1, 2, 1]);
    expect(model.boundsM.radius).toBeCloseTo(Math.sqrt(1 + 4 + 1), 5);

    const json = readJson(bytes) as {
      bufferViews: { byteStride?: number }[];
      accessors: { byteOffset?: number }[];
      meshes: { primitives: { attributes: Record<string, number>; material?: number }[] }[];
      materials?: unknown;
      textures?: unknown;
      images?: unknown;
    };
    expect(json.bufferViews[0]?.byteStride).toBe(MODEL_VERTEX_LAYOUT.strideBytes);
    const attributes = json.meshes[0]?.primitives[0]?.attributes ?? {};
    expect(Object.keys(attributes).sort()).toEqual(
      ['POSITION', 'TEXCOORD_0', '_MASKS', '_NORMAL_OCT'].sort(),
    );
    const offsets = MODEL_VERTEX_LAYOUT.attributes.map((a) => a.offset);
    expect(
      ['POSITION', '_NORMAL_OCT', 'TEXCOORD_0', '_MASKS'].map(
        (k) => json.accessors[attributes[k] ?? -1]?.byteOffset ?? 0,
      ),
    ).toEqual(offsets);
    expect(json.materials).toBeUndefined();
    expect(json.textures).toBeUndefined();
    expect(json.images).toBeUndefined();
    expect(json.meshes[0]?.primitives[0]?.material).toBeUndefined();
  });

  it('uses 16-bit indices when they fit and 32-bit when not', () => {
    const small = makeCube();
    expect(decodeModelGlb(encodeModelGlb(small, bakeMasks(small))).indices).toBeInstanceOf(
      Uint16Array,
    );
    const big = makeSphere(1, 256, 300); // 257 * 301 = 77,357 vertices
    expect(decodeModelGlb(encodeModelGlb(big, bakeMasks(big))).indices).toBeInstanceOf(Uint32Array);
  });

  it('keeps several levels of detail as ranges of one index buffer', () => {
    const mesh = makeSphere();
    const total = mesh.indices.length;
    const lods = [
      { firstIndex: 0, indexCount: total - 300 },
      { firstIndex: total - 300, indexCount: 240 },
      { firstIndex: total - 60, indexCount: 60 },
    ];
    const model = decodeModelGlb(encodeModelGlb(mesh, bakeMasks(mesh), { lods }));
    expect(model.lods).toEqual(lods);
    expect(model.indices.length).toBe(total);
  });

  it('refuses bad input to the writer', () => {
    const mesh = makeCube();
    const masks = bakeMasks(mesh);
    expect(() => encodeModelGlb(mesh, masks.subarray(4))).toThrow(/masks/);
    const badSlot = masks.slice();
    badSlot[4 * 5 + MODEL_MASK.materialId] = 8;
    expect(() => encodeModelGlb(mesh, badSlot)).toThrow(/material id 8 at vertex 5/);
    expect(() => encodeModelGlb({ ...mesh, indices: new Uint32Array([0, 1, 99]) }, masks)).toThrow(
      /index 99/,
    );
    expect(() => encodeModelGlb({ ...mesh, indices: new Uint32Array([0, 1]) }, masks)).toThrow(
      /multiple of 3/,
    );
    const nan = new Float32Array(mesh.positions);
    nan[5] = Number.NaN;
    expect(() => encodeModelGlb({ ...mesh, positions: nan }, masks)).toThrow(/finite/);
    expect(() =>
      encodeModelGlb(mesh, masks, { lods: [{ firstIndex: 3, indexCount: 999 }] }),
    ).toThrow(/lod/i);
  });
});

describe('decodeModelGlb rejects anything outside the subset', () => {
  const mesh = makeCube();
  const good = encodeModelGlb(mesh, bakeMasks(mesh));

  // biome-ignore lint/suspicious/noExplicitAny: tests poke arbitrary glTF JSON to break it.
  type Loose = Record<string, any>;
  function withJson(edit: (json: Loose) => void): Uint8Array {
    const view = new DataView(good.buffer, good.byteOffset, good.byteLength);
    const jsonLength = view.getUint32(12, true);
    const json = readJson(good) as Loose;
    edit(json);
    let text = JSON.stringify(json);
    while (text.length % 4 !== 0) text += ' ';
    const jsonBytes = new TextEncoder().encode(text);
    const bin = good.subarray(20 + jsonLength);
    const out = new Uint8Array(20 + jsonBytes.length + bin.length);
    const ov = new DataView(out.buffer);
    out.set(good.subarray(0, 12));
    ov.setUint32(8, out.length, true);
    ov.setUint32(12, jsonBytes.length, true);
    ov.setUint32(16, 0x4e4f534a, true);
    out.set(jsonBytes, 20);
    out.set(bin, 20 + jsonBytes.length);
    return out;
  }

  const cases: [string, () => Uint8Array, RegExp][] = [
    ['empty input', () => new Uint8Array(0), /too short/],
    [
      'wrong magic',
      () => {
        const b = good.slice();
        b[0] = 0;
        return b;
      },
      /magic/,
    ],
    [
      'wrong version',
      () => {
        const b = good.slice();
        new DataView(b.buffer).setUint32(4, 1, true);
        return b;
      },
      /version/,
    ],
    ['truncated', () => good.subarray(0, good.length - 8), /length/],
    ['a texture', () => withJson((j) => (j.textures = [{ source: 0 }])), /textures/],
    ['a material', () => withJson((j) => (j.materials = [{}])), /materials/],
    [
      'a colour attribute',
      () => withJson((j) => (j.meshes[0].primitives[0].attributes.COLOR_0 = 0)),
      /COLOR_0/,
    ],
    [
      'a missing attribute',
      () => withJson((j) => delete j.meshes[0].primitives[0].attributes._MASKS),
      /_MASKS/,
    ],
    [
      'lines instead of triangles',
      () => withJson((j) => (j.meshes[0].primitives[0].mode = 1)),
      /mode/,
    ],
    ['two meshes', () => withJson((j) => j.meshes.push(j.meshes[0])), /one mesh/],
    ['a different stride', () => withJson((j) => (j.bufferViews[0].byteStride = 28)), /stride/],
    [
      'a different attribute format',
      () =>
        withJson(
          (j) =>
            (j.accessors[j.meshes[0].primitives[0].attributes.TEXCOORD_0].componentType = 5126),
        ),
      /TEXCOORD_0/,
    ],
    ['an external buffer', () => withJson((j) => (j.buffers[0].uri = 'x.bin')), /external/],
    [
      'a required extension',
      () => withJson((j) => (j.extensionsRequired = ['KHR_x'])),
      /extension/,
    ],
  ];
  for (const [name, make, message] of cases) {
    it(`rejects ${name}`, () => {
      expect(() => decodeModelGlb(make())).toThrow(GlbFormatError);
      expect(() => decodeModelGlb(make())).toThrow(message);
    });
  }
});

describe('bakeMasks', () => {
  it('writes the material id, and is deterministic', () => {
    const mesh = makeCube();
    const masks = bakeMasks(mesh);
    expect(masks.length).toBe((mesh.positions.length / 3) * MODEL_MASK_BYTES);
    for (let i = 0; i < mesh.materialIds.length; i++) {
      expect(masks[i * MODEL_MASK_BYTES + MODEL_MASK.materialId]).toBe(mesh.materialIds[i]);
      expect(masks[i * MODEL_MASK_BYTES + MODEL_MASK.spare]).toBe(0);
    }
    expect(bakeMasks(mesh)).toEqual(masks);
  });

  it('wears the cube on its sharp edges and leaves the smooth sphere almost unworn', () => {
    const cube = bakeMasks(makeCube());
    for (let i = 0; i < 24; i++) {
      // Every cube vertex sits on three 90° convex edges.
      expect(cube[i * 4 + MODEL_MASK.edgeWear]).toBeGreaterThan(200);
      expect(cube[i * 4 + MODEL_MASK.ambientOcclusion]).toBe(255);
    }
    const sphere = bakeMasks(makeSphere(1, 32, 64));
    let maxWear = 0;
    for (let i = 0; i < sphere.length; i += 4) maxWear = Math.max(maxWear, sphere[i + 2] ?? 0);
    expect(maxWear).toBeLessThan(40);
  });

  it('darkens the inside corner of an L and not the outside', () => {
    // An L-shaped step: a floor at y = 0 meeting a wall at x = 0, both facing the inside corner.
    const mesh: SourceMesh = {
      positions: new Float32Array([
        // floor (normal +y), x from 0 to 2
        0, 0, 0, 2, 0, 0, 2, 0, -2, 0, 0, -2,
        // wall (normal +x), y from 0 to 2
        0, 0, 0, 0, 0, -2, 0, 2, -2, 0, 2, 0,
      ]),
      normals: new Float32Array([
        0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
      ]),
      uvs: new Float32Array(16),
      materialIds: new Uint8Array(8),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
    };
    const masks = bakeMasks(mesh);
    const ao = (v: number) => masks[v * 4 + MODEL_MASK.ambientOcclusion] ?? 0;
    const wear = (v: number) => masks[v * 4 + MODEL_MASK.edgeWear] ?? 0;
    // The corner vertices (0, 3, 4, 5) are occluded; the far ones (1, 2, 6, 7) are open.
    for (const v of [0, 3, 4, 5]) expect(ao(v)).toBeLessThan(200);
    for (const v of [1, 2, 6, 7]) expect(ao(v)).toBeGreaterThan(ao(0));
    // A concave crease is not worn, and neither are open edges.
    for (let v = 0; v < 8; v++) expect(wear(v)).toBe(0);
  });

  it('guards non-finite normals, out-of-range indices, octahedral bounds, and malformed GLB bufferView offsets/lengths', () => {
    // Octahedral encode/decode non-finite & out-of-range guards.
    const enc = new Int16Array(2);
    octEncode(Number.POSITIVE_INFINITY, 0, 0, enc, 0);
    expect([enc[0], enc[1]]).toEqual([0, 0]);

    const dec = new Float32Array(3);
    octDecode(100_000, Number.NaN, dec, 0);
    expect(Number.isFinite(dec[0]) && Number.isFinite(dec[1]) && Number.isFinite(dec[2])).toBe(
      true,
    );
    expect(Math.hypot(dec[0] ?? 0, dec[1] ?? 0, dec[2] ?? 0)).toBeCloseTo(1, 5);

    // bakeMasks survives NaN normal and out-of-range triangle index without poisoning AO to 0.
    const badMesh: SourceMesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
      normals: new Float32Array([Number.NaN, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array(6),
      materialIds: new Uint8Array([0, 0, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 1, 999]),
    };
    const badMasks = bakeMasks(badMesh);
    expect(badMasks[MODEL_MASK.ambientOcclusion]).toBe(255);

    // decodeModelGlb rejects non-buffer input as GlbFormatError.
    expect(() => decodeModelGlb(null as unknown as Uint8Array)).toThrow(GlbFormatError);
    expect(() => encodeModelGlb(null as unknown as SourceMesh, new Uint8Array(0))).toThrow(
      RangeError,
    );

    // Helper to repack a valid GLB with a mutated JSON chunk.
    const cube = makeCube();
    const valid = encodeModelGlb(cube, bakeMasks(cube));
    const repackWithMutatedJson = (mutate: (gltf: Record<string, unknown>) => void): Uint8Array => {
      const gltf = readJson(valid);
      mutate(gltf);
      const dv = new DataView(valid.buffer, valid.byteOffset, valid.byteLength);
      const origJsonLen = dv.getUint32(12, true);
      const binChunk = valid.subarray(20 + origJsonLen);
      let text = JSON.stringify(gltf);
      while (text.length % 4 !== 0) text += ' ';
      const jsonBytes = new TextEncoder().encode(text);
      const out = new Uint8Array(20 + jsonBytes.length + binChunk.byteLength);
      const ov = new DataView(out.buffer);
      ov.setUint32(0, 0x46546c67, true);
      ov.setUint32(4, 2, true);
      ov.setUint32(8, out.byteLength, true);
      ov.setUint32(12, jsonBytes.length, true);
      ov.setUint32(16, 0x4e4f534a, true);
      out.set(jsonBytes, 20);
      out.set(binChunk, 20 + jsonBytes.length);
      return out;
    };

    // Negative bufferView.byteOffset previously bypassed `off + len > binLength` and threw RangeError.
    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const bvs = gltf.bufferViews as Array<Record<string, unknown>>;
          if (bvs[0]) bvs[0].byteOffset = -4;
        }),
      ),
    ).toThrow(GlbFormatError);

    // Missing/negative bufferView.byteLength or missing buffer[0].byteLength rejected as GlbFormatError.
    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const bvs = gltf.bufferViews as Array<Record<string, unknown>>;
          if (bvs[0]) delete bvs[0].byteLength;
        }),
      ),
    ).toThrow(GlbFormatError);

    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const bufs = gltf.buffers as Array<Record<string, unknown>>;
          if (bufs[0]) delete bufs[0].byteLength;
        }),
      ),
    ).toThrow(GlbFormatError);

    // Negative / unaligned index accessor byteOffset rejected cleanly as GlbFormatError.
    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const accs = gltf.accessors as Array<Record<string, unknown>>;
          if (accs[4]) accs[4].byteOffset = -2;
        }),
      ),
    ).toThrow(GlbFormatError);

    // Octahedral L1 overflow/underflow & buffer bounds guards.
    const bigEnc = new Int16Array(2);
    const bigDec = new Float32Array(3);
    octEncode(1e308, 1e308, 1e308, bigEnc, 0);
    octDecode(bigEnc[0] ?? 0, bigEnc[1] ?? 0, bigDec, 0);
    const expectedAxis = 1 / Math.sqrt(3);
    expect(bigDec[0]).toBeCloseTo(expectedAxis, 3);
    expect(bigDec[1]).toBeCloseTo(expectedAxis, 3);
    expect(bigDec[2]).toBeCloseTo(expectedAxis, 3);
    expect(() => octEncode(0, 1, 0, bigEnc, 1)).toThrow(RangeError);
    expect(() => octDecode(0, 0, bigDec, 1)).toThrow(RangeError);

    // bakeMasks rejects non-object/array mesh and survives NaN positions without bogus edge wear.
    expect(() => bakeMasks([] as unknown as SourceMesh)).toThrow(RangeError);
    const nanPosMesh: SourceMesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, Number.NaN, 1, 0]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      uvs: new Float32Array(8),
      materialIds: new Uint8Array([0, 0, 0, 0]),
      indices: new Uint32Array([0, 1, 2, 1, 0, 3]),
    };
    const nanPosMasks = bakeMasks(nanPosMesh);
    for (let v = 0; v < 4; v++) {
      expect(nanPosMasks[v * MODEL_MASK_BYTES + MODEL_MASK.edgeWear]).toBe(0);
    }

    // encodeModelGlb rejects array mesh, null/array options, null LOD entries, and float32 radius overflow.
    expect(() => encodeModelGlb([] as unknown as SourceMesh, bakeMasks(cube))).toThrow(RangeError);
    expect(() => encodeModelGlb(cube, bakeMasks(cube), null as unknown as { lods?: [] })).toThrow(
      RangeError,
    );
    expect(() =>
      encodeModelGlb(cube, bakeMasks(cube), {
        lods: [null as unknown as { firstIndex: number; indexCount: number }],
      }),
    ).toThrow(RangeError);
    const hugePos = new Float32Array(cube.positions);
    hugePos[0] = 3e38;
    hugePos[1] = 3e38;
    hugePos[2] = 3e38;
    expect(() => encodeModelGlb({ ...cube, positions: hugePos }, bakeMasks(cube))).toThrow(
      /overflows float32/,
    );

    // decodeModelGlb rejects null mesh/primitive, sparse/normalized index accessor, buffer0 overflow, and non-numeric extras.lods.
    expect(() => decodeModelGlb(repackWithMutatedJson((gltf) => (gltf.meshes = [null])))).toThrow(
      GlbFormatError,
    );
    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const meshes = gltf.meshes as Array<Record<string, unknown>>;
          if (meshes[0]) meshes[0].primitives = [null];
        }),
      ),
    ).toThrow(GlbFormatError);
    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const accs = gltf.accessors as Array<Record<string, unknown>>;
          if (accs[4]) accs[4].sparse = { count: 1 };
        }),
      ),
    ).toThrow(GlbFormatError);
    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const accs = gltf.accessors as Array<Record<string, unknown>>;
          if (accs[4]) accs[4].normalized = true;
        }),
      ),
    ).toThrow(GlbFormatError);
    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const bufs = gltf.buffers as Array<Record<string, unknown>>;
          if (bufs[0]) bufs[0].byteLength = 4;
        }),
      ),
    ).toThrow(GlbFormatError);
    expect(() =>
      decodeModelGlb(
        repackWithMutatedJson((gltf) => {
          const meshes = gltf.meshes as Array<{ extras: { arcward: { lods: unknown[] } } }>;
          if (meshes[0]) meshes[0].extras.arcward.lods = [{ firstIndex: '0', indexCount: 36 }];
        }),
      ),
    ).toThrow(GlbFormatError);
  });
});
