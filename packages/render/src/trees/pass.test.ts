// Apple Metal 3 `shader-f16` varying-pack tests for the instanced tree mesh color pass and
// opaque/fade depth prepass (`packages/render/src/trees/`, Refs #4722 Slice 1).
import { describe, expect, it } from 'vitest';
import {
  buildTreeMeshShaderWgsl,
  TREE_MESH_SHADER_F16_WGSL,
  TREE_MESH_SHADER_WGSL,
} from './pass.ts';

const SCALAR_BYTES: Readonly<Record<string, number>> = { f16: 2, f32: 4 };

function stripComments(src: string): string {
  return src.replace(/\/\/[^\n]*/g, '');
}

function aliasMap(src: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of src.matchAll(/alias\s+(\w+)\s*=\s*([^;]+);/g)) {
    if (m[1] && m[2]) out.set(m[1], m[2].trim());
  }
  return out;
}

function typeBytes(type: string, aliases: Map<string, string>): number {
  const resolved = aliases.get(type) ?? type;
  if (resolved in SCALAR_BYTES) return SCALAR_BYTES[resolved] ?? 0;
  const vec = /^vec([234])<(f16|f32)>$/.exec(resolved);
  if (vec?.[1] && vec[2]) return Number(vec[1]) * (SCALAR_BYTES[vec[2]] ?? 0);
  throw new Error(`unknown varying type ${type} -> ${resolved}`);
}

/** Parses `struct <name> { @location(n) ... field: type, }` into field -> type. */
function structLocations(src: string, name: string): Map<string, string> {
  const code = stripComments(src);
  const start = code.indexOf(`struct ${name} {`);
  if (start < 0) throw new Error(`struct ${name} not found`);
  const end = code.indexOf('};', start);
  const body = code.slice(start, end);
  const out = new Map<string, string>();
  for (const m of body.matchAll(/@location\(\d+\)[^:]*?\s(\w+)\s*:\s*([\w<>]+)\s*,/g)) {
    if (m[1] && m[2]) out.set(m[1], m[2]);
  }
  return out;
}

function varyingBytes(src: string, struct: string, fields: readonly string[]): number {
  const aliases = aliasMap(src);
  const locs = structLocations(src, struct);
  let total = 0;
  for (const f of fields) {
    const t = locs.get(f);
    if (!t) throw new Error(`${struct}.${f} missing`);
    total += typeBytes(t, aliases);
  }
  return total;
}

function toHalf(x: number): number {
  const f16round = (Math as { f16round?: (v: number) => number }).f16round;
  if (typeof f16round === 'function') return f16round(x);
  // IEEE binary16 round-to-nearest-even fallback (normal range only, sufficient for [-4, 4]).
  if (x === 0 || !Number.isFinite(x)) return x;
  const e = Math.floor(Math.log2(Math.abs(x)));
  const step = 2 ** (Math.max(e, -14) - 10);
  const q = x / step;
  const r = Math.round(q);
  const even = Math.abs(q - Math.trunc(q)) === 0.5 && r % 2 !== 0 ? r - Math.sign(q) : r;
  return even * step;
}

const COLOR_FIELDS = ['worldNormal', 'shadedAlbedo', 'shadeData', 'fadeCode'] as const;
const PREPASS_FIELDS = ['worldNormal', 'prepassMeta'] as const;

