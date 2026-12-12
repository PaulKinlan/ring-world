// Public exports for packages/ui/src/i18n/locales (#5249, design 63).
// Re-exports only the lazy loader registrar and pseudo-locale test helpers so static imports
// of `@arcward/ui` never pull non-English locale packs into the English entry chunk.
export { buildPseudoLocaleCatalog, pseudoLocalize } from './pseudo.ts';
export { registerDefaultLocaleLoaders } from './register.ts';
