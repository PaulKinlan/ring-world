const phrases = [
  'follow',
  'stay',
  'come back',
  'stop',
  'flatten here',
  'dig down',
  'undo that',
] as const;

/** Whole utterances only. Never execute a substring of a free-form request. */
export function parseSidekickCommand(text: string) {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, ' ');
  return phrases.find((phrase) => phrase === normalized) ?? null;
}
