// `pnpm new:package <name> --layer N [--group packages|apps|tools] [--purpose "..."]`
import { resolve } from 'node:path';
import { newPackage, parseNewPackageArgs } from './new-package.ts';

try {
  const parsed = parseNewPackageArgs(process.argv.slice(2));
  const dir = newPackage({
    root: resolve(import.meta.dirname, '../../..'),
    ...parsed,
  });
  console.log(
    `created ${dir}\nnext: add dependencies to its package.json in a dependency PR, then pnpm install`,
  );
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
