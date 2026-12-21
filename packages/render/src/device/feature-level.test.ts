// render-compat-device-limits (#7357): the vertex-stage storage limits a compatibility
// device asks for, and the passes that cannot run when the adapter offers too few.
import { describe, expect, it } from 'vitest';
import {
  ALL_KNOWN_PASSES,
  CORE_DEFAULT_LIMITS,
  CORE_FEATURES_AND_LIMITS,
  coreDefaultRequiredLimits,
  deviceFeatureLevel,
  featureLevelRequiredLimits,
  neededVertexStorage,
  PASS_VERTEX_STORAGE,
  unsupportedPasses,
  vertexStorageRequiredLimits,
} from './feature-level.ts';

const roomy = { maxStorageBuffersInVertexStage: 16, maxStorageTexturesInVertexStage: 16 };

describe('neededVertexStorage', () => {
  it('takes the most any one pass binds, from the audit table or the pass itself', () => {
    expect(neededVertexStorage([])).toEqual({
      maxStorageBuffersInVertexStage: 0,
      maxStorageTexturesInVertexStage: 0,
    });
    expect(neededVertexStorage(['terrain', 'sky-not-listed'])).toEqual({
      maxStorageBuffersInVertexStage: 1,
      maxStorageTexturesInVertexStage: 0,
    });
    expect(neededVertexStorage(['terrain', 'trees', { id: 'x', need: { textures: 2 } }])).toEqual({
      maxStorageBuffersInVertexStage: 3,
      maxStorageTexturesInVertexStage: 2,
    });
    // A pass's own counts replace the table's.
    expect(neededVertexStorage([{ id: 'trees', need: { buffers: 1 } }])).toMatchObject({
      maxStorageBuffersInVertexStage: 1,
    });
  });

  it('the table holds the 36 passes the 2026-12-20 audit found, trees and waterfalls at 3', () => {
    expect(ALL_KNOWN_PASSES.length).toBe(36);
    expect(PASS_VERTEX_STORAGE.trees?.buffers).toBe(3);
    expect(PASS_VERTEX_STORAGE.waterfalls?.buffers).toBe(3);
    expect(PASS_VERTEX_STORAGE.models?.buffers).toBe(2);
    expect(neededVertexStorage(ALL_KNOWN_PASSES).maxStorageBuffersInVertexStage).toBe(3);
  });

  it('ignores nonsense counts', () => {
    expect(neededVertexStorage([{ id: 'a', need: { buffers: Number.NaN, textures: -2 } }])).toEqual(
      { maxStorageBuffersInVertexStage: 0, maxStorageTexturesInVertexStage: 0 },
    );
  });
});

describe('vertexStorageRequiredLimits', () => {
  it('core asks for nothing new: the request stays as it is today', () => {
    expect(vertexStorageRequiredLimits('core', roomy)).toEqual({});
    expect(vertexStorageRequiredLimits('core', roomy, ['trees'])).toEqual({});
  });

  it('compatibility asks for what the passes need when the adapter has room', () => {
    expect(vertexStorageRequiredLimits('compatibility', roomy)).toEqual({
      maxStorageBuffersInVertexStage: 3,
    });
    expect(vertexStorageRequiredLimits('compatibility', roomy, ['terrain', 'post'])).toEqual({
      maxStorageBuffersInVertexStage: 1,
    });
  });

  it('compatibility never asks for more than the adapter offers', () => {
    const tight = { maxStorageBuffersInVertexStage: 2, maxStorageTexturesInVertexStage: 0 };
    expect(
      vertexStorageRequiredLimits('compatibility', tight, [
        'trees',
        { id: 'x', need: { textures: 4 } },
      ]),
    ).toEqual({ maxStorageBuffersInVertexStage: 2 });
    const none = { maxStorageBuffersInVertexStage: 0, maxStorageTexturesInVertexStage: 0 };
    expect(vertexStorageRequiredLimits('compatibility', none)).toEqual({});
  });

  it('leaves out a limit the adapter does not report (older browsers)', () => {
    expect(vertexStorageRequiredLimits('compatibility', {})).toEqual({});
    expect(vertexStorageRequiredLimits('compatibility', undefined)).toEqual({});
  });
});

