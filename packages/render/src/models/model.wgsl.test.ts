import { describe, expect, it } from 'vitest';
import {
  buildModelCasterWgsl,
  buildModelShaderWgsl,
  MODEL_CASTER_WGSL,
  MODEL_HDR_CAP,
  MODEL_SHADER_F16_WGSL,
  MODEL_SHADER_WGSL,
  MODEL_SURFACE_WGSL,
} from './model.wgsl.ts';

describe('model.wgsl optimization invariants (#736, #1116)', () => {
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
    expect(MODEL_SHADER_WGSL).toContain('@location(8) @interpolate(flat) jitMul: vec3<f32>');
    expect(MODEL_SHADER_WGSL).not.toContain('enable f16;');
    const f16Wgsl = buildModelShaderWgsl(undefined, true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias mf16 = f16;');
    // Ensure we never regress into select(modelSurface(s), ...) which would evaluate both arms.
    expect(MODEL_SHADER_WGSL).not.toContain('select(modelSurface(');

    const custom = buildModelShaderWgsl(MODEL_SURFACE_WGSL);
    expect(custom).not.toContain('modelMaterial.');
    expect(custom).not.toContain('fn modelSurfaceMacro(');
    expect(custom).toContain('return modelSurface(s).roughness;');
  });

  it('guards specular pow(0) and skips micro-specular past MODEL_SPEC_MAX_DIST2', () => {
    expect(MODEL_SHADER_WGSL).toContain('dist2 < MODEL_SPEC_MAX_DIST2');
    expect(MODEL_SHADER_WGSL).toContain('if (ndoth > 1e-3 && (ndoth > 0.30 || shininess < 20.0))');
  });

  it('uses modelRoughness in close prepass, drops unused uv varying, and gates unused 3D noise', () => {
    expect(MODEL_SHADER_WGSL).toContain('fn modelRoughness(');
    expect(MODEL_SHADER_WGSL).toContain('return modelRoughness(s);');
    expect(MODEL_SHADER_WGSL).toContain('if (st.x > 0.0)');
    expect(MODEL_SHADER_WGSL).toContain('if (st.y > 0.0)');
    expect(MODEL_SHADER_WGSL).toContain('if (st.z > 0.0)');
    expect(MODEL_SHADER_WGSL).toContain('if (modelMaterial.dust.w != 0.0 && dustFacing > 0.0)');
    expect(MODEL_SHADER_WGSL).toContain('modelMaterial.coverRamp.z > 0.0');
    const voutIdx = MODEL_SHADER_WGSL.indexOf('struct ModelVOut');
    const vsIdx = MODEL_SHADER_WGSL.indexOf('fn vs(');
    const voutSection = MODEL_SHADER_WGSL.slice(voutIdx, vsIdx);
    expect(voutSection).not.toContain('uv:');
    expect(MODEL_SHADER_WGSL).not.toContain('out.uv =');
  });

  it('specializes material weathering stages, bounds mmFbm octaves, and gates direct lighting on shadow > 0', () => {
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_STAIN: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_RUST: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_HEAVY: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_DUST: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('override MM_HAS_COVER: bool = true;');
    expect(MODEL_SHADER_WGSL).toContain('fn mmFbmBand(');
    expect(MODEL_SHADER_WGSL).toContain('if (shadow > 0.0 && ndotl > 0.0 && sunVis > 0.0)');
    expect(MODEL_SHADER_WGSL).toContain('let upFacing = dot(i.normal, i.up);');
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
    expect(MODEL_SHADER_WGSL).toContain('fn mmCavityAo(ao: f32, edge: f32) -> f32');
    expect(MODEL_SHADER_WGSL).toContain('let specCavity = mix(0.28, 1.0, surf.occlusion);');
    // Custom placeholder surface remains decoupled from modelMaterial.
    const custom = buildModelShaderWgsl(MODEL_SURFACE_WGSL);
    expect(custom).toContain('fn modelRoleId(masks: vec4<f32>, _roles: u32) -> u32');
    expect(custom).not.toContain('modelMaterial.');
  });

  it('enforces star-tinted grazing silhouette rim, hue-preserving HDR cap 3.2, zero pow()/derivatives & ordered smoothstep in f32 & f16', () => {
    expect(MODEL_HDR_CAP).toBe(3.2);
    expect(MODEL_SHADER_F16_WGSL).toBe(buildModelShaderWgsl(undefined, true));
    expect(MODEL_SHADER_F16_WGSL).toContain('enable f16;');

    for (const src of [MODEL_SHADER_WGSL, MODEL_SHADER_F16_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).toContain('fn clampModelHdr(rgb: vec3<f32>) -> vec3<f32>');
      expect(noComments).toContain('const MODEL_HDR_CAP: f32 = 3.2;');
      expect(noComments).toContain(
        'let sunColH = mvec3(clamp(sunCol, vec3<f32>(0.0), vec3<f32>(64.0)));',
      );
      expect(noComments).toContain('return vec4<f32>(clampModelHdr(color), 1.0);');
      expect(noComments).toContain('let modelSilhouetteRim =');
      expect(noComments).not.toMatch(/\bpow\s*\(/);
      expect(noComments).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      for (const m of noComments.matchAll(
        /smoothstep\(\s*(?:mf16\()?\s*(-?\d+(?:\.\d+)?)\s*\)?\s*,\s*(?:mf16\()?\s*(-?\d+(?:\.\d+)?)\s*\)?\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }
  });
});
