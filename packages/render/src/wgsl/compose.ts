// Composable WGSL snippet concatenation with deduplication (preserves first-seen order so
// shared headers like FRAME_UNIFORMS_WGSL can be included safely by multiple modules).

/**
 * Joins WGSL source fragments in order, dropping empty strings and exact duplicates
 * (preserving the first occurrence of each snippet so structs and helpers are declared once).
 */
export function composeWgsl(...parts: readonly string[]): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'string') continue;
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    kept.push(trimmed);
  }
  return kept.length === 0 ? '' : `${kept.join('\n\n')}\n`;
}
