import { detectImageExtension } from './image-validation';

describe('detectImageExtension', () => {
  it('detects a PNG by its magic bytes', () => {
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
    ]);
    expect(detectImageExtension(png)).toBe('.png');
  });

  it('detects a JPEG by its magic bytes', () => {
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(detectImageExtension(jpg)).toBe('.jpg');
  });

  it('detects GIF87a/89a', () => {
    expect(detectImageExtension(Buffer.from('GIF89a' + 'abcdefghi'))).toBe(
      '.gif',
    );
    expect(detectImageExtension(Buffer.from('GIF87a' + 'abcdefghi'))).toBe(
      '.gif',
    );
  });

  it('detects WebP (RIFF...WEBP)', () => {
    const webp = Buffer.from('RIFF' + 'abcd' + 'WEBP');
    expect(detectImageExtension(webp)).toBe('.webp');
  });

  it('rejects non-image content (spoofed mimetype)', () => {
    const html = Buffer.from('<script>alert(1)</script>12345678');
    expect(detectImageExtension(html)).toBeNull();
  });

  it('rejects SVG text — it must not be served from the API origin', () => {
    const svg = Buffer.from(
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>',
    );
    expect(detectImageExtension(svg)).toBeNull();
  });

  it('rejects short buffers', () => {
    expect(detectImageExtension(Buffer.from([0x89, 0x50]))).toBeNull();
    expect(detectImageExtension(Buffer.alloc(0))).toBeNull();
  });
});
