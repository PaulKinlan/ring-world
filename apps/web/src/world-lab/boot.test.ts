import {
  WORLD_LAB_APPLY_EVENT,
  WORLD_LAB_EVENT,
  WORLD_LAB_READY_EVENT,
  WORLD_LAB_SHOWCASE_CARDS,
  type WorldLabDetail,
} from '@arcward/ui';
import { listWorldGenerators } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachWorldLab, resolveLiveWorldLabGenerators } from './boot.ts';

describe('attachWorldLab lifecycle & navigation', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
  });

  it('publishes parsed selection on start and READY replay, navigates on apply, rejects unsafe URLs, and cleans up', async () => {
    const docTarget = new EventTarget();
    const fakeWin = {
      location: {
        href: 'https://arcward.app/w/solace-band?ends=caps&bands=6&gen=oneill-banded-v1&radius=8000&width=50000&flags=world-lab,oneill-cylinder',
      },
    };
    globalThis.document = docTarget as unknown as Document;
    globalThis.window = fakeWin as unknown as Window & typeof globalThis;

    const published: WorldLabDetail[] = [];
    docTarget.addEventListener(WORLD_LAB_EVENT, (e) => {
      published.push((e as CustomEvent<WorldLabDetail>).detail);
    });

    const navigate = vi.fn();
    const app = {
      spec: {
        name: 'solace-band',
        ends: 'caps',
        radiusM: 8_000,
        widthM: 50_000,
        gravityG: 0.7,
        spinMps: 234.3,
        rotationS: 214.5,
      },
      flags: ['world-lab', 'oneill-cylinder'],
      started: Promise.resolve(true),
      onRingChange: () => () => {
        throw new Error('ring unsub error');
      },
    } as unknown as App;

    const detach = attachWorldLab(app, { navigate });
    await app.started;
    await Promise.resolve();

    expect(published).toHaveLength(1);
    expect(published[0]?.active).toBe(true);
    expect(published[0]?.generators?.map((g) => g.id)).toContain('karst-towers-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('braided-delta-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('fist-of-god-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('mesa-buttes-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('basalt-columns-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('salt-flats-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('cloud-forest-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('badlands-hoodoos-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('glacial-lagoons-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('sea-stacks-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('limestone-cenotes-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('mangrove-deltas-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('obsidian-steppes-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('bioluminescent-fjords-v1');
    expect(published[0]?.generators?.map((g) => g.id)).toContain('redwood-calderas-v1');
    expect(published[0]?.generators?.length).toBe(listWorldGenerators().length);
    expect(published[0]?.generators?.length).toBeGreaterThanOrEqual(26);
    expect(resolveLiveWorldLabGenerators().map((g) => g.id)).toEqual(
      expect.arrayContaining(listWorldGenerators().map((g) => g.id)),
    );
    const liveIds = new Set(listWorldGenerators().map((g) => g.id));
    const showcaseGens = new Set(WORLD_LAB_SHOWCASE_CARDS.map((c) => c.generator));
    expect(showcaseGens.size).toBeGreaterThanOrEqual(26);
    for (const genId of showcaseGens) {
      expect(liveIds.has(genId)).toBe(true);
    }
    for (const added of [
      'ring-v1',
      'archipelago-v1',
      'salt-flats-v1',
      'cloud-forest-v1',
      'badlands-hoodoos-v1',
      'glacial-lagoons-v1',
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
      'bioluminescent-fjords-v1',
      'redwood-calderas-v1',
    ]) {
      expect(showcaseGens.has(added)).toBe(true);
    }
    expect(published[0]?.specPhysics).toEqual({
      ends: 'caps',
      radiusM: 8_000,
      widthM: 50_000,
      gravityG: 0.7,
      spinMps: 234.3,
      rotationS: 214.5,
    });
    expect(published[0]?.selection).toEqual({
      preset: 'rama',
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    });

    // Late UI mount replay via WORLD_LAB_READY_EVENT.
    docTarget.dispatchEvent(new CustomEvent(WORLD_LAB_READY_EVENT));
    expect(published).toHaveLength(2);

    // Unsafe external and protocol-relative URLs are rejected; valid relative path navigates cleanly.
    docTarget.dispatchEvent(
      new CustomEvent(WORLD_LAB_APPLY_EVENT, {
        detail: { url: 'https://evil.example/r/x' },
      }),
    );
    docTarget.dispatchEvent(
      new CustomEvent(WORLD_LAB_APPLY_EVENT, {
        detail: { url: '//evil.example/r/x' },
      }),
    );
    expect(navigate).not.toHaveBeenCalled();

    docTarget.dispatchEvent(
      new CustomEvent(WORLD_LAB_APPLY_EVENT, {
        detail: {
          selection: {
            preset: 'island-three',
            ends: 'caps',
            bands: 1,
            generator: 'oneill-habitat-v1',
          },
          url: '/w/solace-band?ends=caps&bands=1&gen=oneill-habitat-v1&radius=3200&width=32000&flags=world-lab%2Coneill-cylinder',
        },
      }),
    );
    expect(navigate).toHaveBeenCalledWith(
      '/w/solace-band?ends=caps&bands=1&gen=oneill-habitat-v1&radius=3200&width=32000&flags=world-lab%2Coneill-cylinder',
    );

    // Teardown survives throwing onRingChange disposer and deactivates panel.
    expect(() => detach()).not.toThrow();
    expect(published.at(-1)?.active).toBe(false);
  });
});
