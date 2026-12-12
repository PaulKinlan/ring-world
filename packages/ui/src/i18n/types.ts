// Core i18n types (design 63, docs/tasks/ui-i18n-core.md, #5245).
import type { EN_MESSAGES } from './en.ts';

/** Supported UI locales in v1 (design 63). */
export const SUPPORTED_LOCALES = ['en', 'es', 'fr', 'de', 'ja'] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type LocalePreference = 'auto' | SupportedLocale;
export type LocaleDirection = 'ltr' | 'rtl';

export type MessageKey = keyof typeof EN_MESSAGES;
export type MessageVars = Readonly<Record<string, string | number>>;
export type MessageCatalog = Readonly<Record<MessageKey, string>>;
export type PartialMessageCatalog = Readonly<Partial<Record<MessageKey, string>>>;

export type LocaleLoaderResult =
  | PartialMessageCatalog
  | { readonly default: PartialMessageCatalog };

export type LocaleLoader = () => Promise<LocaleLoaderResult>;
export type LocaleChangeListener = (locale: SupportedLocale) => void;

/** Autonyms for each supported locale (used by language pickers). */
export const LOCALE_LABELS: Readonly<Record<SupportedLocale, string>> = Object.freeze({
  en: 'English',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  ja: '日本語',
});
