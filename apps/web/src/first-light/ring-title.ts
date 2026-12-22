// In its own file so that the arrival, which every player loads, does not pull in the calendar.

/** `lokon-fintis` as a title: "Lokon Fintis". */
export function ringTitle(name: string): string {
  if (typeof name !== 'string') return '';
  return name
    .split('-')
    .filter((w) => w !== '')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
