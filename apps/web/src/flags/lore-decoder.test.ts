// Tests for lazy `?flags=lore-decoder` registration & render port handoff (#1353, #1801).
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import loreDecoderFlag, { LORE_DECODER_FLAG } from './lore-decoder.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-reach').spec): App {
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [LORE_DECODER_FLAG] },
    flags: [LORE_DECODER_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    }),
  } as unknown as App;
}

describe('flags/lore-decoder (#1353)', () => {
  it('registers the canonical lore-decoder feature flag metadata', () => {
    expect(LORE_DECODER_FLAG).toBe('lore-decoder');
    expect(loreDecoderFlag.name).toBe('lore-decoder');
    expect(loreDecoderFlag.task).toBe('web-lore-decoder-flag');
    expect(loreDecoderFlag.turnsOn).toMatch(/script|lore/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = loreDecoderFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and stops cleanly before or after dynamic import resolves', async () => {
    const cleanupImmediate = loreDecoderFlag.apply?.(fakeApp());
    expect(typeof cleanupImmediate).toBe('function');
    cleanupImmediate?.();

    const cleanup = loreDecoderFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await import('../lore-decoder/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    cleanup?.();
    cleanup?.();
  });

  it('transfers a private render MessagePort in configure() and cleans up cleanly', async () => {
    const posted: Array<{ msg: unknown; transfers: unknown }> = [];
    const boot = {
      workers: (kind: string) =>
        ({
          postMessage: (msg: unknown, transfers: unknown) => {
            if (kind === 'render') posted.push({ msg, transfers });
          },
        }) as unknown as Worker,
    } as unknown as AppOptions;

    const offConfigure = configureDeclarativeBoot(loreDecoderFlag, boot);
    const renderWorker = boot.workers?.('render', 0);
    expect(renderWorker).toBeDefined();
    boot.workers?.('sim', 0);
    expect(posted).toHaveLength(1);
    expect(
      (posted[0]?.msg as Record<string, unknown> | undefined)?.__arcwardLoreInscriptionsPort,
    ).toBe(true);

    const stop = loreDecoderFlag.apply?.(fakeApp());
    expect(typeof stop).toBe('function');
    await import('../lore-decoder/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    stop?.();
    offConfigure?.();
  });
});
