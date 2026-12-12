// Public barrel for packages/ui/src/i18n (#5245, design 63).
export { EN_MESSAGES } from './en.ts';
export {
  getActiveLocale,
  interpolateMessage,
  isSupportedLocale,
  localeDirection,
  onLocaleChange,
  registerLocaleLoader,
  registerLocaleMessages,
  resetI18nForTests,
  resolveSupportedLocale,
  setActiveLocale,
  t,
  tForLocale,
} from './runtime.ts';
export {
  LOCALE_LABELS,
  type LocaleChangeListener,
  type LocaleDirection,
  type LocaleLoader,
  type LocaleLoaderResult,
  type LocalePreference,
  type MessageCatalog,
  type MessageKey,
  type MessageVars,
  type PartialMessageCatalog,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from './types.ts';
