// Key-completeness, placeholder-parity, length-bound, pseudo-locale, and dynamic-loader tests
// for `ui-i18n-locales` (#5249, docs/tasks/ui-i18n-locales.md, design 63).
import { afterEach, describe, expect, it } from 'vitest';
import { formatDuration, formatLength, formatScale } from '../../format.ts';
import {
  EN_MESSAGES,
  getActiveLocale,
  type MessageCatalog,
  type MessageKey,
  resetI18nForTests,
  SUPPORTED_LOCALES,
  type SupportedLocale,
  setActiveLocale,
  t,
} from '../index.ts';
import { DE_MESSAGES } from './de.ts';
import { ES_MESSAGES } from './es.ts';
import { FR_MESSAGES } from './fr.ts';
import { JA_MESSAGES } from './ja.ts';
import { buildPseudoLocaleCatalog, pseudoLocalize } from './pseudo.ts';
import { registerDefaultLocaleLoaders } from './register.ts';

const PACKS: Readonly<Record<Exclude<SupportedLocale, 'en'>, MessageCatalog>> = {
  es: ES_MESSAGES,
  fr: FR_MESSAGES,
  de: DE_MESSAGES,
  ja: JA_MESSAGES,
};

function extractPlaceholders(s: string): string[] {
  const vars: string[] = [];
  let open = s.indexOf('{');
  while (open !== -1) {
    const close = s.indexOf('}', open + 1);
    if (close === -1) break;
    const token = s.slice(open + 1, close);
    if (token.length > 0) vars.push(token);
    open = s.indexOf('{', close + 1);
  }
  return vars.sort();
}

afterEach(() => {
  resetI18nForTests();
});

describe('ui-i18n-locales parity & dynamic loading (#5249)', () => {
  const enKeys = (Object.keys(EN_MESSAGES) as MessageKey[]).sort();
  const nonEnglishLocales = SUPPORTED_LOCALES.filter(
    (loc): loc is Exclude<SupportedLocale, 'en'> => loc !== 'en',
  );

  it('covers every non-English locale in SUPPORTED_LOCALES with exact key & placeholder parity', () => {
    expect(Object.keys(PACKS).sort()).toEqual([...nonEnglishLocales].sort());

    for (const loc of nonEnglishLocales) {
      const pack = PACKS[loc];
      const keys = Object.keys(pack).sort();
      expect(keys, `${loc}: key set must match EN_MESSAGES exactly`).toEqual(enKeys);

      for (const key of enKeys) {
        const enVal = EN_MESSAGES[key];
        const val = pack[key];
        expect(typeof val, `${loc}.${key} must be a string`).toBe('string');
        expect(val.trim().length, `${loc}.${key} must be non-empty`).toBeGreaterThan(0);

        const enVars = extractPlaceholders(enVal);
        const locVars = extractPlaceholders(val);
        expect(locVars, `${loc}.${key} placeholders must match EN`).toEqual(enVars);

        // Keep compact HUD pill labels short enough for 390x844 mobile and 1440x900 desktop.
        if (key.startsWith('hud.') && enVars.length === 0) {
          expect(
            val.length,
            `${loc}.${key} ("${val}") exceeds compact HUD bound`,
          ).toBeLessThanOrEqual(24);
        }
        // Guard against runaway translation expansion (> 3x + 12 chars).
        expect(val.length, `${loc}.${key} length out of bounds`).toBeLessThanOrEqual(
          Math.max(24, Math.ceil(enVal.length * 3) + 12),
        );
      }
    }
  });

  it('pseudoLocalize expands strings ~1.35x with accented glyphs while preserving {var} tokens', () => {
    const sample = pseudoLocalize('Hold {key} to peek');
    expect(sample).toContain('{key}');
    expect(sample.length).toBeGreaterThanOrEqual(Math.round('Hold {key} to peek'.length * 1.25));
    expect(sample).not.toBe('Hold {key} to peek');

    const pseudoCatalog = buildPseudoLocaleCatalog();
    expect(Object.keys(pseudoCatalog).sort()).toEqual(enKeys);
    for (const key of enKeys) {
      expect(extractPlaceholders(pseudoCatalog[key])).toEqual(
        extractPlaceholders(EN_MESSAGES[key]),
      );
    }
  });

  it('registerDefaultLocaleLoaders lazily loads es, fr, de, and ja packs on demand', async () => {
    registerDefaultLocaleLoaders();

    await setActiveLocale('es');
    expect(getActiveLocale()).toBe('es');
    expect(t('options.title')).toBe(ES_MESSAGES['options.title']);
    expect(formatScale(0)).toBe(ES_MESSAGES['scale.paused']);

    await setActiveLocale('fr');
    expect(getActiveLocale()).toBe('fr');
    expect(t('options.title')).toBe(FR_MESSAGES['options.title']);
    expect(t('hud.holdModifierToPeek', { key: 'Option (⌥)' })).toContain('Option (⌥)');

    await setActiveLocale('de');
    expect(getActiveLocale()).toBe('de');
    expect(t('options.title')).toBe(DE_MESSAGES['options.title']);
    expect(formatLength(9.53e10)).toBe(`95,3 ${DE_MESSAGES['unit.millionKm']}`);
    expect(formatDuration(7.5 * 86400)).toBe(`7,5 ${DE_MESSAGES['unit.days']}`);

    await setActiveLocale('ja');
    expect(getActiveLocale()).toBe('ja');
    expect(t('options.title')).toBe(JA_MESSAGES['options.title']);
    expect(formatScale(0)).toBe(JA_MESSAGES['scale.paused']);
  });
});
