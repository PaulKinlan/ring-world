// Append-only NDJSON storage for commit-by-commit performance ledger entries (#5449).
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isSoftwareAdapter } from '../compare.ts';
import { type PerfLedgerEntry, validateLedgerEntry } from './schema.ts';

/** Appends one validated entry as an atomic NDJSON line; rejects software adapters by default. */
export async function appendLedgerEntry(
  ledgerPath: string,
  entry: PerfLedgerEntry,
  opts: { readonly allowSoftware?: boolean } = {},
): Promise<void> {
  const valid = validateLedgerEntry(entry);
  const softwareDetected =
    valid.isSoftwareAdapter ||
    isSoftwareAdapter({
      vendor: '',
      architecture: '',
      description: valid.adapter,
    });
  if (softwareDetected && !opts.allowSoftware) {
    throw new Error(
      `Refusing software adapter entry ("${valid.adapter}") without allowSoftware: true`,
    );
  }
  await mkdir(dirname(ledgerPath), { recursive: true });
  await appendFile(ledgerPath, `${JSON.stringify(valid)}\n`, 'utf8');
}

/** Reads and validates every non-empty NDJSON entry in chronological order. */
export async function readLedger(ledgerPath: string): Promise<PerfLedgerEntry[]> {
  let raw: string;
  try {
    raw = await readFile(ledgerPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') return [];
    throw err;
  }

  const out: PerfLedgerEntry[] = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? '').trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new Error(
        `${ledgerPath}: line ${i + 1}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
      );
    }
    try {
      out.push(validateLedgerEntry(parsed));
    } catch (err) {
      throw new Error(
        `${ledgerPath}: line ${i + 1}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return out;
}
