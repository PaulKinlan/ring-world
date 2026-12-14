import { describe, expect, it } from 'vitest';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { unprojectReversedZ } from '../wgsl/depth.ts';
import { REFLECTION_AT_WGSL } from './pass.ts';
import { PROBE_WGSL } from './probe.ts';
import {
  buildSsrResolveWgsl,
  buildSsrWgsl,
  computeHiZMips,
  HIZ_WGSL,
  intersectWaterCylinderCamRel,
  intersectWaterPlaneCamRel,
  projectCamRel,
  reflectDirection,
  roughnessFade,
  SSR_CLASSIFY_WGSL,
  SSR_RESOLVE_F16_WGSL,
  SSR_RESOLVE_WGSL,
  SSR_WGSL,
  screenEdgeFade,
  ssrConfigForQuality,
  traceFlatMirrorScreenPoint,
} from './ssr.ts';

describe('flat mirror reflection math', () => {
  it('reflects a known overhead camera-relative point across a horizontal water plane to the exact screen texel', () => {
    const width = 320;
    const height = 180;
    const vp = mat4();
    const invVp = mat4();
    viewProjection(0, -0.05, Math.PI / 3, width / height, vp);
    invert(vp, invVp);

    const waterZ = -2.0; // camera stands 2 m above a still flat lake (local +z is up)
    const target: readonly [number, number, number] = [40, 4, 6]; // beacon 8 m above the lake surface
    const result = traceFlatMirrorScreenPoint({
      targetCamRel: target,
      waterHeightCamRelM: waterZ,
      viewProj: vp,
      width,
      height,
    });
    expect(result).not.toBeNull();
    if (!result) return;

    // Reconstruct the camera ray through the computed mirror texel centre and bounce it off +z.
    const ndcX = ((result.mirrorPx[0] + 0.5) / width) * 2 - 1;
    const ndcY = 1 - ((result.mirrorPx[1] + 0.5) / height) * 2;
    const nearPt = unprojectReversedZ(ndcX, ndcY, 1.0, invVp);
    const len = Math.hypot(nearPt[0], nearPt[1], nearPt[2]);
    const ray: readonly [number, number, number] = [
      nearPt[0] / len,
      nearPt[1] / len,
      nearPt[2] / len,
    ];
    const t = intersectWaterPlaneCamRel(ray, waterZ);
    expect(t).toBeGreaterThan(0);
    const origin: readonly [number, number, number] = [ray[0] * t, ray[1] * t, ray[2] * t];
    const refl = reflectDirection(ray, [0, 0, 1]);

    // Step from the lake hit point along the reflected ray to target.x = 40 m and project back to screen.
    const s = (target[0] - origin[0]) / refl[0];
    expect(s).toBeGreaterThan(0);
    const landed: readonly [number, number, number] = [
      origin[0] + refl[0] * s,
      origin[1] + refl[1] * s,
      origin[2] + refl[2] * s,
    ];
    const projLanded = projectCamRel(landed, vp);
    const projTarget = projectCamRel(target, vp);
    expect(Math.abs(projLanded.uvX * width - projTarget.uvX * width)).toBeLessThan(1.0);
    expect(Math.abs(projLanded.uvY * height - projTarget.uvY * height)).toBeLessThan(1.0);
  });

  it('reconstructs water ray distance accurately out to 100 km without half-float loss (#349)', () => {
    // Camera 100 m above sea level glancing out to 100,000 m (where fp16 overflows 65,504!).
    const dx = 100_000;
    const dz = -100;
    const len = Math.hypot(dx, dz);
    const ray: readonly [number, number, number] = [dx / len, 0, dz / len];

    const tPlane = intersectWaterPlaneCamRel(ray, -100, 150_000);
    expect(Math.abs(tPlane - len)).toBeLessThan(1e-3);

    // Great-ring inner cylinder (R = 1.53e11 m) agrees closely with the flat plane near-field.
    const tGreat = intersectWaterCylinderCamRel(ray, 100, 0, 1.53e11, 150_000);
    expect(tGreat).toBeGreaterThan(70_000);
    expect(tGreat).toBeLessThan(105_000);

    // Compact ring curves upward so the ray hits the rising sea closer than on an infinite flat plane.
    const tSmall = intersectWaterCylinderCamRel(ray, 100, 0, 5.0e6, 150_000);
    expect(tSmall).toBeGreaterThan(0);
    expect(tSmall).toBeLessThan(tPlane);

    // Upward ray on a flat plane never intersects water below the camera.
    expect(intersectWaterPlaneCamRel([0.9, 0, 0.2], -2)).toBeLessThan(0);
  });
});

