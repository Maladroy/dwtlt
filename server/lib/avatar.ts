/**
 * Validation for player avatar data URLs.
 *
 * Anything persisted to PostgreSQL or relayed to other players must be
 * validated here on the server. Besides the format/size checks, this reads the
 * real image dimensions from the file header, so a tiny file that DECLARES an
 * enormous canvas (a decompression bomb) cannot exhaust other players' memory or GPU.
 */

export const MAX_AVATAR_CHARS = 120_000; // hard cap enforced across client & server
export const MAX_AVATAR_DIMENSION = 2048; // pixels, each side

const DATA_URL_RE = /^data:image\/(png|webp|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/;

type Size = { width: number; height: number };

function pngSize(b: Buffer): Size | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || !signature.every((v, i) => b[i] === v)) return null;
  if (b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function jpegSize(b: Buffer): Size | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    let marker = b[i + 1];
    while (marker === 0xff && i + 2 < b.length) {
      i++;
      marker = b[i + 1];
    }
    i += 2;
    // Standalone markers have no length field.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS reached before any SOF
    if (i + 2 > b.length) return null;
    const len = b.readUInt16BE(i);
    if (len < 2) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 7 > b.length) return null;
      return { height: b.readUInt16BE(i + 3), width: b.readUInt16BE(i + 5) };
    }
    i += len;
  }
  return null;
}

function webpSize(b: Buffer): Size | null {
  if (b.length < 30) return null;
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  if (kind === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (kind === 'VP8X') {
    return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  }
  return null;
}

/** Returns the data URL unchanged if it is safe, or "" (= "no avatar") if anything is off. */
export function sanitizeAvatarDataUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_AVATAR_CHARS) return '';
  const match = DATA_URL_RE.exec(input);
  if (!match) return '';
  const [, kind, base64] = match;
  const bytes = Buffer.from(base64, 'base64');
  const size =
    kind === 'png' ? pngSize(bytes) : kind === 'jpeg' ? jpegSize(bytes) : webpSize(bytes);
  if (!size) return ''; // the declared type does not match the actual bytes
  if (size.width < 1 || size.height < 1) return '';
  if (size.width > MAX_AVATAR_DIMENSION || size.height > MAX_AVATAR_DIMENSION) return '';
  return input;
}
