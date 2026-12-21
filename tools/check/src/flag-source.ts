// Flag metadata needs literal values, unlike the snapshot's stripped-code checks.
// Start from cached raw text so a previous stripNonCode pass cannot hide them.
const COMMENT_OR_STR_RE = /(['"`])(?:\\.|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

export function stripFlagComments(src: string): string {
  return src.replace(COMMENT_OR_STR_RE, (match, quote?: string) => (quote ? match : ' '));
}