describe('smooth fallback fades, Hi-Z dimensions and quality tiers', () => {
  it('fades smoothly to zero at every screen edge with no hard jump', () => {
    expect(screenEdgeFade(0.5, 0.5)).toBe(1);
    expect(screenEdgeFade(0.0, 0.5)).toBe(0);
    expect(screenEdgeFade(1.0, 0.5)).toBe(0);
    expect(screenEdgeFade(0.5, 0.0)).toBe(0);
    expect(screenEdgeFade(0.5, 1.0)).toBe(0);

    let prev = 0;
    for (let i = 0; i <= 50; i++) {
      const u = (i / 50) * 0.5;
      const f = screenEdgeFade(u, 0.5, 0.16);
      expect(f).toBeGreaterThanOrEqual(prev);
      expect(f - prev).toBeLessThan(0.2); // smooth ramp, no step discontinuity
      prev = f;
    }
  });

  it('fades SSR confidence monotonically with increasing surface roughness', () => {
    expect(roughnessFade(0.0)).toBe(1);
    expect(roughnessFade(0.6)).toBe(0);
    expect(roughnessFade(0.4)).toBeGreaterThan(roughnessFade(0.5));
    expect(roughnessFade(0.4)).toBeLessThan(1);
  });

  it('builds half-resolution-rooted reversed-Z Hi-Z mip extents clamped to 1x1', () => {
    const mips = computeHiZMips(1920, 1080, 6);
    expect(mips).toEqual([
      { width: 960, height: 540 },
      { width: 480, height: 270 },
      { width: 240, height: 135 },
      { width: 120, height: 68 },
      { width: 60, height: 34 },
      { width: 30, height: 17 },
    ]);
    const tiny = computeHiZMips(3, 3, 6);
    expect(tiny[5]).toEqual({ width: 1, height: 1 });
  });

  it('uses half resolution & probe-only opaque on laptop, full resolution & wet opaque SSR on hero', () => {
    const laptop = ssrConfigForQuality('low');
    const hero = ssrConfigForQuality('high');
    expect(laptop.scale).toBe(0.5);
    expect(laptop.ssrOpaque).toBe(false);
    expect(hero.scale).toBe(1.0);
    expect(hero.ssrOpaque).toBe(true);
    expect(hero.maxSteps).toBeGreaterThan(laptop.maxSteps);
    // Temporal water SSR keeps >= 16 march steps + 3 binary steps to resolve coastal peaks/islands (#1082).
    expect(SSR_WGSL).toContain(
      'let waterMaxSteps = select(32, select(16, 10, roughness > 0.15), temporalActive);',
    );
    expect(SSR_WGSL).toContain('let waterBinSteps = select(6, 3, temporalActive);');
    expect(SSR_WGSL).toContain('let wetSteps = select(10, 6, roughness > 0.14);');
  });
});

