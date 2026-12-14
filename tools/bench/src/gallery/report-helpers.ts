/** Escapes Markdown table/inline metacharacters cleanly. */
export function escapeMarkdown(text: string): string {
  return text
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('`', '\\`')
    .trim();
}
