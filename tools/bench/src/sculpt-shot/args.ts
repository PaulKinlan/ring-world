// Argument parser for `tools/bench/src/sculpt-shot/` headless turnaround contact sheet CLI (#5860).
export interface SculptShotArgs {
  readonly help: boolean;
  readonly list: boolean;
  readonly model: string;
  readonly outDir: string;
  readonly inspectMode: 'lit' | 'smooth-normals' | 'flat-normals' | 'uv' | 'ao' | 'edge-wear';
  readonly wireframe: boolean;
  readonly lod: number;
  readonly creaseDeg?: number;
  readonly subdivideLevel?: 0 | 1 | 2;
  readonly taubinIterations?: number;
  readonly sdfBlend?: number;
  readonly provinceId: string;
  readonly headed: boolean;
  readonly requireHardware: boolean;
  readonly json: boolean;
}

const INSPECT_MODES = new Set(['lit', 'smooth-normals', 'flat-normals', 'uv', 'ao', 'edge-wear']);

export function parseSculptShotArgs(argv: readonly string[]): SculptShotArgs {
  let help = false;
  let list = false;
  let model = 'recipe/explorer-suit';
  let outDir = '.logs/sculpt-shot';
  let inspectMode: SculptShotArgs['inspectMode'] = 'lit';
  let wireframe = false;
  let lod = 0;
  let creaseDeg: number | undefined;
  let subdivideLevel: 0 | 1 | 2 | undefined;
  let taubinIterations: number | undefined;
  let sdfBlend: number | undefined;
  let provinceId = 'alpine-fjord';
  let headed = false;
  let requireHardware = false;
  let json = false;

  const takeValue = (i: number, flag: string): string => {
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('-')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--list') list = true;
    else if (arg === '--wireframe') wireframe = true;
    else if (arg === '--headed') headed = true;
    else if (arg === '--require-hardware') requireHardware = true;
    else if (arg === '--json') json = true;
    else if (arg === '--model' || arg === '--recipe') {
      model = takeValue(i, arg);
      i++;
    } else if (arg === '--out') {
      outDir = takeValue(i, arg);
      i++;
    } else if (arg === '--mode') {
      const m = takeValue(i, arg);
      if (!INSPECT_MODES.has(m)) throw new Error(`Unsupported inspect mode: ${m}`);
      inspectMode = m as SculptShotArgs['inspectMode'];
      i++;
    } else if (arg === '--lod') {
      lod = Math.max(0, Math.min(2, Number(takeValue(i, arg))));
      i++;
    } else if (arg === '--crease') {
      creaseDeg = Number(takeValue(i, arg));
      i++;
    } else if (arg === '--subdiv') {
      const s = Number(takeValue(i, arg));
      if (s !== 0 && s !== 1 && s !== 2) throw new Error(`Invalid --subdiv level: ${s}`);
      subdivideLevel = s;
      i++;
    } else if (arg === '--taubin') {
      taubinIterations = Number(takeValue(i, arg));
      i++;
    } else if (arg === '--sdf-blend') {
      sdfBlend = Number(takeValue(i, arg));
      i++;
    } else if (arg === '--province') {
      provinceId = takeValue(i, arg);
      i++;
    } else {
      throw new Error(`Unknown sculpt-shot argument: ${arg}`);
    }
  }

  return {
    help,
    list,
    model,
    outDir,
    inspectMode,
    wireframe,
    lod,
    creaseDeg,
    subdivideLevel,
    taubinIterations,
    sdfBlend,
    provinceId,
    headed,
    requireHardware,
    json,
  };
}

export function sculptShotUsage(): string {
  return [
    'Usage: node tools/bench/src/sculpt-shot/cli.ts [options]',
    '',
    'Options:',
    '  --model <id>         Model ID from assets/models/manifest.json or recipe/<id> (default: recipe/explorer-suit)',
    '  --out <dir>          Output directory for turnaround-sheet.png + wireframe/normals + report.json',
    '  --mode <mode>        lit | smooth-normals | flat-normals | uv | ao | edge-wear',
    '  --wireframe          Overlay wireframe on hero capture',
    '  --lod <0|1|2>        LOD slice to capture',
    '  --crease <deg>       Crease angle degrees (0..90)',
    '  --subdiv <0|1|2>     Subdivision level',
    '  --taubin <iters>     Taubin smoothing iterations',
    '  --sdf-blend <0..1>   Procedural recipe SDF blend weight',
    '  --province <id>      Province style ID',
    '  --headed             Run Chromium headed on hardware GPU',
    '  --require-hardware   Fail if WebGPU picks a software adapter',
    '  --list               Print available model IDs and procedural recipes',
    '  --json               Print structured JSON report to stdout',
  ].join('\n');
}
