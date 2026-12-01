/**
 * Magic-byte validation for image uploads.
 *
 * Client-supplied mimetype and file extension are trivially spoofable, so
 * uploads are only accepted after the actual content is checked against the
 * image signatures below. This prevents serving attacker-supplied HTML/SVG
 * (stored XSS) or polyglot files from the API's static upload directory.
 */

const signatures: Array<{ ext: string; test: (b: Buffer) => boolean }> = [
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  {
    ext: '.png',
    test: (b) =>
      b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  // JPEG: FF D8 FF
  {
    ext: '.jpg',
    test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  // GIF87a / GIF89a
  {
    ext: '.gif',
    test: (b) =>
      b.slice(0, 6).toString('ascii') === 'GIF87a' ||
      b.slice(0, 6).toString('ascii') === 'GIF89a',
  },
  // WebP: "RIFF" .... "WEBP"
  {
    ext: '.webp',
    test: (b) =>
      b.slice(0, 4).toString('ascii') === 'RIFF' &&
      b.slice(8, 12).toString('ascii') === 'WEBP',
  },
  // BMP
  {
    ext: '.bmp',
    test: (b) => b[0] === 0x42 && b[1] === 0x4d,
  },
];

/**
 * Returns the safe file extension matching the image's magic bytes, or null
 * when the content is not a supported raster image.
 */
export function detectImageExtension(buffer: Buffer): string | null {
  if (!buffer || buffer.length < 12) return null;
  return signatures.find((sig) => sig.test(buffer))?.ext ?? null;
}
