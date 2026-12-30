import { describe, expect, it } from 'vitest';
import { MODEL_MATERIAL_HELPERS_WGSL, modelMaterialWgsl } from './material/index.ts';
import {
  buildModelCasterWgsl,
  buildModelShaderWgsl,
  MODEL_CASTER_WGSL,
  MODEL_HDR_CAP,
  MODEL_SHADER_F16_WGSL,
  MODEL_SHADER_WGSL,
  MODEL_SURFACE_WGSL,
} from './model.wgsl.ts';

/** IEEE-754 binary16 quantization with optional Metal FTZ (flushing subnormals |x| < 2^-14 to 0). */
function toBinary16(value: number, ftz = false): number {
  if (!Number.isFinite(value)) return value;
  const f32 = Math.fround(value);
  if (f32 === 0) return 0;
  const sign = f32 < 0 ? -1 : 1;
  const abs = Math.abs(f32);
  if (abs >= 65504) return sign * Number.POSITIVE_INFINITY;
  if (abs < 2 ** -14) {
    if (ftz) return 0;
    const step = 2 ** -24;
    return sign * Math.round(abs / step) * step;
  }
  const exp = Math.floor(Math.log2(abs));
  const step = 2 ** (exp - 10);
  return sign * Math.round(abs / step) * step;
}

