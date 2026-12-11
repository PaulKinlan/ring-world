// Mocked unit tests for lazy Chrome Built-in AI (`Summarizer`, `Translator`, `LanguageDetector`,
// `LanguageModel`) capability detection, wrappers, cleanup, and cold-boot zero-import isolation (#4801).
import { describe, expect, it, vi } from 'vitest';
import {
  detectBuiltinAiCapabilities,
  hasBuiltinAiApis,
  normalizeBuiltinAiAvailability,
} from './capabilities.ts';
import { createFlightCopilot, parseFlightCopilotResponse } from './copilot.ts';
import { formatExpeditionDigestInput, summarizeExpedition } from './summarizer.ts';
import { detectTextLanguage, isValidBcp47Tag, translateFieldText } from './translator.ts';
import type { BuiltinAiEnvironment } from './types.ts';

describe('Chrome Built-in AI lazy progressive foundation (#4801)', () => {
  it('stays completely unavailable and hidden cleanly when browser Built-in AI globals are absent', async () => {
    const emptyEnv: BuiltinAiEnvironment = {};
    expect(hasBuiltinAiApis(emptyEnv)).toBe(false);
    expect(await detectBuiltinAiCapabilities({ env: emptyEnv })).toEqual({
      supported: false,
      anyUsable: false,
      summarizer: 'unavailable',
      translator: 'unavailable',
      languageDetector: 'unavailable',
      languageModel: 'unavailable',
    });

    expect(await summarizeExpedition('Landed near coastal cove.', { env: emptyEnv })).toEqual({
      ok: false,
      reason: 'unavailable',
      availability: 'unavailable',
    });
    expect(
      await translateFieldText('Sunlit terraced basin.', {
        sourceLanguage: 'en',
        targetLanguage: 'fr',
        env: emptyEnv,
      }),
    ).toEqual({
      ok: false,
      reason: 'unavailable',
      availability: 'unavailable',
    });
  });

  it('normalizes legacy and modern availability strings cleanly and isolates throwing probes', async () => {
    expect(normalizeBuiltinAiAvailability('readily')).toBe('available');
    expect(normalizeBuiltinAiAvailability('available')).toBe('available');
    expect(normalizeBuiltinAiAvailability('after-download')).toBe('downloadable');
    expect(normalizeBuiltinAiAvailability('downloadable')).toBe('downloadable');
    expect(normalizeBuiltinAiAvailability('downloading')).toBe('downloading');
    expect(normalizeBuiltinAiAvailability('no')).toBe('unavailable');
    expect(normalizeBuiltinAiAvailability('unavailable')).toBe('unavailable');
    expect(normalizeBuiltinAiAvailability(null)).toBe('unavailable');

    const env: BuiltinAiEnvironment = {
      Summarizer: {
        availability: async () => 'readily',
        create: vi.fn(),
      },
      Translator: {
        availability: async () => {
          throw new Error('translator disabled');
        },
        create: vi.fn(),
      },
      LanguageDetector: {
        availability: async () => 'after-download',
        create: vi.fn(),
      },
      LanguageModel: {
        availability: async () => 'downloading',
        create: vi.fn(),
      },
    };

    expect(hasBuiltinAiApis(env)).toBe(true);
    expect(await detectBuiltinAiCapabilities({ env })).toEqual({
      supported: true,
      anyUsable: true,
      summarizer: 'available',
      translator: 'unavailable',
      languageDetector: 'downloadable',
      languageModel: 'downloading',
    });
  });

  it('formats Expedition Journal entries, summarizes via Summarizer with progress, and always calls destroy()', async () => {
    const digest = formatExpeditionDigestInput([
      {
        title: 'First Rim Vista',
        ring: 'amber-hollow',
        biome: 'Alpine',
        altitudeM: 420.4,
        detail: 'Discovered\u0007 sun-bleached ridge.',
      },
    ]);
    expect(digest).toContain('First Rim Vista');
    expect(digest).toContain('Alt: 420m');
    expect(digest).not.toContain('\u0007');

    const destroyMock = vi.fn();
    const summarizeMock = vi.fn(async () => 'Explored amber-hollow alpine ridge at 420m.');
    const env: BuiltinAiEnvironment = {
      Summarizer: {
        availability: async () => 'downloadable',
        create: vi.fn(async (opts) => {
          opts?.monitor?.({
            addEventListener(
              type: 'downloadprogress',
              cb: (ev: { readonly loaded?: number; readonly total?: number }) => void,
            ) {
              if (type === 'downloadprogress') cb({ loaded: 0.5, total: 1 });
            },
          });
          return {
            summarize: summarizeMock,
            destroy: destroyMock,
          };
        }),
      },
    };

    const progressEvents: Array<{ loaded: number; total: number }> = [];
    const res = await summarizeExpedition([{ title: 'Ridge Camp', detail: 'Clear horizon' }], {
      env,
      onDownloadProgress: (p) => progressEvents.push(p),
    });
    expect(res).toEqual({
      ok: true,
      summary: 'Explored amber-hollow alpine ridge at 420m.',
      availability: 'downloadable',
    });
    expect(progressEvents).toEqual([{ loaded: 0.5, total: 1 }]);
    expect(summarizeMock).toHaveBeenCalledTimes(1);
    expect(destroyMock).toHaveBeenCalledTimes(1);

    // Throwing session still cleans up via finally and does not throw outward.
    const errDestroy = vi.fn();
    const errEnv: BuiltinAiEnvironment = {
      Summarizer: {
        availability: async () => 'available',
        create: async () => ({
          summarize: async () => {
            throw new Error('inference boom');
          },
          destroy: errDestroy,
        }),
      },
    };
    const failed = await summarizeExpedition('Test', { env: errEnv });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.reason).toBe('error');
      expect(failed.error).toBe('inference boom');
    }
    expect(errDestroy).toHaveBeenCalledTimes(1);
  });

  it('auto-detects source language, short-circuits same-language translations, translates Field Guide text, and cleans up', async () => {
    expect(isValidBcp47Tag('en')).toBe(true);
    expect(isValidBcp47Tag('pt-BR')).toBe(true);
    expect(isValidBcp47Tag('bad tag!')).toBe(false);

    const detectorDestroy = vi.fn();
    const translatorDestroy = vi.fn();
    const translateMock = vi.fn(async () => 'Falaises côtières ensoleillées');
    const env: BuiltinAiEnvironment = {
      LanguageDetector: {
        availability: async () => 'available',
        create: async () => ({
          detect: async () => [{ detectedLanguage: 'en', confidence: 0.96 }],
          destroy: detectorDestroy,
        }),
      },
      Translator: {
        availability: async ({ sourceLanguage, targetLanguage }) =>
          sourceLanguage === 'en' && targetLanguage === 'fr' ? 'available' : 'unavailable',
        create: async () => ({
          translate: translateMock,
          destroy: translatorDestroy,
        }),
      },
    };

    const detected = await detectTextLanguage('Sunlit coastal cliffs', { env });
    expect(detected).toEqual({ detectedLanguage: 'en', confidence: 0.96 });
    expect(detectorDestroy).toHaveBeenCalledTimes(1);

    const translated = await translateFieldText('Sunlit coastal cliffs', {
      targetLanguage: 'fr',
      env,
    });
    expect(translated).toEqual({
      ok: true,
      translatedText: 'Falaises côtières ensoleillées',
      sourceLanguage: 'en',
      targetLanguage: 'fr',
      availability: 'available',
    });
    expect(detectorDestroy).toHaveBeenCalledTimes(2);
    expect(translatorDestroy).toHaveBeenCalledTimes(1);

    // Same base language avoids instantiating Translator altogether.
    const sameLang = await translateFieldText('Coastal cliffs', {
      sourceLanguage: 'en-US',
      targetLanguage: 'en-GB',
      env,
    });
    expect(sameLang).toEqual({
      ok: true,
      translatedText: 'Coastal cliffs',
      sourceLanguage: 'en-us',
      targetLanguage: 'en-gb',
      availability: 'available',
    });
    expect(translateMock).toHaveBeenCalledTimes(1);
  });

  it('parses bounded WebMCP flight copilot JSON commands, rejects invalid/polluted payloads, and disposes cleanly', async () => {
    expect(
      parseFlightCopilotResponse(
        '```json\n{"tool":"arcward_scout_for","args":{"goal":"ridge","radiusM":99999},"rationale":"Check ridge"}\n```',
      ),
    ).toEqual({
      tool: 'arcward_scout_for',
      args: { goal: 'ridge', radiusM: 15_000 },
      rationale: 'Check ridge',
    });

    expect(parseFlightCopilotResponse('{"tool":"arcward_unknown_tool","args":{}}')).toBeNull();
    expect(parseFlightCopilotResponse('{"__proto__":{"tool":"arcward_scout_for"}}')).toBeNull();

    const destroyMock = vi.fn();
    const promptMock = vi.fn(async () =>
      JSON.stringify({
        tool: 'arcward_move_to',
        args: { mode: 'glide', durationS: 12, h: 650 },
        rationale: 'Glide toward canyon overlook',
      }),
    );
    const env: BuiltinAiEnvironment = {
      LanguageModel: {
        availability: async () => 'available',
        create: async () => ({
          prompt: promptMock,
          destroy: destroyMock,
        }),
      },
    };

    const copilot = createFlightCopilot({ env });
    expect(await copilot.availability()).toBe('available');
    const plan = await copilot.planPrompt('Glide up to 650m canyon overlook');
    expect(plan).toEqual({
      ok: true,
      command: {
        tool: 'arcward_move_to',
        args: { mode: 'glide', durationS: 12, h: 650 },
        rationale: 'Glide toward canyon overlook',
      },
      availability: 'available',
    });

    copilot.dispose();
    expect(destroyMock).toHaveBeenCalledTimes(1);
    expect(await copilot.planPrompt('Another move')).toEqual({
      ok: false,
      reason: 'disposed',
      availability: 'unavailable',
    });
  });

  it('keeps apps/web/src/builtin-ai completely detached from cold-boot skeleton and default flags', () => {
    const bootSources: Record<string, string> = {
      ...import.meta.glob<string>(['../skeleton/*.ts', '!../skeleton/*.test.ts'], {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
      ...import.meta.glob<string>(['../flags/*.ts', '!../flags/*.test.ts'], {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
      ...import.meta.glob<string>('../app.ts', {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
    };

    const offenders = Object.entries(bootSources)
      .filter(([, src]) => src.includes('builtin-ai'))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });
});
