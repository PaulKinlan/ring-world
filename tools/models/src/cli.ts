// CLI entry point for `pnpm models import ...` and `pnpm models check` (#1112).
import { resolve } from 'node:path';
import {
  checkModelsDir,
  DEFAULT_MODEL_PIPELINE_OPS,
  importModel,
  isModelKind,
  type ModelPipelineOps,
} from './manifest.ts';

export interface ParsedCliArgs {
  subcommand: 'import' | 'check' | 'help';
  sourcePath?: string;
  exportName?: string;
  generatorArgs?: (string | number)[];
  id?: string;
  kind?: string;
  licence?: string;
  materials?: string[];
  modelsDir?: string;
  write?: boolean;
}

function coerceGeneratorArg(raw: string): string | number {
  if (/^-?\d+$/.test(raw)) {
    const n = Number(raw);
    if (Number.isSafeInteger(n)) return n;
  }
  return raw;
}

export function parseModelsCliArgs(argv: readonly string[]): ParsedCliArgs {
  const sub = argv[0];
  if (!sub || sub === '-h' || sub === '--help') {
    return { subcommand: 'help' };
  }
  if (sub !== 'import' && sub !== 'check') {
    throw new Error(`unknown subcommand '${sub}' (expected 'import' or 'check')`);
  }

  const nextVal = (flag: string, idx: number): string => {
    const val = argv[idx];
    if (val === undefined) throw new Error(`${flag} requires a value`);
    return val;
  };
  const out: ParsedCliArgs = { subcommand: sub };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--id') {
      out.id = nextVal(arg, ++i);
    } else if (arg === '--kind') {
      out.kind = nextVal(arg, ++i);
    } else if (arg === '--licence' || arg === '--license') {
      out.licence = nextVal(arg, ++i);
    } else if (arg === '--export') {
      out.exportName = nextVal(arg, ++i);
    } else if (arg === '--arg') {
      const val = nextVal(arg, ++i);
      out.generatorArgs ??= [];
      out.generatorArgs.push(coerceGeneratorArg(val));
    } else if (arg === '--materials') {
      const raw = nextVal(arg, ++i);
      out.materials = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--dir' || arg === '--out') {
      out.modelsDir = nextVal(arg, ++i);
    } else if (arg === '--write') {
      out.write = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option '${arg}'`);
    } else if (sub === 'import' && !out.sourcePath) {
      out.sourcePath = arg;
    } else {
      throw new Error(`unexpected positional argument '${arg}'`);
    }
  }
  return out;
}

export async function runModelsCli(
  argv: readonly string[],
  repoRoot: string,
  ops: ModelPipelineOps = DEFAULT_MODEL_PIPELINE_OPS,
): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let parsed: ParsedCliArgs;
  try {
    parsed = parseModelsCliArgs(argv);
  } catch (err) {
    stderr.push(err instanceof Error ? err.message : String(err));
    return { code: 1, stdout, stderr };
  }

  if (parsed.subcommand === 'help') {
    stdout.push(
      'Usage:',
      '  pnpm models import <generator.ts | source.glb> --id <kind/name> --kind <prop|ruin|station|craft> --licence <licence> [--materials a,b] [--export fn] [--arg val]',
      '  pnpm models check [--dir <path>] [--write]',
    );
    return { code: 0, stdout, stderr };
  }

  const modelsDir = parsed.modelsDir
    ? resolve(parsed.modelsDir)
    : resolve(repoRoot, 'assets', 'models');

  if (parsed.subcommand === 'check') {
    const res = checkModelsDir(modelsDir, ops.decodeModelGlb, { write: parsed.write });
    if (res.errors.length > 0) {
      stderr.push(`models check failed (${res.errors.length}):`);
      for (const e of res.errors) stderr.push(`  ${e}`);
      return { code: 1, stdout, stderr };
    }
    stdout.push(`models check passed (${res.manifest.models.length} models in ${modelsDir})`);
    return { code: 0, stdout, stderr };
  }

  if (!parsed.sourcePath) {
    stderr.push('models import: missing <generator.ts | source.glb> path');
    return { code: 1, stdout, stderr };
  }
  if (!parsed.id) {
    stderr.push('models import: missing required --id <kind/name>');
    return { code: 1, stdout, stderr };
  }
  if (!parsed.kind || !isModelKind(parsed.kind)) {
    stderr.push(
      'models import: missing or invalid --kind (expected prop, ruin, station, or craft)',
    );
    return { code: 1, stdout, stderr };
  }
  if (!parsed.licence) {
    stderr.push('models import: missing required --licence <licence>');
    return { code: 1, stdout, stderr };
  }

  try {
    const res = await importModel({
      sourcePath: parsed.sourcePath,
      exportName: parsed.exportName,
      generatorArgs: parsed.generatorArgs,
      id: parsed.id,
      kind: parsed.kind,
      licence: parsed.licence,
      materials: parsed.materials,
      modelsDir,
      command: `pnpm models ${argv.join(' ')}`,
      repoRoot,
      ops,
    });
    stdout.push(
      `imported ${res.entry.id} -> ${res.entry.file} (${res.entry.bytes} B, ${res.entry.vertexCount} verts, ${res.entry.lods.length} LODs)`,
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    stderr.push(err instanceof Error ? err.message : String(err));
    return { code: 1, stdout, stderr };
  }
}

if (import.meta.main) {
  const repoRoot = resolve(import.meta.dirname, '../../..');
  const res = await runModelsCli(process.argv.slice(2), repoRoot);
  for (const line of res.stdout) console.log(line);
  for (const line of res.stderr) console.error(line);
  if (res.code !== 0) process.exit(res.code);
}