describe('trees shader-f16 varying pack (#4722)', () => {
  it('packs color VOut 36 B -> 18 B and prepass 20 B -> 10 B while keeping position/motion f32', () => {
    expect(TREE_MESH_SHADER_F16_WGSL).toContain('alias tvec2 = vec2<f16>;');
    expect(TREE_MESH_SHADER_WGSL).toContain('alias tvec2 = vec2<f32>;');
    expect(TREE_MESH_SHADER_WGSL).not.toContain('enable f16;');
    expect(TREE_MESH_SHADER_F16_WGSL.startsWith('enable f16;')).toBe(true);
    expect(buildTreeMeshShaderWgsl(true)).toBe(TREE_MESH_SHADER_F16_WGSL);

    for (const wgsl of [TREE_MESH_SHADER_WGSL, TREE_MESH_SHADER_F16_WGSL]) {
      const color = structLocations(wgsl, 'VOut');
      expect(color.get('worldNormal')).toBe('tvec3');
      expect(color.get('shadedAlbedo')).toBe('tvec3');
      expect(color.get('shadeData')).toBe('tvec2');
      expect(color.get('fadeCode')).toBe('tf16');
      expect(color.get('camRelPos')).toBe('vec3<f32>');
      expect(wgsl).toContain('@invariant @builtin(position) clipPos: vec4<f32>,');
      expect(wgsl).toContain('@location(4) @interpolate(flat) fadeCode: tf16,');

      const prepass = structLocations(wgsl, 'TreeMeshPrepassVOut');
      expect(prepass.get('worldNormal')).toBe('tvec3');
      expect(prepass.get('prepassMeta')).toBe('tvec2');
      expect(prepass.get('prevUvNum')).toBe('vec3<f32>');
    }

    expect(varyingBytes(TREE_MESH_SHADER_WGSL, 'VOut', COLOR_FIELDS)).toBe(36);
    expect(varyingBytes(TREE_MESH_SHADER_F16_WGSL, 'VOut', COLOR_FIELDS)).toBe(18);
    expect(varyingBytes(TREE_MESH_SHADER_WGSL, 'TreeMeshPrepassVOut', PREPASS_FIELDS)).toBe(20);
    expect(varyingBytes(TREE_MESH_SHADER_F16_WGSL, 'TreeMeshPrepassVOut', PREPASS_FIELDS)).toBe(10);
  });

  it('narrows only through ordered guards, widens explicitly at f32 call sites, and has zero bare h-suffix literals', () => {
    for (const wgsl of [TREE_MESH_SHADER_WGSL, TREE_MESH_SHADER_F16_WGSL]) {
      const code = stripComments(wgsl);
      // Vertex narrowing: NaN/Inf-safe ordered guards (no self-equality NaN idioms).
      expect(code).toContain('(shadedAlbedo >= vec3<f32>(0.0)) & (shadedAlbedo <= vec3<f32>(4.0))');
      expect(code).toContain('out.shadedAlbedo = tvec3(safeAlbedo);');
      expect(code).toContain('out.worldNormal = tvec3(worldNormal);');
      expect(code).toContain('out.shadeData = tvec2(tf16(isLeaf), tf16(backScatter));');
      expect(code).toContain(
        'out.fadeCode = tf16(select(1.0, rawFade, rawFade >= -1.0 && rawFade <= 1.0));',
      );
      expect(code).toContain('out.worldNormal = tvec3(g.worldNormal);');
      expect(code).toContain('tf16(select(1.0, rawFade, rawFade >= -1.0 && rawFade <= 1.0)),');
      expect(code).not.toMatch(/\b(\w+)\s*==\s*\1\b/);

      // Fragment widening back to the f32 lighting / dither / shadow helpers.
      expect(code).toContain(
        'shadeTreeLit(vec3<f32>(in.shadedAlbedo), vec3<f32>(in.worldNormal), f32(in.shadeData.x), f32(in.shadeData.y), viewDir, distM, in.camRelPos,',
      );
      expect(code).toContain('treeDitherKeep(in.clipPos.xy, f32(in.fadeCode))');
      expect(code).toContain('treeDitherKeep(in.clipPos.xy, f32(in.prepassMeta.x))');
      expect(code).toContain('let rawN = in.worldNormal;');
      expect(code).toContain('mix(tf16(0.88), tf16(0.72), in.prepassMeta.y)');

      // Literals stay abstract/f32 so the f32 fallback compiles without `enable f16;`.
      expect(code).not.toMatch(/\b\d+(?:\.\d+)?(?:e[+-]?\d+)?h\b/);
    }
    expect(stripComments(TREE_MESH_SHADER_WGSL)).not.toMatch(/\bf16\b/);
  });

  it('keeps binary16 varying error below display precision and preserves complementary dither', () => {
    let maxAlbedoErr = 0;
    let maxNormalAngle = 0;
    let maxPairGap = 0;
    let maxSignAsym = 0;
    for (let i = 0; i <= 4096; i++) {
      const t = i / 4096;
      // Albedo / isLeaf / backScatter domain [0, 1].
      maxAlbedoErr = Math.max(maxAlbedoErr, Math.abs(toHalf(t) - t));

      // Unit normals swept around the sphere, renormalized after narrowing (as the shaders do).
      const theta = t * Math.PI;
      const phi = t * 37.7;
      const n = [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)];
      const h = n.map(toHalf);
      const hl = Math.hypot(h[0] ?? 0, h[1] ?? 0, h[2] ?? 0);
      const dot =
        ((n[0] ?? 0) * (h[0] ?? 0) + (n[1] ?? 0) * (h[1] ?? 0) + (n[2] ?? 0) * (h[2] ?? 0)) / hl;
      maxNormalAngle = Math.max(maxNormalAngle, Math.acos(Math.min(1, dot)));

      // Cross-fade pair: outgoing keeps n < w, incoming (fadeCode = -(1 - w)) keeps n >= w.
      if (t > 0 && t < 1) {
        const qOut = toHalf(t);
        const qIn = toHalf(-(1 - t));
        maxPairGap = Math.max(maxPairGap, Math.abs(qOut - (1 + qIn)));
        maxSignAsym = Math.max(maxSignAsym, Math.abs(toHalf(-t) + toHalf(t)));
      }
    }
    console.log(
      `[trees f16 varyings] albedoErr=${maxAlbedoErr.toExponential(3)} normalAngle=${maxNormalAngle.toExponential(3)} rad ditherGap=${maxPairGap.toExponential(3)}`,
    );
    // Half an 8-bit display step (1 / 510) for albedo/scalars.
    expect(maxAlbedoErr).toBeLessThan(1 / 510);
    // Sub-milliradian normal error after renormalization (below oct-encoded RG16 normal precision).
    expect(maxNormalAngle).toBeLessThan(1e-3);
    // Outgoing/incoming keep thresholds stay within one binary16 ulp at 1.0 (2^-11).
    expect(maxPairGap).toBeLessThanOrEqual(2 ** -11);
    // Sign-symmetric rounding: f16(-w) === -f16(w).
    expect(maxSignAsym).toBe(0);
    // Exact sentinels the dither treats as "keep all".
    expect(toHalf(1)).toBe(1);
    expect(toHalf(-1)).toBe(-1);
    expect(toHalf(0.999)).toBeGreaterThanOrEqual(0.999 - 2 ** -11);
  });
});
