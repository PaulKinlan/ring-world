import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GALLERY_ENTRIES, PRESERVED_REFERENCE_VIEWS } from './manifest.ts';
import { runGallerySuite } from './runner.ts';
import type { GalleryCaptureMode, GallerySubset } from './types.ts';
import {
  formatCoverageTableMarkdown,
  selectGalleryEntries,
  validateGalleryManifest,
} from './validate.ts';

export const GALLERY_CLI_USAGE = `Usage: node tools/bench/src/gallery/cli.ts [options]

Options:
  --list                          Print curated worlds, tags, coverage table & preserved ref-* links
  --check                         Validate manifest uniqueness, coverage, and live world resolution (0 Chromium)
  --subset <pilot|quick|full>     Select subset (default: pilot; quick = 6 worlds; full = all 24 worlds)
  --id <id1,id2,...>              Run specific gallery entry IDs
  --tags <t1,t2,...>              Filter entries matching any listed tag
  --mode <software|hardware>      Select WebGPU tier & separate baselines/reports (default: software)
  --update                        Intentionally write/replace baseline PNGs (requires --reason)
  --reason <text>                 Required explanation when updating baselines with --update
  --allow-hardware-baseline       Allow --mode software --update when running on hardware GPU
  --out <dir>                     Override output directory (default: .logs/bench/gallery/<mode>)
  --baselines-dir <dir>           Override baselines directory
  --json                          Print machine-readable JSON output
  --help                          Show this help text`;

export interface ParsedGalleryCliArgs {
  readonly list: boolean;
  readonly check: boolean;
  readonly subset?: GallerySubset;
  readonly ids?: readonly string[];
  readonly tags?: readonly string[];
  readonly mode: GalleryCaptureMode;
  readonly update: boolean;
  readonly reason?: string;
  readonly allowHardwareForSoftware: boolean;
  readonly outDir?: string;
  readonly baselinesDir?: string;
  readonly json: boolean;
  readonly help: boolean;
}

function readArgValue(
  argv: readonly string[],
  i: number,
  flag: string,
): { value: string; nextIndex: number } {
  const inline = argv[i]?.indexOf('=') ?? -1;
  if (inline > 0) {
    return { value: (argv[i] as string).slice(inline + 1), nextIndex: i };
  }
  const next = argv[i + 1];
  if (next === undefined || next.startsWith('-')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value: next, nextIndex: i + 1 };
}

/** Parses CLI flags for the deterministic reference gallery tool. */
export function parseGalleryCliArgs(argv: readonly string[]): ParsedGalleryCliArgs {
  let list = false;
  let check = false;
  let subset: GallerySubset | undefined;
  let ids: readonly string[] | undefined;
  let tags: readonly string[] | undefined;
  let mode: GalleryCaptureMode = 'software';
  let update = false;
  let reason: string | undefined;
  let allowHardwareForSoftware = false;
  let outDir: string | undefined;
  let baselinesDir: string | undefined;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--list') list = true;
    else if (arg === '--check') check = true;
    else if (arg === '--update') update = true;
    else if (arg === '--allow-hardware-baseline') allowHardwareForSoftware = true;
    else if (arg === '--json') json = true;
    else if (arg === '--subset' || arg.startsWith('--subset=')) {
      const res = readArgValue(argv, i, '--subset');
      if (res.value !== 'pilot' && res.value !== 'quick' && res.value !== 'full') {
        throw new Error(`Invalid --subset "${res.value}": expected pilot, quick, or full`);
      }
      subset = res.value;
      i = res.nextIndex;
    } else if (arg === '--id' || arg.startsWith('--id=')) {
      const res = readArgValue(argv, i, '--id');
      ids = res.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      i = res.nextIndex;
    } else if (arg === '--tags' || arg.startsWith('--tags=')) {
      const res = readArgValue(argv, i, '--tags');
      tags = res.value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      i = res.nextIndex;
    } else if (arg === '--mode' || arg.startsWith('--mode=')) {
      const res = readArgValue(argv, i, '--mode');
      if (res.value !== 'software' && res.value !== 'hardware') {
        throw new Error(`Invalid --mode "${res.value}": expected software or hardware`);
      }
      mode = res.value;
      i = res.nextIndex;
    } else if (arg === '--reason' || arg.startsWith('--reason=')) {
      const res = readArgValue(argv, i, '--reason');
      reason = res.value;
      i = res.nextIndex;
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      const res = readArgValue(argv, i, '--out');
      outDir = res.value;
      i = res.nextIndex;
    } else if (arg === '--baselines-dir' || arg.startsWith('--baselines-dir=')) {
      const res = readArgValue(argv, i, '--baselines-dir');
      baselinesDir = res.value;
      i = res.nextIndex;
    } else {
      throw new Error(`Unknown flag "${arg}". Run with --help for usage.`);
    }
  }

  return {
    list,
    check,
    ...(subset ? { subset } : {}),
    ...(ids ? { ids } : {}),
    ...(tags ? { tags } : {}),
    mode,
    update,
    ...(reason ? { reason } : {}),
    allowHardwareForSoftware,
    ...(outDir ? { outDir } : {}),
    ...(baselinesDir ? { baselinesDir } : {}),
    json,
    help,
  };
}

