import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from '../discover.ts';
import {
  buildBlindIdentitySlots,
  IDENTITY_BASELINE_WORLD,
  IDENTITY_PILOT_WORLDS,
} from './identity-scenes.ts';
import { runIdentityGallery } from './identity-sheet.ts';
import { parseGalleryPlayableUrl } from './resolve.ts';
import type { GalleryCaptureMode } from './types.ts';

interface IdentityCliArgs {
  readonly mode: GalleryCaptureMode;
  readonly check: boolean;
  readonly list: boolean;
  readonly reveal: boolean;
  readonly outDir?: string;
}

export function parseIdentityCliArgs(argv: readonly string[]): IdentityCliArgs {
  let mode: GalleryCaptureMode = 'software';
  let check = false;
  let list = false;
  let reveal = false;
  let outDir: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--check') check = true;
    else if (arg === '--list') list = true;
    else if (arg === '--reveal') reveal = true;
    else if (arg === '--mode' && argv[i + 1]) {
      const m = argv[++i];
      if (m === 'software' || m === 'hardware') mode = m;
    } else if (arg === '--out' && argv[i + 1]) {
      outDir = argv[++i];
    }
  }
  return { mode, check, list, reveal, ...(outDir ? { outDir } : {}) };
}

async function main(): Promise<void> {
  const args = parseIdentityCliArgs(process.argv.slice(2));
  const outDir = args.outDir ?? resolve(REPO_ROOT, '.logs', 'bench', 'ring-identities');

  if (args.check) {
    const slots = buildBlindIdentitySlots(IDENTITY_PILOT_WORLDS);
    const seenUrls = new Set<string>();
    for (const s of slots) {
      parseGalleryPlayableUrl(s.view.url);
      if (seenUrls.has(s.view.url)) {
        throw new Error(`Duplicate identity slot URL: ${s.view.url}`);
      }
      seenUrls.add(s.view.url);
    }
    for (const v of IDENTITY_BASELINE_WORLD.views) {
      parseGalleryPlayableUrl(v.url);
    }
    console.log(
      `Identity gallery check: worlds=${IDENTITY_PILOT_WORLDS.length}, blindSlots=${slots.length}, baselineViews=${IDENTITY_BASELINE_WORLD.views.length}, valid=true`,
    );
    return;
  }

  if (args.list) {
    const slots = buildBlindIdentitySlots(IDENTITY_PILOT_WORLDS);
    for (const s of slots) {
      console.log(`${s.slotLabel} | ${s.world.id} (${s.world.family}) | ${s.view.url}`);
    }
    return;
  }

  if (args.reveal) {
    const keyRaw = await readFile(resolve(outDir, 'key-private.json'), 'utf8');
    console.log(keyRaw.trim());
    return;
  }

  const res = await runIdentityGallery({
    mode: args.mode,
    outDir,
  });
  console.log(`Blind PNG: ${res.blindSheetPngPath}`);
  console.log(`Blind HTML: ${res.blindHtmlPath}`);
  console.log(`Telemetry: ${res.telemetryJsonPath}`);
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  void main();
}