describe('model.wgsl optimization invariants (#736, #1116)', () => {
  it('keeps model dither coefficients constant through Naga override specialization', () => {
    for (const shader of [MODEL_SHADER_WGSL, MODEL_SHADER_F16_WGSL]) {
      expect(shader).toMatch(/fn modelDitherNoise[^}]*const magic = vec3<f32>/);
    }
  });

  it('deduplicates vertex yaw and ring curvature basis across position, normal, and up', () => {
    expect(MODEL_SHADER_WGSL).toContain('fn modelRingBasis(');
    expect(MODEL_SHADER_WGSL).toContain('fn modelToLocalBasis(');
    expect(MODEL_SHADER_WGSL).toContain('out.up = vec3<f32>(-ringCs.y, 0.0, ringCs.x);');
    // vs() must compute modelRingBasis once in modelPlace rather than 3x cylinderRotateNormal.
    const vsIdx = MODEL_SHADER_WGSL.indexOf('fn vs(');
    const fsIdx = MODEL_SHADER_WGSL.indexOf('fn fsPrepass(');
    expect(vsIdx).toBeGreaterThan(-1);
    const vsSection = MODEL_SHADER_WGSL.slice(vsIdx, fsIdx);
    expect(vsSection).not.toContain('cylinderRotateNormal(');
  });

  it('skips normal decoding in shadow caster vertices via modelPlacePos', () => {
    expect(MODEL_CASTER_WGSL).toContain('fn modelPlacePos(');
    const casterIdx = MODEL_CASTER_WGSL.indexOf('fn vsShadow(');
    expect(casterIdx).toBeGreaterThan(-1);
    const vsShadow = MODEL_CASTER_WGSL.slice(casterIdx);
    expect(vsShadow).toContain('modelPlacePos(inst, v.position)');
    expect(vsShadow).not.toContain('modelPlace(inst');
    expect(buildModelCasterWgsl()).toBe(MODEL_CASTER_WGSL);
  });

  it('branches around full 3D material noise at far distances and keeps custom surface support', () => {
    expect(MODEL_SHADER_WGSL).toContain('fn modelSurfaceMacro(');
    expect(MODEL_SHADER_WGSL).toContain('fn modelRoughnessMacro(');
    expect(MODEL_SHADER_WGSL).toContain('override MODEL_MACRO_ONLY: bool = false;');
    expect(MODEL_SHADER_WGSL).toContain(
      'if (MODEL_MACRO_ONLY || dist2 >= MODEL_DISTANT_MAT_DIST2)',
    );
    expect(MODEL_SHADER_WGSL).toContain('if (dist2 >= MODEL_PREPASS_MAT_DIST2)');
    expect(MODEL_SHADER_WGSL).toContain('fn modelSurfaceCore(');
    expect(MODEL_SHADER_WGSL).toContain('@location(3) masks: mvec4,');
    expect(MODEL_SHADER_WGSL).toContain('@location(6) @interpolate(flat, either) up: mvec3,');
    expect(MODEL_SHADER_WGSL).toContain('@location(8) @interpolate(flat, either) jitMul: mvec3,');
    expect(MODEL_SHADER_WGSL).not.toContain('enable f16;');
    const f16Wgsl = buildModelShaderWgsl(undefined, true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias mf16 = f16;');
    expect(f16Wgsl).toContain('alias mvec4 = vec4<f16>;');
    expect(f16Wgsl).toContain('alias mmf16 = f16;');
    expect(f16Wgsl).toContain('alias mmvec4 = vec4<f16>;');
    // Ensure we never regress into select(modelSurface(s), ...) which would evaluate both arms.
    expect(MODEL_SHADER_WGSL).not.toContain('select(modelSurface(');

    const custom = buildModelShaderWgsl(MODEL_SURFACE_WGSL);
    expect(custom).not.toContain('modelMaterial.');
    expect(custom).not.toContain('fn modelSurfaceMacro(');
    expect(custom).toContain('return modelSurface(s).roughness;');

    const customF16 = buildModelShaderWgsl(MODEL_SURFACE_WGSL, true);
    expect(customF16.startsWith('enable f16;')).toBe(true);
    expect(customF16.match(/\benable\s+f16\s*;/g)?.length).toBe(1);
    expect(customF16).not.toContain('modelMaterial.');
  });

  it('guards specular pow(0) and skips micro-specular past MODEL_SPEC_MAX_DIST2', () => {
    expect(MODEL_SHADER_WGSL).toContain('dist2 < MODEL_SPEC_MAX_DIST2');
    expect(MODEL_SHADER_WGSL).toContain('if (ndoth > 1e-3 && (ndoth > 0.30 || shininess < 20.0))');
  });

  it('uses modelRoughness in close prepass, drops unused uv varying, and gates unused 3D noise', () => {
    expect(MODEL_SHADER_WGSL).toContain('fn modelRoughness(');
    expect(MODEL_SHADER_WGSL).toContain('return modelRoughness(s);');
    expect(MODEL_SHADER_WGSL).toContain('if (st.x > mmf16(0.0))');
    expect(MODEL_SHADER_WGSL).toContain('if (st.y > mmf16(0.0))');
    expect(MODEL_SHADER_WGSL).toContain('if (st.z > mmf16(0.0))');
    expect(MODEL_SHADER_WGSL).toContain(
      'if (modelMaterial.dust.w != 0.0 && dustFacing > mmf16(0.0))',
    );
    expect(MODEL_SHADER_WGSL).toContain('modelMaterial.coverRamp.z > 0.0');
    const voutIdx = MODEL_SHADER_WGSL.indexOf('struct ModelVOut');
    const vsIdx = MODEL_SHADER_WGSL.indexOf('fn vs(');
    const voutSection = MODEL_SHADER_WGSL.slice(voutIdx, vsIdx);
    expect(voutSection).not.toContain('uv:');
    expect(voutSection).toContain('@location(0) camRelPos: vec3<f32>,');
    expect(voutSection).toContain('@location(1) normal: vec3<f32>,');
    expect(voutSection).toContain('@location(4) modelPos: vec3<f32>,');
    expect(MODEL_SHADER_WGSL).not.toContain('out.uv =');
  });

  it('specializes material weathering stages, bounds mmFbm octaves, and gates direct lighting on shadow > 0', () => {
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_STAIN: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_RUST: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_HEAVY: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_DUST: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_COVER: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('fn mmFbmBand(');
    expect(MODEL_SHADER_WGSL).toContain('if (shadowSafe > 0.0 && ndotl > 0.0 && sunVis > 0.0)');
    expect(MODEL_SHADER_WGSL).toContain(
      'let upFacing = mmf16(clamp(dot(i.normal, i.up), -1.0, 1.0));',
    );
  });

  it('includes tactile PBR material realism (brushed metal/trim, carved stone patina, Fresnel glass, micro-cavity AO)', () => {
    // 1. Metallic & trim sheen: brushed micro-roughness + analytic horizon sky-bounce + dual-lobe specular.
    expect(MODEL_SHADER_WGSL).toContain('vec3<f32>(p.x * 22.0, p.y * 4.5, p.z * 22.0)');
    expect(MODEL_SHADER_WGSL).toContain('let horizonGlow =');
    expect(MODEL_SHADER_WGSL).toContain('let broadLobe =');
    // 2. Weathered carved stone & patina (zero texture fetches, mirrored analytically in macro).
    expect(MODEL_SHADER_WGSL).toContain('p * 18.0 + vec3<f32>(3.7, 1.9, 7.1)');
    expect(MODEL_SHADER_WGSL).toContain('let stonePatina =');
    // 3. Luminous glass & canopy Schlick Fresnel with graceful night beacon dimming.
    expect(MODEL_SHADER_WGSL).toContain('let glassRefl =');
    expect(MODEL_SHADER_WGSL).toContain('let nightBeacon =');
    // 4. Micro-cavity AO contrast curve and crevice specular attenuation.
    expect(MODEL_SHADER_WGSL).toContain('fn mmCavityAo(ao: mmf16, edge: mmf16) -> mmf16');
    expect(MODEL_SHADER_WGSL).toContain('let specCavity = mix(mf16(0.28), mf16(1.0), occH);');
    // Custom placeholder surface remains decoupled from modelMaterial.
    const custom = buildModelShaderWgsl(MODEL_SURFACE_WGSL);
    expect(custom).toContain('fn modelRoleId(masks: vec4<f32>, _roles: u32) -> u32');
    expect(custom).not.toContain('modelMaterial.');
  });

  it('enforces star-tinted grazing silhouette rim, hue-preserving HDR cap 3.2, zero pow()/derivatives/h-suffix/x==x & ordered smoothstep in f32 & f16', () => {
    expect(MODEL_HDR_CAP).toBe(3.2);
    expect(MODEL_SHADER_F16_WGSL).toBe(buildModelShaderWgsl(undefined, true));
    expect(MODEL_SHADER_F16_WGSL.startsWith('enable f16;')).toBe(true);
    expect(MODEL_SHADER_F16_WGSL.match(/\benable\s+f16\s*;/g)?.length).toBe(1);

    for (const src of [
      MODEL_SHADER_WGSL,
      MODEL_SHADER_F16_WGSL,
      MODEL_CASTER_WGSL,
      MODEL_MATERIAL_HELPERS_WGSL,
      modelMaterialWgsl(3, 0, { useF16: true }),
    ]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      // Zero bare `h` float suffixes (all f16 constants must use mf16()/mmf16() constructors).
      expect(noComments).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
    }

    for (const src of [MODEL_SHADER_WGSL, MODEL_SHADER_F16_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).toContain('fn clampModelHdr(rgb: vec3<f32>) -> vec3<f32>');
      expect(noComments).toContain('const MODEL_HDR_CAP: f32 = 3.2;');
      expect(noComments).toContain(
        'let sunColH = mvec3(clamp(sunColScaled, vec3<f32>(0.0), vec3<f32>(64.0)));',
      );
      expect(noComments).toContain('return vec4<f32>(clampModelHdr(color), 1.0);');
      expect(noComments).toContain('let modelSilhouetteRim =');
      expect(noComments).not.toMatch(/\bpow\s*\(/);
      expect(noComments).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      // Metal 3 -ffast-math safe: zero self-equality x == x NaN checks.
      expect(noComments).not.toMatch(/\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*==\s*\1\b/);
      for (const m of noComments.matchAll(
        /smoothstep\(\s*(?:m{1,2}f16\()?\s*(-?\d+(?:\.\d+)?)\s*\)?\s*,\s*(?:m{1,2}f16\()?\s*(-?\d+(?:\.\d+)?)\s*\)?\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }
  });

  it('preserves exact unorm8 material ids and tight binary16 + FTZ parity across shading & extreme HDR', () => {
    // 1. Every unorm8 material id k / 255.0 roundtrips bit-exactly through binary16 (masks: vec4<f16>).
    for (let k = 0; k <= 255; k++) {
      const h = toBinary16(k / 255, true);
      expect(Math.round(h * 255)).toBe(k);
    }

    // 2. Hue-preserving sunColScaled + lighting parity under normal, dim, and 1e6 star radiance.
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const mix = (a: number, b: number, t: number) => a + (b - a) * t;
    const evalLit = (
      sunCol: [number, number, number],
      sunVis: number,
      alb: [number, number, number],
      rough: number,
      metal: number,
      ndotl: number,
      ndotv: number,
      shadow: number,
      ao: number,
      useF16: boolean,
      ftz: boolean,
    ): [number, number, number] => {
      const q = (v: number) => (useF16 ? toBinary16(v, ftz) : Math.fround(v));
      const finite = (v: number) => (v >= 0 && v <= 1e20 ? v : 0);
      const sc: [number, number, number] = [
        finite(sunCol[0]),
        finite(sunCol[1]),
        finite(sunCol[2]),
      ];
      const peak = Math.max(sc[0], sc[1], sc[2]);
      const scale = peak > 64 ? 64 / Math.max(peak, 64) : 1;
      const sunColH = sc.map((c) => q(clamp(c * scale, 0, 64))) as [number, number, number];
      const svH = q(sunVis >= -1e6 && sunVis <= 1e6 ? clamp(sunVis, 0, 1) : 0);
      const shH = q(shadow >= -1e6 && shadow <= 1e6 ? clamp(shadow, 0, 1) : 1);
      const ndlH = q(Math.max(ndotl, 0));
      const aoH = q(ao >= -1e6 && ao <= 1e6 ? clamp(ao, 0, 1) : 1);
      const albH = alb.map((c) => q(clamp(c, 0, 4))) as [number, number, number];
      const rH = q(clamp(rough, 0, 1));
      const mH = q(clamp(metal, 0, 1));
      const omv = q(q(1) - q(clamp(ndotv, 0, 1)));
      const omv2 = q(omv * omv);
      const f5 = q(q(omv2 * omv2) * omv);
      const skyOcc = q(q(0.5) + q(q(0.5) * ndlH));
      const out: [number, number, number] = [0, 0, 0];
      const skyBase = [0.15, 0.22, 0.34] as const;
      const gndBase = [0.04, 0.035, 0.03] as const;
      for (let i = 0; i < 3; i++) {
        const sb = skyBase[i] ?? 0;
        const gb = gndBase[i] ?? 0;
        const ah = albH[i] ?? 0;
        const sch = sunColH[i] ?? 0;
        const sky = q(q(q(sb) * q(q(0.12) + q(q(0.88) * svH))) * skyOcc);
        const gnd = q(q(gb) * q(q(0.15) + q(q(0.85) * svH)));
        const hemi = q(mix(gnd, sky, q(0.75)));
        const diffAlb = q(ah * q(q(1) - mH));
        let colH = q(q(diffAlb * hemi) * aoH);
        const dirH = q(q(diffAlb * sch) * q(q(ndlH * svH) * q(2.2)));
        const rimMask = q(q(mix(q(0.14), q(0.36), mH)) * q(q(1) - q(rH * q(0.55))));
        const rimCol = q(mix(sch, q(q(sch * ah) + q(sch * q(0.35))), mH));
        const rim = q(rimCol * q(q(q(f5 * aoH) * rimMask) * q(svH * shH)));
        colH = q(colH + q(q(dirH * shH) + rim));
        expect(Number.isFinite(colH)).toBe(true);
        out[i] = colH;
      }
      // Hue-preserving MODEL_HDR_CAP clamp in f32
      const outPeak = Math.max(out[0], out[1], out[2]);
      if (outPeak > MODEL_HDR_CAP) {
        const s = MODEL_HDR_CAP / outPeak;
        return [out[0] * s, out[1] * s, out[2] * s];
      }
      return out;
    };

    const cases: Array<
      [
        [number, number, number],
        number,
        [number, number, number],
        number,
        number,
        number,
        number,
        number,
        number,
      ]
    > = [
      [[1.8, 1.5, 1.2], 1.0, [0.45, 0.32, 0.24], 0.45, 0.0, 0.72, 0.4, 1.0, 0.85],
      [[2.4, 2.2, 2.0], 0.9, [0.7, 0.65, 0.58], 0.25, 1.0, 0.55, 0.15, 0.8, 0.9],
      [[0.4, 0.3, 0.25], 0.15, [0.22, 0.25, 0.28], 0.82, 0.0, 0.2, 0.8, 0.5, 0.6],
    ];
    for (const c of cases) {
      const ref = evalLit(...c, false, false);
      const half = evalLit(...c, true, false);
      const halfFtz = evalLit(...c, true, true);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs((half[i] ?? 0) - (ref[i] ?? 0))).toBeLessThan(0.01);
        expect(Math.abs((halfFtz[i] ?? 0) - (ref[i] ?? 0))).toBeLessThan(0.01);
      }
    }

    // Extreme [1e6, 5e5, 2.5e5] star radiance preserves warm hue (r > g > b) and caps <= MODEL_HDR_CAP.
    const extremeF16 = evalLit(
      [1e6, 5e5, 2.5e5],
      1.0,
      [0.4, 0.4, 0.4],
      0.5,
      0.0,
      0.6,
      0.5,
      1.0,
      0.9,
      true,
      true,
    );
    expect(extremeF16[0]).toBeCloseTo(MODEL_HDR_CAP, 2);
    expect(extremeF16[0]).toBeGreaterThan(extremeF16[1]);
    expect(extremeF16[1]).toBeGreaterThan(extremeF16[2]);

    // Poisoned NaN/+Inf/-100 produces strictly finite >= 0 output.
    const poisoned = evalLit(
      [Number.NaN, Number.POSITIVE_INFINITY, -100],
      Number.NaN,
      [0.4, 0.4, 0.4],
      0.5,
      0.0,
      0.6,
      0.5,
      Number.NaN,
      Number.NaN,
      true,
      true,
    );
    for (const ch of poisoned) {
      expect(Number.isFinite(ch)).toBe(true);
      expect(ch).toBeGreaterThanOrEqual(0);
    }
  });
});