async function runMain(): Promise<void> {
  const args = parseGalleryCliArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${GALLERY_CLI_USAGE}\n`);
    return;
  }

  if (args.check) {
    const validation = validateGalleryManifest(GALLERY_ENTRIES);
    if (args.json) {
      process.stdout.write(`${JSON.stringify(validation, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Gallery check: valid=${validation.valid}, entries=${validation.entryCount}, distinctWorlds=${validation.distinctWorldCount}, preservedRefs=${validation.preservedRefCount}\n\n${formatCoverageTableMarkdown(validation.coverage)}\n`,
      );
      if (validation.errors.length > 0) {
        process.stderr.write(`Errors:\n- ${validation.errors.join('\n- ')}\n`);
      }
    }
    if (!validation.valid) process.exitCode = 1;
    return;
  }

  if (args.list) {
    const selected = selectGalleryEntries(GALLERY_ENTRIES, {
      subset: args.subset ?? 'full',
      ...(args.ids ? { ids: args.ids } : {}),
      ...(args.tags ? { tags: args.tags } : {}),
    });
    const validation = validateGalleryManifest(GALLERY_ENTRIES, { resolveWorldFacts: false });
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify({ selected, preservedRefs: PRESERVED_REFERENCE_VIEWS, coverage: validation.coverage }, null, 2)}\n`,
      );
      return;
    }
    process.stdout.write(
      `Curated gallery entries: ${selected.length} (${new Set(selected.map((e) => e.worldGroupId)).size} distinct worlds; ${PRESERVED_REFERENCE_VIEWS.length} preserved ref-* views)\n`,
    );
    for (const entry of selected) {
      process.stdout.write(
        `  - ${entry.id} [${entry.subsets.join(',')}] (${entry.classOrPreset}/${entry.generator}) tags=${entry.tags.join(',')}\n    ${entry.playableUrl}\n`,
      );
    }
    process.stdout.write(`\n${formatCoverageTableMarkdown(validation.coverage)}\n`);
    return;
  }

  const res = await runGallerySuite({
    mode: args.mode,
    ...(args.subset ? { subset: args.subset } : {}),
    ...(args.ids ? { ids: args.ids } : {}),
    ...(args.tags ? { tags: args.tags } : {}),
    updateBaselines: args.update,
    ...(args.reason ? { reason: args.reason } : {}),
    allowHardwareForSoftware: args.allowHardwareForSoftware,
    ...(args.outDir ? { outDir: args.outDir } : {}),
    ...(args.baselinesDir ? { baselinesDir: args.baselinesDir } : {}),
  });

  if (args.json) {
    process.stdout.write(`${JSON.stringify(res.report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `Gallery ${res.report.passed ? 'PASS' : 'FAIL'} (${res.report.mode}/${res.report.subset}): passed=${res.report.passedCount} failed=${res.report.failedCount} missing=${res.report.missingCount} skipped=${res.report.skippedCount}\nHTML: ${res.htmlPath}\nJSON: ${res.jsonPath}\n`,
    );
  }
  if (!res.report.passed) process.exitCode = 1;
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  fileURLToPath(import.meta.url) === process.argv[1]
) {
  runMain().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
