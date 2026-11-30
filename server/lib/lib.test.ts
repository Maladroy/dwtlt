import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_AVATAR_CHARS, MAX_AVATAR_DIMENSION, sanitizeAvatarDataUrl } from './avatar.ts';
import { FIXTURES } from './avatar.fixtures.ts';
import { cleanDisplayName } from './textSafety.ts';

/** Rewrites the width/height declared in a PNG header (CRC is not checked by the parser). */
function withPngSize(dataUrl: string, width: number, height: number): string {
  const [prefix, b64] = dataUrl.split(',');
  const bytes = Buffer.from(b64, 'base64');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return `${prefix},${bytes.toString('base64')}`;
}

describe('sanitizeAvatarDataUrl', () => {
  for (const [name, url] of Object.entries(FIXTURES)) {
    it(`accepts a real ${name} image`, () => {
      assert.equal(sanitizeAvatarDataUrl(url), url);
    });
  }

  it('rejects non-strings and empty input', () => {
    for (const v of [undefined, null, 42, {}, [], '']) assert.equal(sanitizeAvatarDataUrl(v), '');
  });

  it('rejects SVG, GIF and other mime types', () => {
    const b64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
    assert.equal(sanitizeAvatarDataUrl(`data:image/svg+xml;base64,${b64}`), '');
    assert.equal(sanitizeAvatarDataUrl(`data:image/gif;base64,${b64}`), '');
    assert.equal(sanitizeAvatarDataUrl(`data:text/html;base64,${b64}`), '');
    assert.equal(sanitizeAvatarDataUrl('https://example.com/a.png'), '');
    assert.equal(sanitizeAvatarDataUrl('javascript:alert(1)'), '');
  });

  it('rejects bytes that do not match the declared type', () => {
    const png = FIXTURES.PNG.split(',')[1];
    assert.equal(sanitizeAvatarDataUrl(`data:image/jpeg;base64,${png}`), '');
    assert.equal(sanitizeAvatarDataUrl(`data:image/webp;base64,${png}`), '');
    const html = Buffer.from('<html><script>alert(1)</script></html>').toString('base64');
    assert.equal(sanitizeAvatarDataUrl(`data:image/png;base64,${html}`), '');
  });

  it('rejects oversized strings', () => {
    const huge = `data:image/png;base64,${'A'.repeat(MAX_AVATAR_CHARS)}`;
    assert.equal(sanitizeAvatarDataUrl(huge), '');
  });

  it('rejects malformed base64 and trailing junk', () => {
    assert.equal(sanitizeAvatarDataUrl(`${FIXTURES.PNG}!`), '');
    assert.equal(sanitizeAvatarDataUrl(`${FIXTURES.PNG}\n`), '');
    assert.equal(sanitizeAvatarDataUrl('data:image/png;base64,'), '');
  });

  it('rejects a tiny file that declares a decompression-bomb canvas', () => {
    assert.equal(sanitizeAvatarDataUrl(withPngSize(FIXTURES.PNG, 60000, 60000)), '');
    assert.equal(sanitizeAvatarDataUrl(withPngSize(FIXTURES.PNG, MAX_AVATAR_DIMENSION + 1, 10)), '');
    assert.equal(sanitizeAvatarDataUrl(withPngSize(FIXTURES.PNG, 10, MAX_AVATAR_DIMENSION + 1)), '');
    assert.equal(sanitizeAvatarDataUrl(withPngSize(FIXTURES.PNG, 0, 10)), '');
    // exactly at the limit is fine
    const atLimit = withPngSize(FIXTURES.PNG, MAX_AVATAR_DIMENSION, MAX_AVATAR_DIMENSION);
    assert.equal(sanitizeAvatarDataUrl(atLimit), atLimit);
  });

  it('rejects truncated headers without throwing', () => {
    for (const kind of ['png', 'jpeg', 'webp']) {
      for (const bytes of [Buffer.alloc(0), Buffer.from([0xff]), Buffer.from([0x89, 0x50, 0x4e])]) {
        const url = `data:image/${kind};base64,${bytes.toString('base64')}`;
        assert.doesNotThrow(() => sanitizeAvatarDataUrl(url));
      }
    }
  });
});

describe('cleanDisplayName', () => {
  it('keeps normal Vietnamese names intact', () => {
    assert.equal(cleanDisplayName('Nguyễn Văn Ánh', 24), 'Nguyễn Văn Ánh');
    assert.equal(cleanDisplayName('Hà Nội 🚀', 24), 'Hà Nội 🚀');
  });

  it('normalises decomposed accents to NFC', () => {
    assert.equal(cleanDisplayName('Hà Nội'.normalize('NFD'), 24), 'Hà Nội'.normalize('NFC'));
  });

  it('strips invisible and direction-changing characters', () => {
    assert.equal(cleanDisplayName('ad\u200Bmin', 24), 'admin');
    assert.equal(cleanDisplayName('\u202Egnp.exe', 24), 'gnp.exe');
    assert.equal(cleanDisplayName('a\u0000b\nc', 24), 'abc');
    assert.equal(cleanDisplayName('x\u{E0041}y', 24), 'xy');
  });

  it('collapses look-alike spaces and runs of whitespace', () => {
    assert.equal(cleanDisplayName('  a\u00A0\u00A0 b   ', 24), 'a b');
  });

  it('limits Zalgo-style stacked combining marks', () => {
    const zalgo = 'a' + '\u0301'.repeat(50);
    assert.ok(Array.from(cleanDisplayName(zalgo, 24) ?? '').length <= 4);
  });

  it('truncates by characters, not UTF-16 units', () => {
    assert.equal(Array.from(cleanDisplayName('🚀'.repeat(100), 24) ?? '').length, 24);
  });

  it('returns undefined for unusable input', () => {
    for (const v of [undefined, null, 42, {}, '', '   ', '\u200B\u200B']) {
      assert.equal(cleanDisplayName(v, 24), undefined);
    }
  });
});
