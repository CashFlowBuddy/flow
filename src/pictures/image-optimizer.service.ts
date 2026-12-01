import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import { promises as fs } from 'fs';

@Injectable()
export class ImageOptimizerService {
  /**
   * Downscales an uploaded image in place (EXIF-rotated, fit inside
   * maxSize x maxSize, never enlarged, format preserved). Writes the result
   * only when it is actually smaller than the original. On any failure the
   * original upload stays untouched — resizing must never fail an upload.
   */
  async resizeInPlace(filePath: string, maxSize: number): Promise<void> {
    try {
      const original = await fs.readFile(filePath);
      const resized = await sharp(original, {
        // Cap the decoded pixel count: a small crafted PNG could otherwise
        // expand to ~1 GB of RGBA memory during resize (decompression bomb).
        limitInputPixels: 100 * 1024 * 1024,
      })
        .rotate()
        .resize(maxSize, maxSize, {
          fit: 'inside',
          withoutEnlargement: true,
        })
        .toBuffer();

      if (resized.length > 0 && resized.length < original.length) {
        await fs.writeFile(filePath, resized);
      }
    } catch {
      // keep the original file; never fail the upload because of resizing
    }
  }
}
