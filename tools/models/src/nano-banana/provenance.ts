// AGENTS.md Rule 5 provenance builder (`prompt.json` + SHA-256 + `SOURCE.md`) for Nano Banana 3 studio assets.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertHardSfPrompt } from './prompts.ts';
import {
  NanoBananaError,
  type Rule5ProvenanceBundle,
  type Rule5ProvenanceInput,
  type Rule5ProvenancePromptJson,
} from './types.ts';

const ID_RE = /^[a-z0-9][a-z0-9/_-]*$/;
const MACHINE_PATH_RE = new RegExp(
  `(?:${'/'}${'Users/'}|${'/'}${'home/'}|${'/'}${'tmp/'}|[A-Za-z]:\\\\\\\\|${'AI'}${'za'}[0-9A-Za-z_-]{20,})`,
);

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function sanitizeLine(raw: string): string {
  return String(raw)
    .replace(/[\r\n\0]+/g, ' ')
    .trim();
}

function assertSafeProvenanceField(label: string, value: string): string {
  const clean = sanitizeLine(value);
  if (MACHINE_PATH_RE.test(clean)) {
    throw new NanoBananaError(
      'PATH_VIOLATION',
      `${label} must not contain local machine paths or API credentials`,
    );
  }
  return clean;
}

/**
 * Generates deterministic Design 71 §4 / AGENTS.md Rule 5 provenance (`prompt.json` + `SOURCE.md`).
 * Rejects invalid IDs, external IP terms (`#8544`), local filesystem paths, and secret strings.
 */
export function buildRule5Provenance(input: Rule5ProvenanceInput): Rule5ProvenanceBundle {
  const id = sanitizeLine(input.id);
  if (!ID_RE.test(id)) {
    throw new NanoBananaError('INVALID_INPUT', `invalid provenance id '${input.id}'`);
  }
  if (!/^[0-9a-f]{64}$/.test(input.sourceSha256)) {
    throw new NanoBananaError(
      'INVALID_INPUT',
      `sourceSha256 must be 64 lowercase hex chars, got '${input.sourceSha256}'`,
    );
  }
  const prompt = assertSafeProvenanceField('prompt', input.prompt);
  assertHardSfPrompt(prompt);
  const command = assertSafeProvenanceField('command', input.command);
  const generatorModel = assertSafeProvenanceField('generatorModel', input.generatorModel);
  const licence = assertSafeProvenanceField('licence', input.licence ?? 'CC0-1.0');
  const generatedDate = assertSafeProvenanceField(
    'generatedDate',
    input.generatedDate ?? new Date().toISOString().slice(0, 10),
  );

  const converter =
    input.mode === 'pbr-relief' || input.mode === 'relief-stamp'
      ? {
          tool: 'tools/models/src/nano-banana/relief.ts',
          normalStrength: input.normalStrength ?? 3.2,
          heightInvert: Boolean(input.heightInvert),
          repairSeam: Boolean(input.repairSeam),
          ...(input.roughnessProfile ? { roughnessProfile: input.roughnessProfile } : {}),
        }
      : undefined;

  const promptJson: Rule5ProvenancePromptJson = {
    id,
    kind: input.kind,
    mode: input.mode,
    ...(input.view ? { view: input.view } : {}),
    generatorModel,
    generatedDate,
    licence,
    prompt,
    sourceSha256: input.sourceSha256,
    resolution: input.resolution,
    ...(converter ? { converter } : {}),
    ...(input.seamlessMetrics ? { seamlessMetrics: input.seamlessMetrics } : {}),
  };

  const lines = [
    `# ${id}`,
    '',
    `- Id: ${id}`,
    `- Kind: ${input.kind}`,
    `- Mode: ${input.mode}`,
    `- Source: ${generatorModel} (prompt.json)`,
    `- Licence: ${licence}`,
    `- GeneratedDate: ${generatedDate}`,
    `- Resolution: ${input.resolution[0]}x${input.resolution[1]}`,
    `- SourceSha256: ${input.sourceSha256}`,
  ];
  if (input.seamlessMetrics) {
    lines.push(`- SeamlessMetrics: ${JSON.stringify(input.seamlessMetrics)}`);
  }
  lines.push(`- Command: \`${command}\``);
  lines.push('');

  return {
    promptJson,
    promptJsonText: `${JSON.stringify(promptJson, null, 2)}\n`,
    sourceMdText: lines.join('\n'),
  };
}

/** Writes `prompt.json` and `SOURCE.md` deterministically into `outDir`. */
export function writeRule5ProvenanceFiles(
  outDir: string,
  bundle: Rule5ProvenanceBundle,
): readonly string[] {
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true });
  const promptPath = join(dir, 'prompt.json');
  const sourcePath = join(dir, 'SOURCE.md');
  writeFileSync(promptPath, bundle.promptJsonText, 'utf8');
  writeFileSync(sourcePath, bundle.sourceMdText, 'utf8');
  return [promptPath, sourcePath];
}
