export function tokenHash(token: string): string {
  let djb = 5381;
  let fnv = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token.charCodeAt(i);
    djb = (((djb << 5) + djb) ^ ch) >>> 0;
    fnv ^= ch;
    fnv = Math.imul(fnv, 0x01000193) >>> 0;
  }
  return `${djb.toString(36)}_${fnv.toString(36)}`;
}
