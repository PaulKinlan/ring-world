// `node tools/check/src/exports-cli.ts [--check] [--write] [--diff] [--mode auto|public|sort] [--pkg packages/sim] [--json]`
// Generates zero-conflict `public.ts` barrels or sorts/validates package `src/index.ts` exports (#1495).
import { resolve } from 'node:path';
import {
  analyzePackageBarrel,
  checkExports,
  type ExportGenMode,
  syncWorkspaceExports,
} from './exports.ts';
import { readWorkspace } from './workspace.ts';

function flagValue(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx < 0) return undefined;
  const val = argv[idx + 1];
  return val && !val.startsWith('--') ? val : undefined;
}

const argv = process.argv.slice(2);
const root = resolve(import.meta.dirname, '../../..');
const write = argv.includes('--write');
const diff = argv.includes('--diff');
const asJson = argv.includes('--json');
const pkgFilter = flagValue(argv, '--pkg');
const rawMode = flagValue(argv, '--mode') ?? 'auto';

if (rawMode !== 'auto' && rawMode !== 'public' && rawMode !== 'sort') {
  console.error(`Unsupported --mode "${rawMode}" (expected auto | public | sort).`);
  process.exit(1);
}
const mode: ExportGenMode = rawMode;

if (write || diff) {
  const results = syncWorkspaceExports({ root, pkgFilter, mode, write });
  const errors = results.flatMap((r) => r.errors.map((e) => `${r.pkgDir}/src/index.ts: ${e}`));
  if (asJson) {
    console.log(
      JSON.stringify(
        results.map(({ content: _content, ...rest }) => rest),
        null,
        2,
      ),
    );
  } else {
    for (const r of results) {
      const state =
        r.errors.length > 0 ? 'error' : r.changed ? (write ? 'updated' : 'would-update') : 'clean';
      console.log(`${r.pkgDir} [${r.modeUsed}]: ${state}`);
      for (const e of r.errors) console.error(`  ${e}`);
    }
  }
  if (errors.length > 0 || (diff && results.some((r) => r.changed))) {
    process.exit(1);
  }
  process.exit(0);
}

const pkgs = readWorkspace(root).filter((p) => {
  if (!p.dir.startsWith('packages/')) return false;
  if (!pkgFilter) return true;
  return p.dir === pkgFilter || p.name === pkgFilter;
});

const analyses = pkgs
  .map((p) => analyzePackageBarrel(root, p.name, p.dir))
  .filter((a): a is NonNullable<typeof a> => a !== null);

const errors = checkExports(root).filter((e) =>
  pkgFilter
    ? e.startsWith(`${pkgFilter}/`) || analyses.some((a) => e.startsWith(`${a.pkgDir}/`))
    : true,
);

if (asJson) {
  console.log(JSON.stringify({ analyses, errors }, null, 2));
} else {
  const optedIn = analyses.filter((a) => a.hasGeneratedMarker).length;
  console.log(
    `Checked ${analyses.length} package barrel(s) (${optedIn} opted into @generated public.ts discovery).`,
  );
  if (errors.length > 0) {
    for (const e of errors) console.error(`  ${e}`);
  }
}

if (errors.length > 0) process.exit(1);
