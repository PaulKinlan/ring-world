// Node unit tests for the `#4722` Slice 3 terrain `shader-f16` varying pack: lit `VOut`,
// opaque `PrepassVOut` and far `PrepassFarVOut` cylinder-basis/morph varyings ride as
// `tv4`/`tv3`/`tv2` (f16 under `shader-f16`), while positions, UVs, water state, the Option B
// `sBandCoord` and motion clip coordinates stay strictly f32.
import { describe, expect, it } from 'vitest';
import { octEncode } from '../wgsl/octahedral.ts';
import { buildTerrainShaderWgsl, TERRAIN_SHADER_F16_WGSL, TERRAIN_SHADER_WGSL } from './pass.ts';

/** IEEE binary16 round-to-nearest with conservative Metal 3 flush-to-zero of subnormals. */
function f16(x: number): number {
  const f = Math.fround(x);
  const buf = new ArrayBuffer(4);
  new Float32Array(buf)[0] = f;
  const bits = new Uint32Array(buf)[0] ?? 0;
  const sign = (bits >>> 31) & 1;
  const exp = ((bits >>> 23) & 0xff) - 127;
  const mant = bits & 0x7fffff;
  if (exp > 15) return sign ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  if (exp < -14) return sign ? -0 : 0;
  const halfMant = Math.round(mant / 8192);
  const val = (1 + halfMant / 1024) * 2 ** exp;
  return sign ? -val : val;
}

const SCALAR_BYTES: Readonly<Record<string, number>> = { f32: 4, i32: 4, u32: 4, f16: 2 };

function resolveAliases(wgsl: string): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const m of wgsl.matchAll(/^alias\s+(\w+)\s*=\s*([^;]+);/gm)) {
    aliases.set(m[1] ?? '', (m[2] ?? '').trim());
  }
  return aliases;
}

function typeBytes(type: string, aliases: Map<string, string>): number {
  const resolved = aliases.get(type) ?? type;
  const vec = /^vec([234])<(\w+)>$/.exec(resolved);
  if (vec) return Number(vec[1]) * (SCALAR_BYTES[vec[2] ?? ''] ?? Number.NaN);
  return SCALAR_BYTES[resolved] ?? Number.NaN;
}

interface Field {
  readonly name: string;
  readonly type: string;
  readonly resolved: string;
  readonly bytes: number;
  readonly builtin: boolean;
}

function structFields(wgsl: string, name: string): Field[] {
  const start = wgsl.indexOf(`struct ${name} {`);
  expect(start, `struct ${name} must exist`).toBeGreaterThanOrEqual(0);
  const body = wgsl.slice(start, wgsl.indexOf('};', start));
  const aliases = resolveAliases(wgsl);
  const fields: Field[] = [];
  for (const line of body.split('\n')) {
    const m = /^\s*((?:@[\w]+(?:\([^)]*\))?\s+)*)(\w+)\s*:\s*([\w<>]+),/.exec(line);
    if (!m) continue;
    const type = m[3] ?? '';
    fields.push({
      name: m[2] ?? '',
      type,
      resolved: aliases.get(type) ?? type,
      bytes: typeBytes(type, aliases),
      builtin: (m[1] ?? '').includes('@builtin'),
    });
  }
  return fields;
}

function varyingBytes(fields: readonly Field[]): number {
  return fields.filter((f) => !f.builtin).reduce((sum, f) => sum + f.bytes, 0);
}

function field(fields: readonly Field[], name: string): Field {
  const f = fields.find((x) => x.name === name);
  expect(f, `field ${name}`).toBeDefined();
  return f as Field;
}

function fnBody(wgsl: string, signature: string): string {
  const start = wgsl.indexOf(signature);
  expect(start, `${signature} must exist`).toBeGreaterThanOrEqual(0);
  const next = wgsl.indexOf('\n@', start + signature.length);
  return wgsl.slice(start, next < 0 ? undefined : next);
}

