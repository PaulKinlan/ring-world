// Timestamp formatting preserving absent timestamps as unknown (#5983).
export function formatHistoryTimestamp(tsMs: number | null | undefined): string {
  if (typeof tsMs !== 'number' || !Number.isFinite(tsMs) || tsMs <= 0) {
    return 'Unknown time';
  }
  try {
    return `${new Date(tsMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  } catch {
    return 'Unknown time';
  }
}
