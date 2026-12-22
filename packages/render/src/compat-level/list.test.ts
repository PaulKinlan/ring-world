// render-compat-level (#7359): the cut-down list and how a compatibility device selects it.
import { describe, expect, it } from 'vitest';
import { PASS_VERTEX_STORAGE } from '../device/feature-level.ts';
import { discoverLazyPasses } from '../frame/passes-lazy.ts';
import {
  COMPAT_DEPTH_COPY_ID,
  COMPAT_LEVEL_PASSES,
  compatDepthCopyEntry,
  isCompatLevelPass,
  selectCompatSlots,
} from './index.ts';

const slot = (id: string, flag?: string) => ({ id, ...(flag ? { meta: { flag } } : {}) });

describe('COMPAT_LEVEL_PASSES', () => {
  it('names real pass folders only', () => {
    const known = new Set(discoverLazyPasses().map((e) => e.id));
    for (const id of COMPAT_LEVEL_PASSES) expect(known.has(id), id).toBe(true);
  });

  it('holds the world, sky, arch and water, and leaves the scenery out', () => {
    for (const id of ['terrain', 'hifi-sky', 'arch-optics', 'water', 'post']) {
      expect(isCompatLevelPass(id)).toBe(true);
    }
    for (const id of ['clouds', 'reflections', 'models', 'fauna', 'weather', 'ambient']) {
      expect(isCompatLevelPass(id)).toBe(false);
    }
    expect(isCompatLevelPass(COMPAT_DEPTH_COPY_ID)).toBe(true);
  });

  it('needs at most 3 vertex-stage storage buffers (trees)', () => {
    const most = Math.max(
      ...COMPAT_LEVEL_PASSES.map((id) => PASS_VERTEX_STORAGE[id]?.buffers ?? 0),
    );
    expect(most).toBe(3);
  });
});

describe('selectCompatSlots', () => {
  const slots = [
    slot('terrain', 'render-terrain'),
    slot('trees', 'render-trees'),
    slot('clouds', 'render-clouds'),
    slot('water', 'render-water'),
    slot(COMPAT_DEPTH_COPY_ID),
  ];
  const flags = new Set(['render-terrain', 'render-trees', 'render-clouds']);

  it('keeps listed passes the flags enable, and always the depth copy', () => {
    const ids = selectCompatSlots(slots, flags, null).map((s) => s.id);
    expect(ids).toEqual(['terrain', 'trees', COMPAT_DEPTH_COPY_ID]);
  });

  it('drops a pass the device cannot give enough vertex storage', () => {
    const one = { maxStorageBuffersInVertexStage: 1, maxStorageTexturesInVertexStage: 0 };
    expect(selectCompatSlots(slots, flags, null, one).map((s) => s.id)).toEqual([
      'terrain',
      COMPAT_DEPTH_COPY_ID,
    ]);
    const none = { maxStorageBuffersInVertexStage: 0, maxStorageTexturesInVertexStage: 0 };
    expect(selectCompatSlots(slots, flags, null, none).map((s) => s.id)).toEqual([
      COMPAT_DEPTH_COPY_ID,
    ]);
  });

  it('the depth copy entry makes a DepthCopyPass', async () => {
    const e = compatDepthCopyEntry();
    expect(e.id).toBe(COMPAT_DEPTH_COPY_ID);
    const mod = await e.load();
    expect(mod.default().name).toBe('depth-copy');
  });
});
