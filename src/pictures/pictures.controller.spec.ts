import { BadRequestException } from '@nestjs/common';
import { PicturesController } from './pictures.controller';
import { promises } from 'fs';

jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => undefined,
  OptionalAuth: () => () => undefined,
  Session: () => () => undefined,
}));

jest.mock('../prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

jest.mock('./image-optimizer.service', () => ({
  ImageOptimizerService: class ImageOptimizerService {
    resizeInPlace = jest.fn().mockResolvedValue(undefined);
  },
}));

jest.mock('fs', () => ({
  promises: {
    mkdir: jest.fn().mockResolvedValue(undefined),
    writeFile: jest.fn().mockResolvedValue(undefined),
  },
}));

// Minimal PNG header — upload now validates magic bytes before persisting.
const PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);

describe('PicturesController', () => {
  let controller: PicturesController;
  let service: any;
  let optimizer: any;

  beforeEach(() => {
    service = {
      create: jest.fn(),
      findByListing: jest.fn(),
      findOne: jest.fn(),
      remove: jest.fn(),
      reorder: jest.fn(),
    };
    optimizer = {
      resizeInPlace: jest.fn().mockResolvedValue(undefined),
    };
    promises.writeFile.mockClear();

    controller = new PicturesController(service, optimizer);
  });

  it('upload should require listingId', async () => {
    await expect(
      controller.upload({ filename: 'x.png' }, '', { user: { id: 'u1' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('upload should require file', async () => {
    await expect(
      controller.upload(null, 'l1', { user: { id: 'u1' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('upload should pass dto to service and queue a resize', async () => {
    service.create.mockResolvedValue({ id: 'p1' });

    await controller.upload(
      { originalname: 'x.png', buffer: PNG_BUFFER },
      'l1',
      { user: { id: 'u1' } },
    );

    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining({
        listingId: 'l1',
        // Filename is a server-generated UUID with the extension derived
        // from the validated content, never from the client filename.
        url: expect.stringMatching(/^\/uploads\/listings\/.+\.png$/),
      }),
      'u1',
    );
    expect(optimizer.resizeInPlace).toHaveBeenCalled();
  });

  it('upload should reject non-image content regardless of mimetype', async () => {
    const fakeHtml = Buffer.from('<script>alert(1)</script>12345678');

    await expect(
      controller.upload(
        { originalname: 'x.png', mimetype: 'image/png', buffer: fakeHtml },
        'l1',
        { user: { id: 'u1' } },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(service.create).not.toHaveBeenCalled();
    expect(promises.writeFile).not.toHaveBeenCalled();
  });

  it('findByListing should pass listing id', () => {
    controller.findByListing('l1');

    expect(service.findByListing).toHaveBeenCalledWith('l1');
  });

  it('remove should pass id and session user', () => {
    controller.remove('p1', { user: { id: 'u1' } });

    expect(service.remove).toHaveBeenCalledWith('p1', 'u1');
  });
});