describe('quarter-trace temporal resolve kernel (#736)', () => {
  const quarter = SSR_RESOLVE_WGSL.slice(SSR_RESOLVE_WGSL.indexOf('fn csResolveQuarter('));

  it('reads the 5-tap cross straight from curTex with no workgroup staging or barrier', () => {
    expect(quarter.length).toBeGreaterThan(0);
    expect(SSR_RESOLVE_WGSL).not.toContain('var<workgroup>');
    expect(quarter).not.toContain('workgroupBarrier');
    // Neighbours clamp exactly like the old 10x10 staging tile (clamp to [0, curMax]).
    expect(quarter).toContain('let cqClamped = min(cq, curMax);');
    expect(quarter).toContain('vec2<i32>(max(cqClamped.x - 1, 0), cqClamped.y)');
    expect(quarter).toContain('vec2<i32>(min(cqClamped.x + 1, curMax.x), cqClamped.y)');
    expect(quarter).toContain('vec2<i32>(cqClamped.x, max(cqClamped.y - 1, 0))');
    expect(quarter).toContain('vec2<i32>(cqClamped.x, min(cqClamped.y + 1, curMax.y))');
  });

  it('returns before any texture read for 2x2 blocks wholly outside the reflection target', () => {
    const earlyOut = quarter.indexOf('if (bx >= rp.width || by >= rp.height) {');
    expect(earlyOut).toBeGreaterThan(0);
    expect(earlyOut).toBeLessThan(quarter.indexOf('textureLoad('));
  });

  it('keeps per-texel uv and prevUv arithmetic identical to the generic 2x2 loop', () => {
    // Unrolled interior path recomputes each texel's uv from its own integer coordinate
    // (never uv00 + invRefl), so results match the fallback loop bit-for-bit.
    expect(quarter).toContain(
      'let uv11 = (vec2<f32>(f32(bx + 1u), f32(by + 1u)) + vec2<f32>(0.5)) * invRefl;',
    );
    expect(quarter).toContain('let puv11 = uv11 - motion;');
    expect(quarter).toContain('let uv = (vec2<f32>(f32(px), f32(py)) + vec2<f32>(0.5)) * invRefl;');
    expect(quarter).not.toContain('uv00 + invRefl');
    expect(quarter).toContain('textureGather(3, waterSurface, nearestSampler, gUv)');
    expect(quarter).toContain('if (!(w00 || w10 || w01 || w11))');
    expect(quarter).toContain('all(puv00 >= vec2<f32>(0.0)) && all(puv11 <= vec2<f32>(1.0))');
  });

  it('declares SSR specialization overrides and wet-only classify gate (#736)', () => {
    expect(SSR_WGSL).toContain('override SSR_SAME_RES: bool = false;');
    expect(SSR_WGSL).toContain('override SSR_USE_SPEC: bool = false;');
    expect(SSR_WGSL).toContain('override SSR_HIZ_ENABLED: bool = false;');
    expect(SSR_WGSL).toContain('override SSR_TEMPORAL: bool = true;');
    expect(SSR_WGSL).toContain('override SSR_PROBE_ONLY: bool = false;');
    expect(SSR_WGSL).toContain('override SSR_USE_WATER_DEPTH: bool = false;');
    expect(SSR_WGSL).toContain('override SSR_SPEC_HIZ: bool = false;');
    expect(SSR_WGSL).toContain('override SSR_SPEC_WATER_DEPTH: bool = false;');
    expect(SSR_WGSL).toContain('fn refineSsrHit(');
    expect(SSR_WGSL).not.toContain('var<workgroup> wgWetFound');
    expect(SSR_WGSL).not.toContain('workgroupBarrier()');
    expect(SSR_CLASSIFY_WGSL).toContain('let wetOnly = sp.tile.w > 1.5;');
    expect(SSR_CLASSIFY_WGSL).toContain('if (!wetOnly)');
    expect(SSR_CLASSIFY_WGSL).not.toContain('atomicAdd(&indirect[8]');
    expect(SSR_CLASSIFY_WGSL).not.toContain('|| outW != sceneW || outH != sceneH');
  });

  it('builds shader-f16 variant only when enabled while keeping ray/fade math f32 (#736)', () => {
    const f32 = buildSsrWgsl(false);
    expect(f32).toBe(SSR_WGSL);
    expect(f32).not.toContain('enable f16;');

    const f16 = buildSsrWgsl(true);
    expect(f16.startsWith('enable f16;\n')).toBe(true);
    expect(f16).toContain('fn sampleProbe(dir: vec3<f32>, roughness: f32) -> vec3<f16>');
    expect(f16).toContain('var outCol: vec3<f16>;');
    expect(f16).toContain('var reflCol: vec3<f16>;');
    expect(f16).toContain('fn traceSsr(');
    expect(f16).toContain('-> vec4<f32>');
    expect(HIZ_WGSL).toContain('textureGather(depthSrc, depthSampler');
  });

  it('uses 4-wide exact-order parallel hizMip1 prefetch with scalar tail in traceSsr (#5376, #736)', () => {
    const hizLoop = SSR_WGSL.slice(SSR_WGSL.indexOf('let hizSize = sp.hiz.xy;'));
    expect(hizLoop).toContain('if (i + 3 >= effSteps)');
    expect(hizLoop).toContain('let cD = textureLoad(hizMip1,');
    expect(hizLoop).toContain('if (mA || mB || mC || mD)');
    expect(hizLoop).toContain('sPrev = sD;');
    expect(hizLoop).toContain('i += 4;');
    expect(hizLoop).toContain('for (; i < effSteps; i++)');
    // Both f32 fallback and f16 variant preserve the exact-order 4-wide Hi-Z loop.
    expect(buildSsrWgsl(true)).toContain('if (mA || mB || mC || mD)');
  });

  it('guards Metal-3-fast-math-safe ordered-comparison NaN and f16 overflow sanitization in probe.wgsl and ssr.wgsl', () => {
    expect(PROBE_WGSL).toContain('fn sanitizeProbeRgb(rgb: vec3<f32>) -> vec3<f32>');
    expect(PROBE_WGSL).toContain('(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(65504.0))');
    expect(PROBE_WGSL).toContain('let outCol = sanitizeProbeRgb(mix(groundCol, skyCol, upMix));');
    expect(PROBE_WGSL).toContain('let blurred = sanitizeProbeRgb(');

    expect(SSR_WGSL).toContain('fn sanitizeSsrRgb(rgb: vec3<f32>) -> vec3<f32>');
    expect(SSR_WGSL).toContain('(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(65504.0))');
    expect(SSR_WGSL).toContain(
      'sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb)',
    );
    const f16 = buildSsrWgsl(true);
    expect(f16).toContain(
      'vec3<f16>(sanitizeSsrRgb(textureSampleLevel(sceneCopy, linSampler, hit.xy, 0.0).rgb))',
    );
    expect(f16).toContain(
      'return vec3<f16>(sanitizeSsrRgb(textureSampleLevel(probeTex, probeSampler, uv, lod).rgb));',
    );
  });

  it('builds shader-f16 SSR temporal resolve with overflow-safe hole fill and early-outs rough/probe-only rays before unproject (#736)', () => {
    expect(SSR_RESOLVE_WGSL).toBe(buildSsrResolveWgsl(false));
    expect(SSR_RESOLVE_F16_WGSL).toBe(buildSsrResolveWgsl(true));
    expect(SSR_RESOLVE_WGSL).not.toContain('enable f16;');
    expect(SSR_RESOLVE_WGSL).toContain('alias sr_hf = f32;');
    expect(SSR_RESOLVE_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(SSR_RESOLVE_F16_WGSL).toContain('alias sr_hf = f16;');
    expect(SSR_RESOLVE_F16_WGSL).toContain('alias sr_hvec3 = vec3<f16>;');
    expect(SSR_RESOLVE_F16_WGSL).toContain('alias sr_hvec4 = vec4<f16>;');
    expect(SSR_RESOLVE_F16_WGSL).toContain('if (hasL) { sum += vec4<f32>(rawL); cnt += 1.0; }');

    for (const ssrCode of [SSR_WGSL, buildSsrWgsl(true)]) {
      const sampleFn = ssrCode.slice(ssrCode.indexOf('fn evalWaterSsrSample('));
      const earlyIdx = sampleFn.indexOf('if (probeOnlyFlag || roughFade <= 0.002)');
      const waterDepthIdx = sampleFn.indexOf('textureLoad(waterDepthTex');
      const intersectIdx = sampleFn.indexOf('intersectWaterDist(');
      expect(earlyIdx).toBeGreaterThan(-1);
      expect(waterDepthIdx).toBeGreaterThan(earlyIdx);
      expect(intersectIdx).toBeGreaterThan(earlyIdx);
    }
    expect(buildSsrWgsl(true)).toContain(
      'textureStore(rawOut, outPx, vec4<f32>(vec3<f32>(probeCol), 0.0));',
    );
  });

  it('culls out-of-bounds SSR reads in reflection-sample.wgsl, hoists baseWeight into traceSsr, culls dry !allWater quads before curTex in csResolveQuarter, and gates wetFlag subgroups cleanly', () => {
    const reflAtBody = REFLECTION_AT_WGSL.slice(REFLECTION_AT_WGSL.indexOf('fn reflectionAt('));
    const earlyBoundsIdx = reflAtBody.indexOf('if (inBounds <= 0.0)');
    const reflFetchIdx = reflAtBody.indexOf('textureSampleLevel(reflectionTex');
    expect(earlyBoundsIdx).toBeGreaterThan(-1);
    expect(reflFetchIdx).toBeGreaterThan(earlyBoundsIdx);

    const traceBody = SSR_WGSL.slice(
      SSR_WGSL.indexOf('fn traceSsr('),
      SSR_WGSL.indexOf('fn evalWaterSsrSample('),
    );
    expect(traceBody).not.toContain('calcRoughFade(');
    expect(SSR_WGSL).toContain('if (originDist < 0.0 || baseWeight <= 0.002)');

    const sgOnly = buildSsrWgsl(false, 'rgba16float', true);
    expect(sgOnly.startsWith('enable subgroups;\n')).toBe(true);
    expect(sgOnly).toContain('subgroupAny(threadWet) && sgId == 0u');
    expect(sgOnly).not.toContain('enable f16;');

    const f16Sg = buildSsrWgsl(true, 'rgba16float', true);
    expect(f16Sg.startsWith('enable f16;\nenable subgroups;\n')).toBe(true);
    expect(f16Sg).toContain('subgroupAny(threadWet) && sgId == 0u');
    expect(f16Sg).toContain('vec3<f16>(sanitizeSsrRgb(');

    const quarter = SSR_RESOLVE_WGSL.slice(
      SSR_RESOLVE_WGSL.indexOf('fn csResolveQuarter('),
      SSR_RESOLVE_WGSL.indexOf('fn csResolveChecker('),
    );
    const earlyGatherIdx = quarter.indexOf('if (!allWater && interior && sameSize)');
    const curTexLoadIdx = quarter.indexOf('textureLoad(curTex');
    expect(earlyGatherIdx).toBeGreaterThan(-1);
    expect(curTexLoadIdx).toBeGreaterThan(earlyGatherIdx);
    expect(quarter).toContain('let invRefl = vec2<f32>(rp.invReflX, rp.invReflY);');
    expect(quarter).toContain('if (!anyNeighbor)');

    const checkerResolve = SSR_RESOLVE_WGSL.slice(SSR_RESOLVE_WGSL.indexOf('fn csResolveChecker('));
    expect(SSR_RESOLVE_WGSL).toContain('@compute @workgroup_size(8, 8, 1)\nfn csResolveChecker(');
    expect(checkerResolve).toContain('let parity = select(0u, 1u, rp.quarterTrace > 2.5);');
    expect(checkerResolve).toContain('if (lid.y < 4u)');
    expect(checkerResolve).toContain('iqx > 0');
    expect(checkerResolve).toContain('iqx < curMax.x');
    expect(checkerResolve).toContain('iqy > 0');
    expect(checkerResolve).toContain('iqy < curMax.y');
    expect(SSR_RESOLVE_F16_WGSL).toContain('fn csResolveChecker(');

    const checkerTrace = SSR_WGSL.slice(
      SSR_WGSL.indexOf('fn csWaterSsrChecker('),
      SSR_WGSL.indexOf('fn csClearWetTiles('),
    );
    expect(checkerTrace).not.toContain('skipQy');
  });
});
