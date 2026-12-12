// Lazy ESM dynamic-import locale pack registrations (design 63, #5249).
// Uses dynamic `import()` exclusively so Vite splits `es`, `fr`, `de`, and `ja` into separate
// async chunks with 0 bytes added to the bare-`/` English startup entry bundle.
import { registerLocaleLoader } from '../runtime.ts';

/** Registers the built-in lazy dynamic-import loaders for `es`, `fr`, `de`, and `ja`. */
export function registerDefaultLocaleLoaders(): void {
  registerLocaleLoader('es', () => import('./es.ts'));
  registerLocaleLoader('fr', () => import('./fr.ts'));
  registerLocaleLoader('de', () => import('./de.ts'));
  registerLocaleLoader('ja', () => import('./ja.ts'));
}