describe('unsupportedPasses', () => {
  const list = ['terrain', 'trees', 'models', 'hifi-sky', { id: 'tex', need: { textures: 1 } }];

  it('reports each pass that needs more than the limits allow', () => {
    const limits = { maxStorageBuffersInVertexStage: 1, maxStorageTexturesInVertexStage: 0 };
    expect(unsupportedPasses(limits, list)).toEqual(['trees', 'models', 'tex']);
  });

  it('with no vertex storage at all, every pass that uses it is out', () => {
    const zero = { maxStorageBuffersInVertexStage: 0, maxStorageTexturesInVertexStage: 0 };
    expect(unsupportedPasses(zero, list)).toEqual(['terrain', 'trees', 'models', 'tex']);
  });

  it('with room, or limits not reported, nothing is out', () => {
    expect(unsupportedPasses(roomy, list)).toEqual([]);
    expect(unsupportedPasses(undefined, list)).toEqual([]);
    expect(unsupportedPasses({}, ALL_KNOWN_PASSES)).toEqual([]);
  });
});

describe('deviceFeatureLevel', () => {
  const compatAware = { maxStorageBuffersInVertexStage: 0 };
  it('a device with core-features-and-limits is core', () => {
    expect(deviceFeatureLevel('compatibility', new Set([CORE_FEATURES_AND_LIMITS]))).toBe('core');
    expect(deviceFeatureLevel('core', new Set([CORE_FEATURES_AND_LIMITS]), compatAware)).toBe(
      'core',
    );
  });

  it('without it, in a browser that knows compatibility mode, the device is restricted', () => {
    expect(deviceFeatureLevel('compatibility', new Set(), compatAware)).toBe('compatibility');
    // A harness handing a compatibility adapter to a core request (the audit).
    expect(deviceFeatureLevel('core', new Set(), compatAware)).toBe('compatibility');
  });

  it('in an older browser that knows neither name, the device is what was asked for', () => {
    expect(deviceFeatureLevel('core', new Set(), {})).toBe('core');
    expect(deviceFeatureLevel('core', undefined)).toBe('core');
    expect(deviceFeatureLevel('compatibility', new Set())).toBe('compatibility');
  });
});

describe('coreDefaultRequiredLimits and featureLevelRequiredLimits', () => {
  const glesAdapter = {
    maxTextureDimension2D: 8192,
    maxColorAttachments: 8,
    maxUniformBufferBindingSize: 65536,
    maxInterStageShaderVariables: 16,
    maxComputeInvocationsPerWorkgroup: 256,
    maxComputeWorkgroupSizeX: 256,
    maxComputeWorkgroupSizeY: 256,
    maxStorageBuffersInFragmentStage: 16,
    maxStorageBuffersInVertexStage: 16,
    maxStorageTexturesInVertexStage: 8,
  };

  it('core adds nothing', () => {
    expect(coreDefaultRequiredLimits('core', glesAdapter)).toEqual({});
    expect(featureLevelRequiredLimits('core', glesAdapter)).toEqual({});
  });

  it('compatibility raises the lowered limits to the full defaults, never past the adapter', () => {
    expect(coreDefaultRequiredLimits('compatibility', glesAdapter)).toEqual({
      maxTextureDimension2D: 8192,
      maxColorAttachments: 8,
      maxUniformBufferBindingSize: 65536,
      maxInterStageShaderVariables: 16,
      maxComputeInvocationsPerWorkgroup: 256,
      maxComputeWorkgroupSizeX: 256,
      maxComputeWorkgroupSizeY: 256,
      maxStorageBuffersInFragmentStage: 8,
    });
    const small = coreDefaultRequiredLimits('compatibility', {
      maxComputeWorkgroupSizeX: 128,
      maxTextureDimension2D: 4096,
    });
    expect(small).toEqual({ maxComputeWorkgroupSizeX: 128, maxTextureDimension2D: 4096 });
    for (const [k, v] of Object.entries(coreDefaultRequiredLimits('compatibility', glesAdapter))) {
      expect(v).toBeLessThanOrEqual(CORE_DEFAULT_LIMITS[k] ?? 0);
    }
  });

  it('featureLevelRequiredLimits merges both for a compatibility device', () => {
    expect(featureLevelRequiredLimits('compatibility', glesAdapter, ['trees'])).toMatchObject({
      maxComputeWorkgroupSizeX: 256,
      maxStorageBuffersInVertexStage: 3,
    });
    expect(featureLevelRequiredLimits('compatibility', undefined)).toEqual({});
  });
});
