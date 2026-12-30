/**
 * Bytes to text. PowerShell 5.1 writes UTF-16 when you do `kubectl ... > file`, so that
 * has to work too. Throws on bytes that aren't text.
 */
export function decode(bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw new TypeError('not text');
  return text;
}
