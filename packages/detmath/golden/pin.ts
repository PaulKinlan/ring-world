// Pins the current implementation's output into golden/vectors.json (`out` fields).
// Run with `pnpm golden:update` after a deliberate change to generator maths, and say
// why in the pull request: changing these bits changes every world (plan section 3).
import { readFileSync, writeFileSync } from 'node:fs';
import { FUNCTIONS, fromHex, type GoldenRow, toHex } from '../src/testing/table.ts';

const path = new URL('./vectors.json', import.meta.url);
const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, GoldenRow[]>;
const lines: string[] = ['{'];
const names = Object.keys(data);
let changed = 0;
names.forEach((name, i) => {
  const fn = FUNCTIONS[name];
  if (!fn) throw new Error(`no function for golden set ${name}`);
  const rows = data[name] as GoldenRow[];
  lines.push(`  "${name}": [`);
  rows.forEach((row, j) => {
    const out = toHex(fn(...row.in.map(fromHex)));
    if (row.out !== out) changed++;
    const next: GoldenRow = { in: row.in, ...(row.ref ? { ref: row.ref } : {}), out };
    const json = JSON.stringify(next).replace(/":/g, '": ').replace(/,"/g, ', "');
    lines.push(`    ${json}${j < rows.length - 1 ? ',' : ''}`);
  });
  lines.push(`  ]${i < names.length - 1 ? ',' : ''}`);
});
lines.push('}', '');
writeFileSync(path, lines.join('\n'));
console.log(`pinned ${names.length} sets; ${changed} outputs changed`);
