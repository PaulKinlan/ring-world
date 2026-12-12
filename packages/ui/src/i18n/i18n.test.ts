// Unit, resolution, interpolation, async race-cancellation, and microbenchmark tests
// for `ui-i18n-core` (#5245, docs/tasks/ui-i18n-core.md, design 63).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { formatModifierKey } from '../key-labels.ts';
import { EN_MESSAGES } from './en.ts';
import {
  getActiveLocale,
  isSupportedLocale,
  LOCALE_LABELS,
  localeDirection,
  type MessageKey,
  onLocaleChange,
  type PartialMessageCatalog,
  registerLocaleLoader,
  registerLocaleMessages,
  resetI18nForTests,
  resolveSupportedLocale,
  SUPPORTED_LOCALES,
  setActiveLocale,
  t,
  tForLocale,
} from './index.ts';

afterEach(() => {
  resetI18nForTests();
});

describe('ui-i18n-core (#5245)', () => {
  it('resolves BCP-47 exact tags, primary subtags, auto lists, and unknown fallbacks to en', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'es', 'fr', 'de', 'ja']);
    expect(LOCALE_LABELS.ja).toBe('日本語');
    expect(isSupportedLocale('fr')).toBe(true);
    expect(isSupportedLocale('zh')).toBe(false);
    expect(localeDirection('en')).toBe('ltr');

    // Explicit preferences: exact + primary subtag + case/underscore normalization.
    expect(resolveSupportedLocale('fr')).toBe('fr');
    expect(resolveSupportedLocale('fr-CA' as unknown as 'auto')).toBe('fr');
    expect(resolveSupportedLocale('ES_419' as unknown as 'auto')).toBe('es');
    expect(resolveSupportedLocale('de-AT' as unknown as 'auto')).toBe('de');
    expect(resolveSupportedLocale('ja-JP' as unknown as 'auto')).toBe('ja');
    expect(resolveSupportedLocale('zh-TW' as unknown as 'auto')).toBe('en');

    // Auto preference walks navigatorLanguages in priority order.
    expect(resolveSupportedLocale('auto', ['fr-CA', 'en-US'])).toBe('fr');
    expect(resolveSupportedLocale('auto', ['zh-TW', 'ko-KR', 'de-CH'])).toBe('de');
    expect(resolveSupportedLocale('auto', ['zh-TW', 'pt-BR'])).toBe('en');
    expect(resolveSupportedLocale('auto', [])).toBe('en');
  });

  it('performs safe single-pass {var} interpolation and composes with formatModifierKey', () => {
    const macAlt = formatModifierKey('Alt', {
      nav: { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' },
    });
    expect(t('hud.holdModifierToPeek', { key: macAlt })).toBe('Hold Option (⌥) to peek');
    expect(t('controls.noMatches', { query: 'boost' })).toBe('No controls match "boost"');

    // Missing variables leave the token intact; values containing `{other}` are not re-expanded.
    expect(t('hud.holdModifierToPeek', {})).toBe('Hold {key} to peek');
    expect(t('hud.holdModifierToPeek', { key: '{unexpanded}' })).toBe('Hold {unexpanded} to peek');

    // Missing/unknown keys fall back cleanly and never throw.
    expect(t('nonexistent.key' as MessageKey)).toBe('nonexistent.key');
    expect(t('nonexistent.key' as MessageKey, { x: 1 })).toBe('nonexistent.key');

    // Partial locale pack falls back per-key to EN_MESSAGES.
    registerLocaleMessages('fr', { 'options.title': 'Paramètres' });
    expect(tForLocale('fr', 'options.title')).toBe('Paramètres');
    expect(tForLocale('fr', 'help.title')).toBe(EN_MESSAGES['help.title']);
  });

  it('notifies onLocaleChange listeners cleanly, supports unsubscribe, and isolates throws', async () => {
    registerLocaleMessages('de', { 'options.title': 'Optionen' });
    const seenA: string[] = [];
    const seenB: string[] = [];

    const unsubThrow = onLocaleChange(() => {
      throw new Error('listener boom');
    });
    const unsubA = onLocaleChange((loc) => {
      seenA.push(loc);
      if (loc === 'de') unsubA(); // unsubscribe during dispatch must not break remaining listeners
    });
    const unsubB = onLocaleChange((loc) => {
      seenB.push(loc);
    });

    await setActiveLocale('de');
    expect(getActiveLocale()).toBe('de');
    expect(t('options.title')).toBe('Optionen');
    expect(seenA).toEqual(['de']);
    expect(seenB).toEqual(['de']);

    await setActiveLocale('en');
    expect(getActiveLocale()).toBe('en');
    expect(t('options.title')).toBe('Options');
    expect(seenA).toEqual(['de']); // unsubscribed
    expect(seenB).toEqual(['de', 'en']);

    // Idempotent unsubscribe.
    unsubA();
    unsubB();
    unsubThrow();
  });

  it('cancels stale async setActiveLocale races so the latest request always wins', async () => {
    let resolveSlowFr!: (pack: { default: PartialMessageCatalog }) => void;
    let resolveFastJa!: (pack: PartialMessageCatalog) => void;

    registerLocaleLoader(
      'fr',
      () =>
        new Promise((resolve) => {
          resolveSlowFr = resolve;
        }),
    );
    registerLocaleLoader(
      'ja',
      () =>
        new Promise((resolve) => {
          resolveFastJa = resolve;
        }),
    );

    const events: string[] = [];
    const unsub = onLocaleChange((loc) => events.push(loc));

    const pFr = setActiveLocale('fr');
    const pJa = setActiveLocale('ja');

    // Resolve the newer 'ja' first, then the older slow 'fr' later.
    resolveFastJa({ 'options.title': '設定' });
    await pJa;
    expect(getActiveLocale()).toBe('ja');
    expect(t('options.title')).toBe('設定');

    resolveSlowFr({ default: { 'options.title': 'Paramètres' } });
    await pFr;

    // Latest call ('ja') must remain active; stale 'fr' must not overwrite or fire listeners.
    expect(getActiveLocale()).toBe('ja');
    expect(t('options.title')).toBe('設定');
    expect(events).toEqual(['ja']);
    unsub();
  });

  it('recovers cleanly when a dynamic locale loader rejects', async () => {
    registerLocaleLoader('es', async () => {
      throw new Error('network failure');
    });
    await setActiveLocale('es');
    expect(getActiveLocale()).toBe('es');
    // Falls back gracefully to English without throwing.
    expect(t('options.title')).toBe(EN_MESSAGES['options.title']);
  });

  it('keeps t() lookup well under 0.001 ms/call in Node', async () => {
    const BATCH = 20_000;
    let acc = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          acc += t('options.title').length;
          acc += t('hud.holdModifierToPeek', { key: 'Alt' }).length;
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 2 },
    );
    // 2 calls per iteration -> total calls = BATCH * 2
    const msPerCall = m.ms / (BATCH * 2);
    const normMsPerCall = m.normalisedMs / (BATCH * 2);
    console.log(
      `i18n t() (${BATCH * 2} calls): best=${(msPerCall * 1000).toFixed(3)} µs/call (${(normMsPerCall * 1000).toFixed(3)} µs/call norm, runner ${m.runnerFactor.toFixed(2)})`,
    );
    expect(acc).toBeGreaterThan(0);
    // Real budget: < 0.001 ms/call (1 µs). Shared CI ceiling: 10x = 0.01 ms/call (AGENTS.md rule 9).
    expect(normMsPerCall).toBeLessThan(0.01);
  });
});
