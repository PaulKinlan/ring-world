// Kept apart from route.ts so headers.ts and router.ts can match paths without loading the handler.
export const FABRIC_PREFIX = '/_fabric';
export const LLMS_TXT = '/llms.txt';
export const FABRIC_LINK = `<${FABRIC_PREFIX}>; rel="fabric"`;

export function isFabricPath(pathname: string): boolean {
  return pathname === FABRIC_PREFIX || pathname.startsWith(`${FABRIC_PREFIX}/`);
}
