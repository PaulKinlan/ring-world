// Pure functions of the colour-free model material (render-model-weathering, #1103).
import { provinceStyles } from '@arcward/content';
import { describe, expect, it } from 'vitest';
import {
  accumulation,
  culturePalette,
  MODEL_MATERIAL_HELPERS_WGSL,
  MODEL_MATERIAL_SLOTS,
  MODEL_MATERIAL_UNIFORM_BYTES,
  MODEL_MATERIAL_UNIFORM_FLOATS,
  MODEL_SLOT_FINISH,
  modelMaterialBindGroupLayoutDescriptor,
  modelMaterialRolesWord,
  modelMaterialWgsl,
  modelProvinceLook,
  resetModelMaterialNameReports,
  resolveModelMaterialName,
  weatherAmount,
  weatherStages,
  writeModelMaterialRoles,
  writeModelMaterialUniforms,
} from './index.ts';

describe('culturePalette', () => {
  it('gives eight finite linear colours in 0..1, one per slot', () => {
    for (const seed of [0, 1, 42, 0xffffffff, 123456789n, 0.37]) {
      const p = culturePalette(seed);
      expect(p).toHaveLength(8);
      expect(p).toHaveLength(MODEL_MATERIAL_SLOTS.length);
      for (const c of p) {
        for (const v of c) {
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('is deterministic', () => {
    expect(culturePalette(9001)).toEqual(culturePalette(9001));
    expect(culturePalette(77n)).toEqual(culturePalette(77n));
  });

  it('gives different cultures different primary colours', () => {
    const primaries = new Set<string>();
    for (let s = 0; s < 64; s++) {
      const c = culturePalette(s)[0];
      primaries.add(c?.map((v) => v.toFixed(2)).join(',') ?? '');
    }
    expect(primaries.size).toBeGreaterThan(48);
  });

  it('keeps trim and glass darker than the body', () => {
    for (let s = 0; s < 32; s++) {
      const p = culturePalette(s);
      const luma = (i: number) => {
        const c = p[i] ?? [0, 0, 0];
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      };
      expect(luma(4)).toBeLessThan(luma(0));
      expect(luma(7)).toBeLessThan(luma(0));
    }
  });

  it('has one finish per slot and only the metal slot is metallic', () => {
    expect(MODEL_SLOT_FINISH).toHaveLength(8);
    expect(MODEL_SLOT_FINISH.map((f) => f.metallic)).toEqual([0, 0, 0, 1, 0, 0, 0, 0]);
  });
});

describe('weatherAmount', () => {
  it('rises with condition from none to full', () => {
    expect(weatherAmount('pristine')).toBe(0);
    expect(weatherAmount('weathered')).toBeGreaterThan(0);
    expect(weatherAmount('failing')).toBeGreaterThan(weatherAmount('weathered'));
    expect(weatherAmount('wrecked')).toBe(1);
  });

  it('maps conditions onto the four stages', () => {
    expect(weatherStages(weatherAmount('pristine'))).toEqual({ stain: 0, rust: 0, heavy: 0 });
    const w = weatherStages(weatherAmount('weathered'));
    expect(w.stain).toBeGreaterThan(0.9);
    expect(w.rust).toBeLessThan(0.15);
    expect(w.heavy).toBe(0);
    const f = weatherStages(weatherAmount('failing'));
    expect(f.rust).toBe(1);
    expect(f.heavy).toBe(0);
    expect(weatherStages(weatherAmount('wrecked'))).toEqual({ stain: 1, rust: 1, heavy: 1 });
  });
});

describe('province look and accumulation', () => {
  it('gives every content province a look with a sensible cover', () => {
    const covers = new Map(provinceStyles.map((s) => [s.id, modelProvinceLook(s).cover]));
    expect(covers.get('blue-shelf')).toBe('snow');
    expect(covers.get('redwold')).toBe('moss');
    expect(covers.get('banded-reach')).toBe('drift');
    for (const s of provinceStyles) {
      const look = modelProvinceLook(s.id);
      for (const v of [...look.dustRgb, ...look.coverRgb]) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('falls back to the default set for an unknown province', () => {
    expect(() => modelProvinceLook('no-such-province')).not.toThrow();
    expect(() => modelProvinceLook()).not.toThrow();
  });

  it('puts cover on upward faces only', () => {
    for (const kind of ['snow', 'moss', 'drift'] as const) {
      expect(accumulation(kind, -1)).toBe(0);
      expect(accumulation(kind, 0)).toBe(0);
      expect(accumulation(kind, 1)).toBeGreaterThan(0.5);
      expect(accumulation(kind, 0.9)).toBeGreaterThanOrEqual(accumulation(kind, 0.6));
    }
    expect(accumulation('none', 1)).toBe(0);
  });

  it('accepts a province id or look as well as a cover kind', () => {
    expect(accumulation('blue-shelf', 1)).toBe(accumulation('snow', 1));
    expect(accumulation(modelProvinceLook('redwold'), 1)).toBe(accumulation('moss', 1));
  });
});

describe('writeModelMaterialUniforms', () => {
  it('packs 14 vec4s with palette, metallic, weather, dust and cover', () => {
    expect(MODEL_MATERIAL_UNIFORM_BYTES).toBe(224);
    const out = new Float32Array(MODEL_MATERIAL_UNIFORM_FLOATS + 4).fill(-1);
    writeModelMaterialUniforms(
      out,
      { cultureSeed: 5, condition: 'failing', province: 'blue-shelf' },
      4,
    );
    expect(out.slice(0, 4)).toEqual(new Float32Array([-1, -1, -1, -1]));
    const p = culturePalette(5);
    expect(out[4]).toBeCloseTo(p[0]?.[0] ?? 0);
    expect(out[4 + 3]).toBeCloseTo(0.55);
    expect(out[4 + 32 + 3]).toBe(1);
    expect(out[4 + 40]).toBeCloseTo(0.7);
    expect(out[4 + 55]).toBe(1); // snow
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
  });

  it('refuses a short buffer', () => {
    expect(() =>
      writeModelMaterialUniforms(new Float32Array(8), { cultureSeed: 1, condition: 'pristine' }),
    ).toThrow(RangeError);
  });

  it('describes a fragment uniform binding of the right size', () => {
    const d = modelMaterialBindGroupLayoutDescriptor(3);
    const e = [...d.entries][0];
    expect(e?.binding).toBe(3);
    expect(e?.visibility).toBe(2);
    expect(e?.buffer?.minBindingSize).toBe(MODEL_MATERIAL_UNIFORM_BYTES);
  });
});

describe('modelSurface WGSL', () => {
  it('binds where asked and reads no texture or sampler', () => {
    const src = modelMaterialWgsl(2, 1);
    expect(src).toContain('@group(2) @binding(1) var<uniform> modelMaterial');
    expect(src).toContain('fn modelSurface(');
    expect(src).not.toMatch(/texture|sampler/);
    expect(src).not.toContain('enable f16;');
    expect(src).toContain('alias mmf16 = f32;');
    expect(MODEL_MATERIAL_HELPERS_WGSL).not.toContain('enable f16;');
    expect(MODEL_MATERIAL_HELPERS_WGSL).toContain('alias mmf16 = f32;');
  });

  it('emits clean shader-f16 precision aliases with optional top-level enable directive and zero h-suffixes (#736)', () => {
    const standalone = modelMaterialWgsl(1, 0, { useF16: true });
    expect(standalone.trimStart().startsWith('enable f16;')).toBe(true);
    expect(standalone.match(/\benable\s+f16\s*;/g)?.length).toBe(1);
    expect(standalone).toContain('alias mmf16 = f16;');
    expect(standalone).toContain('alias mmvec4 = vec4<f16>;');
    expect(standalone).toContain('albedo: vec3<f32>');

    const embedded = modelMaterialWgsl(3, 0, { useF16: true, emitEnableDirective: false });
    expect(embedded).not.toContain('enable f16;');
    expect(embedded).toContain('alias mmf16 = f16;');

    for (const src of [modelMaterialWgsl(0), standalone, embedded, MODEL_MATERIAL_HELPERS_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
      expect(noComments).not.toMatch(/\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*==\s*\1\b/);
    }
  });

  it('keeps binary16 + FTZ weatherStages & accumulation parity within 0.004 across all conditions and covers', () => {
    const toHalfFtz = (v: number): number => {
      const f = Math.fround(v);
      const a = Math.abs(f);
      if (a < 2 ** -14) return 0;
      if (a >= 65504) return Math.sign(f) * Number.POSITIVE_INFINITY;
      const exp = Math.floor(Math.log2(a));
      const step = 2 ** (exp - 10);
      return Math.sign(f) * Math.round(a / step) * step;
    };
    const ssH = (e0: number, e1: number, x: number): number => {
      const t = toHalfFtz(
        Math.min(
          1,
          Math.max(0, (toHalfFtz(x) - toHalfFtz(e0)) / toHalfFtz(toHalfFtz(e1) - toHalfFtz(e0))),
        ),
      );
      return toHalfFtz(toHalfFtz(t * t) * toHalfFtz(3 - toHalfFtz(2 * t)));
    };
    for (const cond of ['pristine', 'weathered', 'failing', 'wrecked'] as const) {
      const amt = weatherAmount(cond);
      const ref = weatherStages(amt);
      expect(Math.abs(ssH(0, 0.35, amt) - ref.stain)).toBeLessThan(0.004);
      expect(Math.abs(ssH(0.25, 0.7, amt) - ref.rust)).toBeLessThan(0.004);
      expect(Math.abs(ssH(0.7, 1.0, amt) - ref.heavy)).toBeLessThan(0.004);
    }
    const buf = new Float32Array(MODEL_MATERIAL_UNIFORM_FLOATS);
    for (const [province, kind] of [
      ['blue-shelf', 'snow'],
      ['redwold', 'moss'],
      ['banded-reach', 'drift'],
    ] as const) {
      writeModelMaterialUniforms(buf, { cultureSeed: 7, condition: 'weathered', province });
      const e0 = buf[52] ?? 0;
      const e1 = buf[53] ?? 1;
      const peak = buf[54] ?? 0;
      for (const up of [-0.5, 0.0, 0.3, 0.55, 0.8, 1.0]) {
        const ref = accumulation(kind, up);
        const h = toHalfFtz(ssH(e0, e1, up) * toHalfFtz(peak));
        expect(Math.abs(h - ref)).toBeLessThan(0.004);
      }
    }
  });
});

describe('per-model material names', () => {
  it('maps the eight base names in order to the zero (identity) word', () => {
    expect(modelMaterialRolesWord([...MODEL_MATERIAL_SLOTS])).toBe(0);
    expect(modelMaterialRolesWord([])).toBe(0);
  });

  it('resolves base names, aliases and words inside names', () => {
    expect(resolveModelMaterialName('stone')).toEqual({ role: 'stone', roleIndex: 5, known: true });
    expect(resolveModelMaterialName('Hull').role).toBe('primary');
    expect(resolveModelMaterialName('thruster').role).toBe('metal');
    expect(resolveModelMaterialName('underside').role).toBe('secondary');
    expect(resolveModelMaterialName('canopy-glass').role).toBe('glass');
    expect(resolveModelMaterialName('rusty_iron_frame').role).toBe('metal');
  });

  it('falls back to primary for an unknown name and reports it once', () => {
    resetModelMaterialNameReports();
    const r = resolveModelMaterialName('zorblax');
    expect(r).toEqual({ role: 'primary', roleIndex: 0, known: false });
  });

  it('puts a model whose id 0 is "stone" on the stone role', () => {
    const word = modelMaterialRolesWord(['stone', 'hull']);
    const roleOf = (id: number) => ((word >>> (id * 4)) & 0xf) ^ id;
    expect(roleOf(0)).toBe(5);
    expect(roleOf(1)).toBe(0);
    expect(roleOf(2)).toBe(2); // unlisted ids keep their own role
  });

  it('maps the personal ship names', () => {
    const word = modelMaterialRolesWord(['hull', 'trim', 'glass', 'thruster', 'underside']);
    const roles = [0, 1, 2, 3, 4].map((id) => ((word >>> (id * 4)) & 0xf) ^ id);
    expect(roles).toEqual([0, 4, 7, 3, 1]);
  });

  it('writes one word per manifest model', () => {
    const out = new Uint32Array(3).fill(99);
    writeModelMaterialRoles(
      out,
      [{ materials: [...MODEL_MATERIAL_SLOTS] }, { materials: ['glass'] }],
      1,
    );
    expect(out[0]).toBe(99);
    expect(out[1]).toBe(0);
    expect(out[2]).toBe(7);
  });

  it('declares the roles field and mapping helper in WGSL', () => {
    const src = modelMaterialWgsl(0);
    expect(src).toContain('roles: u32');
    expect(src).toContain('fn modelMaterialRole(');
  });
});
