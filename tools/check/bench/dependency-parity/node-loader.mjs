// Zero-dependency Node module.registerHooks loader mapping `vitest` and optional Vite-only transforms (#6502).
import { globSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SHIM_URL = new URL('./compat-shim.mjs', import.meta.url).href;
const ENABLE_TRANSFORMS = process.env.ARCWARD_NODE_PARITY_RAW === '1';

function expandEagerJsonGlob(filePath, sourceText) {
  if (!sourceText.includes('import.meta.glob')) return sourceText;
  const baseDir = dirname(filePath);
  return sourceText.replace(
    /import\.meta\.glob\(\s*['"]([^'"]+\.json)['"]\s*,\s*\{[^}]*\beager\s*:\s*true[^}]*\}\s*\)/g,
    (_full, pattern) => {
      const matches = globSync(pattern, { cwd: baseDir }).sort();
      const entries = matches.map((relMatch) => {
        const abs = resolve(baseDir, relMatch);
        const key = `./${relative(baseDir, abs).replaceAll('\\', '/')}`;
        const parsed = JSON.parse(readFileSync(abs, 'utf8'));
        return `${JSON.stringify(key)}: ${JSON.stringify(parsed)}`;
      });
      return `({ ${entries.join(', ')} })`;
    },
  );
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'vitest') {
      return { shortCircuit: true, url: SHIM_URL };
    }
    if (ENABLE_TRANSFORMS && specifier.endsWith('?raw') && context.parentURL) {
      const cleanSpec = specifier.slice(0, -4);
      const targetPath = fileURLToPath(new URL(cleanSpec, context.parentURL));
      return {
        shortCircuit: true,
        url: `${pathToFileURL(targetPath).href}?arcward-raw=1`,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (ENABLE_TRANSFORMS && url.endsWith('?arcward-raw=1')) {
      const filePath = fileURLToPath(url.slice(0, -'?arcward-raw=1'.length));
      const text = readFileSync(filePath, 'utf8');
      return {
        shortCircuit: true,
        format: 'module',
        source: `export default ${JSON.stringify(text)};\n`,
      };
    }
    const res = nextLoad(url, context);
    if (
      ENABLE_TRANSFORMS &&
      url.startsWith('file://') &&
      typeof res.source === 'string' &&
      res.source.includes('import.meta.glob')
    ) {
      const filePath = fileURLToPath(url);
      return { ...res, source: expandEagerJsonGlob(filePath, res.source) };
    }
    if (ENABLE_TRANSFORMS && url.startsWith('file://') && res.source instanceof Uint8Array) {
      const text = Buffer.from(res.source).toString('utf8');
      if (text.includes('import.meta.glob')) {
        const filePath = fileURLToPath(url);
        return { ...res, source: expandEagerJsonGlob(filePath, text) };
      }
    }
    return res;
  },
});
