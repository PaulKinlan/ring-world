import type { SourceMesh } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  applyTurnaroundPreset,
  buildViewProjMatrix,
  frameCameraForBounds,
  projectWorldPointToScreen,
  screenPointToWorldRay,
} from './camera.ts';
import {
  createFeedbackPin,
  exportAnnotationsJson,
  parseAnnotationsJson,
  pickMeshSurface,
} from './feedback-pins.ts';
import {
  computeMeshBounds,
  decodedModelToSourceMesh,
  decodeSculptGlb,
  octDecodeSnorm16,
  octEncodeSnorm16,
} from './glb-codec.ts';
import { computeModelBudgetStats, encodeSculptGlb } from './glb-encode.ts';
import {
  buildWireframeEdgeIndices,
  DEFAULT_SCULPT_PARAMS,
  processSculptMesh,
  recomputeNormalsCrease,
  registerExternalMeshOps,
  subdivideMidpoint,
  taubinSmooth,
} from './mesh-ops-adapter.ts';
import {
  buildReliefNormalRgbaFromHeights,
  fetchNanoBananaStatus,
  requestNanoBananaImage,
} from './nano-banana-client.ts';
import {
  buildSculptProvincePalette,
  computeSunLightUniforms,
  listSculptProvinces,
} from './palette-bridge.ts';
import {
  generateProceduralRecipe,
  PROCEDURAL_RECIPES,
  parseSculptRecipe,
  serializeSculptRecipe,
} from './procedural-recipes.ts';
import { buildWave44PresetModel, fetchWave44Presets } from './wave44-models-client.ts';

