import { describe, expect, it } from 'vitest';
import { CORE_FEATURE, probeCompatibility } from './probe.ts';

function fakeAdapter(features: string[], limits: Record<string, number> = {}) {
  return {
    features: new Set(features),
    limits: { maxTextureDimension2D: 4096, maxStorageBuffersInFragmentStage: 0, ...limits },
    info: { vendor: 'acme', architecture: 'gles', device: '0x1', description: 'Acme GL ES 3.1' },
  };
}

describe('probeCompatibility', () => {
  it('asks for a compatibility adapter and describes it', async () => {
    const asked: unknown[] = [];
    const gpu = {
      requestAdapter: async (o: unknown) => {
        asked.push(o);
        return fakeAdapter([]);
      },
    };
    const r = await probeCompatibility(gpu);
    expect(asked).toEqual([{ featureLevel: 'compatibility' }]);
    expect(r.found).toBe(true);
    expect(r.compatOnly).toBe(true);
    expect(r.core).toBe(false);
    expect(r.info).toEqual({
      vendor: 'acme',
      architecture: 'gles',
      device: '0x1',
      description: 'Acme GL ES 3.1',
    });
    expect(r.limits.maxTextureDimension2D).toBe(4096);
    expect(r.limits.maxStorageBuffersInFragmentStage).toBe(0);
  });

  it('an adapter that can do full WebGPU is not "compatibility only"', async () => {
    const gpu = { requestAdapter: async () => fakeAdapter([CORE_FEATURE]) };
    const r = await probeCompatibility(gpu);
    expect(r.found).toBe(true);
    expect(r.core).toBe(true);
    expect(r.compatOnly).toBe(false);
  });

  it('no adapter: found is false and nothing else is claimed', async () => {
    const r = await probeCompatibility({ requestAdapter: async () => null });
    expect(r).toEqual({ found: false, compatOnly: false, core: false, info: {}, limits: {} });
  });

  it('never throws: a rejected request, a missing gpu and odd adapters are "not found"', async () => {
    const boom = await probeCompatibility({
      requestAdapter: async () => {
        throw new Error('driver said no');
      },
    });
    expect(boom.found).toBe(false);
    expect(boom.error).toBe('driver said no');
    expect((await probeCompatibility(undefined)).found).toBe(false);
    const odd = await probeCompatibility({ requestAdapter: async () => ({}) });
    expect(odd.found).toBe(true);
    expect(odd.compatOnly).toBe(true);
    expect(odd.info).toEqual({ vendor: '', architecture: '', device: '', description: '' });
    expect(odd.limits).toEqual({});
  });

  it('keeps long driver strings short', async () => {
    const a = fakeAdapter([]);
    a.info.description = 'x'.repeat(500);
    const r = await probeCompatibility({ requestAdapter: async () => a });
    expect(r.info.description?.length).toBe(120);
  });
});
