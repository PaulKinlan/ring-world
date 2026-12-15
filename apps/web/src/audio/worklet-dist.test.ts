// Source-level guard ensuring every `@arcward/audio` worklet loader resolves its
// AudioWorklet script via Vite's `?worker&url` pipeline (#4780), never via raw
// `new URL('./...ts', import.meta.url)` which causes Vite `build` to emit uncompiled `.ts`
// or inline `data:video/mp2t` URIs under `X-Content-Type-Options: nosniff`.
import { describe, expect, it } from 'vitest';

const WORKLET_URL_RE = /['"]\.\/(?:worklet|worklet\/wind)\.ts\?worker&url['"]/;
const RAW_NEW_URL_RE = /new\s+URL\(\s*['"][^'"]*worklet[^'"]*\.ts['"]\s*,\s*import\.meta\.url\s*\)/;

describe('AudioWorklet loader ?worker&url invariant (#4780)', () => {
  it('routes every packages/audio worklet loader through Vite ?worker&url instead of raw new URL()', () => {
    const loaderSources: Record<string, string> = {
      ...import.meta.glob<string>('../../../../packages/audio/src/start.ts', {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
      ...import.meta.glob<string>('../../../../packages/audio/src/*/start.ts', {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
      ...import.meta.glob<string>('../../../../packages/audio/src/*/player.ts', {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
    };

    const addModuleLoaders = Object.entries(loaderSources).filter(([, src]) =>
      src.includes('addTrustedAudioWorkletModule('),
    );
    expect(addModuleLoaders.length).toBe(36);

    const violations: string[] = [];
    for (const [file, src] of Object.entries(loaderSources)) {
      if (src.includes('audioWorklet.addModule(')) {
        violations.push(
          `${file}: calls raw audioWorklet.addModule() instead of addTrustedAudioWorkletModule()`,
        );
      }
    }
    for (const [file, src] of addModuleLoaders) {
      if (RAW_NEW_URL_RE.test(src)) {
        violations.push(`${file}: uses raw new URL(..., import.meta.url) for worklet`);
      }
      if (!WORKLET_URL_RE.test(src)) {
        violations.push(`${file}: missing Vite ?worker&url worklet import`);
      }
    }

    expect(violations).toEqual([]);
  });
});