describe('/wb/sculpt/ core modules (off-GPU)', () => {
  it('round-trips octahedral snorm16 unit normals cleanly', () => {
    const dirs: readonly [number, number, number][] = [
      [0, 1, 0],
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, -1],
      [0.57735, 0.57735, 0.57735],
      [-0.4, -0.7, -0.5916],
    ];
    for (const [x, y, z] of dirs) {
      const len = Math.hypot(x, y, z);
      const nx = x / len;
      const ny = y / len;
      const nz = z / len;
      const [ox, oy] = octEncodeSnorm16(nx, ny, nz);
      const [dx, dy, dz] = octDecodeSnorm16(ox, oy);
      expect(dx * nx + dy * ny + dz * nz).toBeGreaterThan(0.9999);
    }
  });

  it('encodes and decodes MODEL_VERTEX_LAYOUT runtime .glb cleanly', () => {
    const { mesh, masks } = generateProceduralRecipe('explorer-suit', 0.4);
    const glb = encodeSculptGlb(mesh, masks, [{ firstIndex: 0, indexCount: mesh.indices.length }]);
    const decoded = decodeSculptGlb(glb);
    expect(decoded.positions.length).toBe(mesh.positions.length);
    expect(decoded.lods[0]?.indexCount).toBe(mesh.indices.length);

    const unpacked = decodedModelToSourceMesh(decoded, 0);
    expect(unpacked.mesh.indices.length).toBe(mesh.indices.length);
    const stats = computeModelBudgetStats(decoded, glb.byteLength, 0);
    expect(stats.vertexCount).toBe(mesh.positions.length / 3);
    expect(stats.triangleCount).toBe(mesh.indices.length / 3);
    expect(stats.rawGlbBytes).toBe(glb.byteLength);
  });

  it('rejects GLB files with truncated bufferViews, out-of-span accessors, or OOB indices', () => {
    const { mesh, masks } = generateProceduralRecipe('lathe-artifact', 0.35);
    const glb = encodeSculptGlb(mesh, masks, [{ firstIndex: 0, indexCount: mesh.indices.length }]);

    const mutateJson = (mutator: (doc: Record<string, unknown>) => void): Uint8Array => {
      const src = new Uint8Array(glb);
      const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
      const jsonLen = dv.getUint32(12, true);
      const doc = JSON.parse(new TextDecoder().decode(src.subarray(20, 20 + jsonLen))) as Record<
        string,
        unknown
      >;
      mutator(doc);
      const rawJson = new TextEncoder().encode(JSON.stringify(doc));
      const padJsonLen = (rawJson.byteLength + 3) & ~3;
      const binStart = 20 + jsonLen;
      const binLen = dv.getUint32(binStart, true);
      const binChunk = src.subarray(binStart + 8, binStart + 8 + binLen);
      const out = new Uint8Array(20 + padJsonLen + 8 + binLen);
      const odv = new DataView(out.buffer);
      odv.setUint32(0, 0x46546c67, true);
      odv.setUint32(4, 2, true);
      odv.setUint32(8, out.byteLength, true);
      odv.setUint32(12, padJsonLen, true);
      odv.setUint32(16, 0x4e4f534a, true);
      out.fill(0x20, 20, 20 + padJsonLen);
      out.set(rawJson, 20);
      odv.setUint32(20 + padJsonLen, binLen, true);
      odv.setUint32(20 + padJsonLen + 4, 0x004e4942, true);
      out.set(binChunk, 20 + padJsonLen + 8);
      return out;
    };

    const badBv = mutateJson((doc) => {
      const bvs = doc.bufferViews as { byteLength: number }[];
      if (bvs[0]) bvs[0].byteLength = 4;
    });
    expect(() => decodeSculptGlb(badBv)).toThrow(/exceeds bufferView bounds/);

    const badAccOffset = mutateJson((doc) => {
      const accs = doc.accessors as { byteOffset?: number }[];
      if (accs[1]) accs[1].byteOffset = 10_000_000;
    });
    expect(() => decodeSculptGlb(badAccOffset)).toThrow(/exceeds bufferView bounds/);

    const badNormalCount = mutateJson((doc) => {
      const accs = doc.accessors as { count: number }[];
      if (accs[1]) accs[1].count = 1;
    });
    expect(() => decodeSculptGlb(badNormalCount)).toThrow(/invalid accessor/);

    const oobIndex = new Uint8Array(glb);
    const oobDv = new DataView(oobIndex.buffer, oobIndex.byteOffset, oobIndex.byteLength);
    const jsonLen = oobDv.getUint32(12, true);
    const binDoc = JSON.parse(new TextDecoder().decode(oobIndex.subarray(20, 20 + jsonLen))) as {
      accessors: { bufferView: number; byteOffset?: number; componentType: number }[];
      bufferViews: { byteOffset?: number }[];
    };
    const idxAcc = binDoc.accessors[4];
    const idxBv = idxAcc ? binDoc.bufferViews[idxAcc.bufferView] : undefined;
    if (idxAcc && idxBv) {
      const firstIdxOff = 20 + jsonLen + 8 + (idxBv.byteOffset ?? 0) + (idxAcc.byteOffset ?? 0);
      if (idxAcc.componentType === 5125) oobDv.setUint32(firstIdxOff, 999_999, true);
      else oobDv.setUint16(firstIdxOff, 65_000, true);
    }
    expect(() => decodeSculptGlb(oobIndex)).toThrow(/out of vertex bounds/);
  });

  it('splits normals at crisp crease angle 10° and blends smoothly at 95°', () => {
    const mesh: SourceMesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1]),
      normals: new Float32Array(18),
      uvs: new Float32Array(12),
      materialIds: new Uint8Array(6),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    };
    const masks = new Uint8Array(6 * 4);

    const sharp = recomputeNormalsCrease(mesh, masks, 10);
    expect(sharp.mesh.normals[2]).toBeGreaterThan(0.99);
    expect(sharp.mesh.normals[9]).toBeGreaterThan(0.99);

    const smooth = recomputeNormalsCrease(mesh, masks, 95);
    expect(smooth.mesh.normals[0]).toBeGreaterThan(0.6);
    expect(smooth.mesh.normals[2]).toBeGreaterThan(0.6);
  });

  it('performs 1-to-4 subdivision, shrink-free Taubin smoothing, and wireframe extraction', () => {
    const gen = generateProceduralRecipe('chamfer-monolith', 0.4);
    const baseTris = gen.mesh.indices.length / 3;
    const sub = subdivideMidpoint(gen.mesh, gen.masks, 1);
    expect(sub.clamped).toBe(false);
    expect(sub.mesh.indices.length / 3).toBe(baseTris * 4);

    const beforeBounds = computeMeshBounds(sub.mesh.positions);
    const smoothed = taubinSmooth(sub.mesh, 4);
    const afterBounds = computeMeshBounds(smoothed.positions);
    expect(afterBounds.radius).toBeGreaterThan(beforeBounds.radius * 0.85);

    const proc = processSculptMesh(gen.mesh, gen.masks, {
      ...DEFAULT_SCULPT_PARAMS,
      subdivideLevel: 1,
      taubinIterations: 2,
    });
    expect(proc.edgeIndices.length).toBeGreaterThan(0);
    expect(proc.edgeIndices.length % 2).toBe(0);
    expect(buildWireframeEdgeIndices(gen.mesh.indices).length).toBeGreaterThan(0);

    let customCalled = false;
    registerExternalMeshOps({
      recomputeNormalsCrease(m) {
        customCalled = true;
        return m;
      },
    });
    recomputeNormalsCrease(gen.mesh, gen.masks, 30);
    registerExternalMeshOps(null);
    expect(customCalled).toBe(true);
  });

  it('builds all 4 procedural recipes and round-trips recipe JSON cleanly', () => {
    for (const meta of PROCEDURAL_RECIPES) {
      const { mesh, masks } = generateProceduralRecipe(meta.id, 0.5);
      expect(mesh.positions.length).toBeGreaterThan(0);
      expect(mesh.indices.length % 3).toBe(0);
      expect(masks.length).toBe((mesh.positions.length / 3) * 4);
    }

    const txt = serializeSculptRecipe({
      v: 1,
      sourceId: 'recipe/explorer-suit',
      sourceKind: 'recipe',
      params: DEFAULT_SCULPT_PARAMS,
      provinceId: 'alpine-fjord',
      starClass: 'yellow',
      condition: 'pristine',
      pins: [],
    });
    const parsed = parseSculptRecipe(txt);
    expect(parsed.sourceId).toBe('recipe/explorer-suit');
    expect(parsed.params.creaseDeg).toBe(DEFAULT_SCULPT_PARAMS.creaseDeg);
  });

  it('picks mesh triangles accurately via screen ray and round-trips annotations JSON', () => {
    const { mesh } = generateProceduralRecipe('chamfer-monolith', 0.35);
    const bounds = computeMeshBounds(mesh.positions);
    const cam = applyTurnaroundPreset(bounds, 'front');
    const ray = screenPointToWorldRay(cam, 400, 300, 800, 600);
    const hit = pickMeshSurface(mesh, ray.origin, ray.dir);
    expect(hit).not.toBeNull();
    if (!hit) return;
    expect(hit.distance).toBeGreaterThan(0);

    const vp = buildViewProjMatrix(cam, 800 / 600);
    const proj = projectWorldPointToScreen(hit.point, vp, 800, 600);
    expect(proj.visible).toBe(true);
    expect(Math.abs(proj.x - 400)).toBeLessThan(1.5);
    expect(Math.abs(proj.y - 300)).toBeLessThan(1.5);

    const pin = createFeedbackPin([], hit, 'Check chest plate chamfer', 'front');
    const exported = exportAnnotationsJson(
      'recipe/chamfer-monolith',
      mesh.positions.length / 3,
      mesh.indices.length / 3,
      [pin],
    );
    const parsed = parseAnnotationsJson(exported);
    expect(parsed.pins).toHaveLength(1);
    expect(parsed.pins[0]?.note).toBe('Check chest plate chamfer');
  });

  it('handles Nano Banana 3 mocked bridge calls, offline fallback, Sobel relief normals, and Arcward palettes', async () => {
    const offlineStatus = await fetchNanoBananaStatus(async () => {
      throw new Error('offline');
    });
    expect(offlineStatus).toEqual({ available: false, configured: false, offlineFallback: true });

    const okGen = await requestNanoBananaImage(
      'ringworld visor plate',
      'pbr-relief',
      async () =>
        new Response(JSON.stringify({ imageDataUrl: 'data:image/png;base64,AAAA' }), {
          status: 200,
        }),
    );
    expect(okGen.ok).toBe(true);
    expect(okGen.imageDataUrl).toBe('data:image/png;base64,AAAA');

    const heightImg = new Uint8Array(4 * 4 * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const v = x * 60;
        const o = (y * 4 + x) * 4;
        heightImg[o] = v;
        heightImg[o + 1] = v;
        heightImg[o + 2] = v;
        heightImg[o + 3] = 255;
      }
    }
    const nrm = buildReliefNormalRgbaFromHeights(heightImg, 4, 4, 2.0);
    expect(nrm.length).toBe(4 * 4 * 4);
    expect(nrm[4] ?? 255).toBeLessThan(128);

    const provinces = listSculptProvinces();
    expect(provinces.length).toBeGreaterThan(0);
    const firstProv = provinces[0];
    if (!firstProv) return;
    const pal = buildSculptProvincePalette(firstProv.id);
    expect(pal.slots).toHaveLength(8);
    const sun = computeSunLightUniforms('yellow', 0.5, 'weathered');
    expect(Math.hypot(...sun.sunDir)).toBeCloseTo(1, 5);
    const cam = frameCameraForBounds({ min: [-1, 0, -1], max: [1, 2, 1], radius: 1.5 });
    expect(cam.distance).toBeGreaterThan(2);
  });

  it('decodes full #5859 Nano Banana payloads, Wave 44 bridge client, and outward mesh-ops recipes (#5875)', async () => {
    const bp = await requestNanoBananaImage(
      { mode: 'blueprint', prompt: 'survey helm' },
      undefined,
      async () =>
        new Response(JSON.stringify({ ok: true, rawImageBase64: 'QlA=', mimeType: 'image/png' }), {
          status: 200,
        }),
    );
    expect(bp.ok).toBe(true);
    expect(bp.imageDataUrl).toBe('data:image/png;base64,QlA=');
    expect(bp.alreadyTangentNormal).toBe(false);

    const pbr = await requestNanoBananaImage(
      { mode: 'pbr-relief', offlinePlateBase64: 'SU1H', offlinePlateMimeType: 'image/png' },
      undefined,
      async (_url, init) => {
        const sent = JSON.parse(String(init?.body ?? '{}')) as { offlinePlateBase64?: string };
        expect(sent.offlinePlateBase64).toBe('SU1H');
        return new Response(
          JSON.stringify({
            ok: true,
            pbrRelief: {
              normalPngBase64: 'TlJN',
              mrPngBase64: 'TVI=',
              seamless: { seamRatioH: 0.42, seamRatioV: 0.88 },
            },
          }),
          { status: 200 },
        );
      },
    );
    expect(pbr.ok).toBe(true);
    expect(pbr.imageDataUrl).toBe('data:image/png;base64,TlJN');
    expect(pbr.alreadyTangentNormal).toBe(true);
    expect(pbr.seamlessSummary).toBe('seam 0.42/0.88');

    const presetsOffline = await fetchWave44Presets(async () => {
      throw new Error('offline');
    });
    expect(presetsOffline).toEqual([]);

    const presetsOk = await fetchWave44Presets(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            presets: [
              { id: 'wave44/explorer-suit', label: 'Suit', description: '', defaultCreaseDeg: 38 },
            ],
          }),
          { status: 200 },
        ),
    );
    expect(presetsOk).toHaveLength(1);

    const { mesh: monoMesh, masks: monoMasks } = generateProceduralRecipe('chamfer-monolith', 0.4);
    const glbSample = encodeSculptGlb(monoMesh, monoMasks);
    let bin = '';
    for (const byte of glbSample) bin += String.fromCharCode(byte);
    const b64 = btoa(bin);
    const built = await buildWave44PresetModel(
      {
        presetId: 'wave44/chamfer',
        sdfBlend: 0.4,
        subdivideLevel: 1,
        taubinIterations: 2,
        creaseDeg: 38,
      },
      async () =>
        new Response(
          JSON.stringify({ ok: true, presetId: 'wave44/chamfer', glbBase64: b64, vertexCount: 10 }),
          { status: 200 },
        ),
    );
    expect(built.ok).toBe(true);
    expect(built.glbBytes?.byteLength).toBe(glbSample.byteLength);

    for (const rid of ['lathe-artifact', 'chamfer-monolith'] as const) {
      const { mesh } = generateProceduralRecipe(rid, 0.5);
      let vol = 0;
      for (let i = 0; i < mesh.indices.length; i += 3) {
        const a = (mesh.indices[i] ?? 0) * 3;
        const b = (mesh.indices[i + 1] ?? 0) * 3;
        const c = (mesh.indices[i + 2] ?? 0) * 3;
        const ax = mesh.positions[a] ?? 0;
        const ay = mesh.positions[a + 1] ?? 0;
        const az = mesh.positions[a + 2] ?? 0;
        const bx = mesh.positions[b] ?? 0;
        const by = mesh.positions[b + 1] ?? 0;
        const bz = mesh.positions[b + 2] ?? 0;
        const cx = mesh.positions[c] ?? 0;
        const cy = mesh.positions[c + 1] ?? 0;
        const cz = mesh.positions[c + 2] ?? 0;
        vol += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      }
      expect(vol / 6, `${rid} signed volume must be outward CCW > 0`).toBeGreaterThan(0.1);
    }
  });
});