describe('terrain shader-f16 varying pack (#4722 Slice 3)', () => {
  it('packs cylinder basis + morph into tv4/tv3/tv2 under shader-f16 and keeps every precision-critical varying f32', () => {
    expect(buildTerrainShaderWgsl(true)).toBe(TERRAIN_SHADER_F16_WGSL);
    expect(buildTerrainShaderWgsl(false)).toBe(TERRAIN_SHADER_WGSL);

    const cases = [
      { struct: 'VOut', cyl: 'cylAndMorph', f16Type: 'vec4<f16>', f32Type: 'vec4<f32>', saved: 8 },
      {
        struct: 'PrepassVOut',
        cyl: 'cylAndMorph',
        f16Type: 'vec3<f16>',
        f32Type: 'vec3<f32>',
        saved: 6,
      },
      {
        struct: 'PrepassFarVOut',
        cyl: 'cylCosSin',
        f16Type: 'vec2<f16>',
        f32Type: 'vec2<f32>',
        saved: 4,
      },
    ] as const;

    for (const c of cases) {
      const f16Fields = structFields(TERRAIN_SHADER_F16_WGSL, c.struct);
      const f32Fields = structFields(TERRAIN_SHADER_WGSL, c.struct);
      expect(field(f16Fields, c.cyl).resolved, `${c.struct}.${c.cyl} f16`).toBe(c.f16Type);
      expect(field(f32Fields, c.cyl).resolved, `${c.struct}.${c.cyl} f32`).toBe(c.f32Type);
      expect(varyingBytes(f32Fields) - varyingBytes(f16Fields), `${c.struct} bytes saved`).toBe(
        c.saved,
      );
      // Only the bounded cylinder basis/morph varying may narrow; everything else stays 32-bit.
      for (const f of f16Fields) {
        if (f.name === c.cyl) continue;
        expect(f.resolved, `${c.struct}.${f.name} must stay 32-bit`).not.toContain('f16');
      }
    }

    // Exact per-struct inter-stage totals (non-builtin varyings).
    expect(varyingBytes(structFields(TERRAIN_SHADER_WGSL, 'VOut'))).toBe(76);
    expect(varyingBytes(structFields(TERRAIN_SHADER_F16_WGSL, 'VOut'))).toBe(68);
    expect(varyingBytes(structFields(TERRAIN_SHADER_WGSL, 'PrepassVOut'))).toBe(84);
    expect(varyingBytes(structFields(TERRAIN_SHADER_F16_WGSL, 'PrepassVOut'))).toBe(78);
    expect(varyingBytes(structFields(TERRAIN_SHADER_WGSL, 'PrepassFarVOut'))).toBe(28);
    expect(varyingBytes(structFields(TERRAIN_SHADER_F16_WGSL, 'PrepassFarVOut'))).toBe(24);

    // Option B window cutout coordinate stays a dedicated f32 varying for exact fract() edges.
    for (const wgsl of [TERRAIN_SHADER_WGSL, TERRAIN_SHADER_F16_WGSL]) {
      expect(field(structFields(wgsl, 'PrepassFarVOut'), 'sBandCoord').resolved).toBe('f32');
      expect(field(structFields(wgsl, 'PrepassVOut'), 'waterState').resolved).toBe('vec3<f32>');
      expect(field(structFields(wgsl, 'VOut'), 'waterState').resolved).toBe('vec4<f32>');
    }
  });

  it('narrows through an ordered clamp, widens explicitly once per reader, and keeps a clean f32 fallback', () => {
    for (const wgsl of [TERRAIN_SHADER_WGSL, TERRAIN_SHADER_F16_WGSL]) {
      const vert = fnBody(wgsl, 'fn computeTerrainVert(');
      expect(vert).toContain(
        'out.cylAndMorph = tv4(\n    clamp(vec4<f32>(cosTheta, sinTheta, morph, effectiveSuppress), vec4<f32>(-1.0), vec4<f32>(1.0)),\n  );',
      );

      // Lit readers (fs, fsM1, fsSurfacesFar) widen to f32 before the f32 lighting basis.
      const widenedCos = wgsl.match(/let cosTheta = f32\(in\.cylAndMorph\.x\);/g) ?? [];
      const widenedSin = wgsl.match(/let sinTheta = f32\(in\.cylAndMorph\.y\);/g) ?? [];
      expect(widenedCos.length).toBe(3);
      expect(widenedSin.length).toBe(3);
      expect(wgsl).not.toMatch(/let (cosTheta|sinTheta|morph) = in\.cylAndMorph\.[xyz];/);
      expect(wgsl).toContain('let morph = f32(in.cylAndMorph.z);');
      expect(wgsl).toContain('clamp(f32(in.cylAndMorph.w), 0.0, 1.0)');

      // Prepass: native tf/tv3 on the far + !surfacesOn branches, single widen for surfaces.
      const pre = fnBody(wgsl, 'fn fsPrepass(in: PrepassVOut)');
      expect(pre).toContain('let cylH = in.cylAndMorph;');
      expect(pre).toContain('let cylUp = tv3(-cylH.y, tf(0.0), cylH.x);');
      expect(pre).toContain('let morph = f32(morphH);');
      expect(pre).toContain('slopeH = mix(slopeH, tv2(pSlope), morphH);');
      expect(pre).toContain('let cH = cylH.x;');
      expect(pre).toContain('vec2<f32>(cylH.xy),');

      const far = fnBody(wgsl, 'fn fsPrepassFar(in: PrepassFarVOut)');
      expect(far).toContain('let wPhase = fract(in.sBandCoord);');
      expect(far).toContain('let cylUp = tv3(-in.cylCosSin.y, tf(0.0), in.cylCosSin.x);');
      const vsFar = fnBody(wgsl, 'fn vsPrepassFar(');
      expect(vsFar).toContain('out.cylCosSin = base.cylAndMorph.xy;');
      expect(vsFar).toContain('out.sBandCoord = base.waterState.w;');

      // Metal 3 -ffast-math safety: no self-equality NaN tests and no bare h-suffix literals.
      for (const body of [vert, pre, far, vsFar]) {
        expect(body).not.toMatch(/\b(\w+(?:\.\w+)*)\s*==\s*\1\b/);
        expect(body).not.toMatch(/\b\d+(?:\.\d*)?(?:e[+-]?\d+)?h\b/);
      }
    }

    expect(TERRAIN_SHADER_WGSL.startsWith('enable f16;')).toBe(false);
    expect(TERRAIN_SHADER_WGSL).not.toMatch(/vec[234]<f16>|alias tf = f16;/);
    expect(TERRAIN_SHADER_F16_WGSL.startsWith('enable f16;\n')).toBe(true);
    expect(TERRAIN_SHADER_F16_WGSL).toContain('alias tv4 = vec4<f16>;');
  });

  it('keeps binary16 cylinder normals within 1 oct-8bit LSB and morph/suppression within 2^-12', () => {
    let seed = 0x9e3779b9;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const radii = [1_000_000, 30_000_000, 1.53e11];
    let maxAngleErr = 0;
    let maxLenErr = 0;
    let maxOctLsb = 0;
    let maxScalarErr = 0;
    for (const R of radii) {
      for (let i = 0; i < 4_000; i++) {
        // Camera-relative tile spans up to the full far range (and wrap-around on small rings).
        const ds = (rand() * 2 - 1) * Math.min(Math.PI * R, 1_200_000);
        const theta = ds / R;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const cosH = f16(Math.max(-1, Math.min(1, cosT)));
        const sinH = f16(Math.max(-1, Math.min(1, sinT)));

        const sx = (rand() * 2 - 1) * 1.6;
        const sy = (rand() * 2 - 1) * 1.6;
        const inv = 1 / Math.hypot(sx, sy, 1);
        const lx = -sx * inv;
        const ly = -sy * inv;
        const lz = inv;

        const ex = [lx * cosT - lz * sinT, ly, lx * sinT + lz * cosT] as const;
        const hx = [lx * cosH - lz * sinH, ly, lx * sinH + lz * cosH] as const;
        const hLen = Math.hypot(hx[0], hx[1], hx[2]);
        maxLenErr = Math.max(maxLenErr, Math.abs(hLen - 1));
        const dotN = (ex[0] * hx[0] + ex[1] * hx[1] + ex[2] * hx[2]) / hLen;
        maxAngleErr = Math.max(maxAngleErr, Math.acos(Math.min(1, dotN)));

        const [eu, ev] = octEncode(ex[0], ex[1], ex[2]);
        const [hu, hv] = octEncode(hx[0] / hLen, hx[1] / hLen, hx[2] / hLen);
        const lsb = Math.max(
          Math.abs(Math.round(eu * 255) - Math.round(hu * 255)),
          Math.abs(Math.round(ev * 255) - Math.round(hv * 255)),
        );
        maxOctLsb = Math.max(maxOctLsb, lsb);

        const morph = rand();
        const suppress = rand() * rand();
        maxScalarErr = Math.max(
          maxScalarErr,
          Math.abs(f16(morph) - morph),
          Math.abs(f16(suppress) - suppress),
        );
      }
    }

    console.log(
      `[terrain f16 varyings] maxAngleErr=${maxAngleErr.toExponential(3)} rad, maxLenErr=${maxLenErr.toExponential(3)}, maxOctLsb=${maxOctLsb}, maxScalarErr=${maxScalarErr.toExponential(3)}`,
    );
    expect(maxAngleErr).toBeLessThan(1e-3);
    expect(maxLenErr).toBeLessThan(1e-3);
    expect(maxOctLsb).toBeLessThanOrEqual(1);
    // Half-ULP of binary16 on [0.5, 1) is 2^-12; allow 1e-6 slack for the fround() pre-rounding.
    expect(maxScalarErr).toBeLessThanOrEqual(2 ** -12 + 1e-6);
  });
});
