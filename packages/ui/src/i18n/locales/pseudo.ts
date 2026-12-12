// Deterministic pseudo-locale helper (~1.35x expansion with accented glyphs) for layout
// overflow testing (design 63, docs/tasks/ui-i18n-locales.md, #5249).
import { EN_MESSAGES } from '../en.ts';
import type { MessageCatalog, MessageKey } from '../types.ts';

const ACCENT_MAP: Readonly<Record<string, string>> = {
  a: 'á',
  e: 'é',
  i: 'í',
  o: 'ó',
  u: 'ú',
  A: 'Á',
  E: 'É',
  I: 'Í',
  O: 'Ó',
  U: 'Ú',
  n: 'ñ',
  c: 'ç',
};

const PAD_GLYPHS = 'ãēîõû';

/**
 * Expands an English UI string by ~35% with accented glyphs and surrounding brackets while
 * preserving `{placeholder}` tokens verbatim for layout overflow & truncation testing.
 */
export function pseudoLocalize(source: string, expansion = 1.35): string {
  if (source.length === 0) return source;
  let accented = '';
  let i = 0;
  while (i < source.length) {
    if (source[i] === '{') {
      const close = source.indexOf('}', i + 1);
      if (close !== -1) {
        accented += source.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }
    const ch = source[i] ?? '';
    accented += ACCENT_MAP[ch] ?? ch;
    i++;
  }
  const targetLen = Math.max(accented.length + 2, Math.ceil(source.length * expansion));
  const extra = Math.max(0, targetLen - accented.length - 2);
  let pad = '';
  for (let k = 0; k < extra; k++) {
    pad += PAD_GLYPHS[k % PAD_GLYPHS.length] ?? 'ã';
  }
  return `[${accented}${pad.length > 0 ? ` ${pad}` : ''}]`;
}

/** Builds a full `MessageCatalog` with every `EN_MESSAGES` entry pseudo-localized (~1.35x). */
export function buildPseudoLocaleCatalog(expansion = 1.35): MessageCatalog {
  const out = {} as Record<MessageKey, string>;
  const keys = Object.keys(EN_MESSAGES) as MessageKey[];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as MessageKey;
    out[key] = pseudoLocalize(EN_MESSAGES[key], expansion);
  }
  return Object.freeze(out);
}
