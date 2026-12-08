// `pnpm new:package <name> --layer N [--group packages|apps|tools] [--purpose "..."]`
import { resolve } from 'node:path';
import { newPackage } from './new-package.ts';

const args = process.argv.slice(2);
const flag = (f: string) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};
const name = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const layer = Number(flag('--layer'));
if (!name || Number.isNaN(layer)) {
  console.error(
    'usage: pnpm new:package <name> --layer N [--group packages|apps|tools] [--purpose "..."]',
  );
  process.exit(2);
}
const group = (flag('--group') ?? 'packages') as 'packages' | 'apps' | 'tools';
const dir = newPackage({
  root: resolve(import.meta.dirname, '../../..'),
  name,
  layer,
  group,
  purpose: flag('--purpose'),
});
console.log(
  `created ${dir}\nnext: add dependencies to its package.json in a dependency PR, then pnpm install`,
);
