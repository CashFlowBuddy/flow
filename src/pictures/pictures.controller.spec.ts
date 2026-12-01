import { BadRequestException } from '@nestjs/common';
import { PicturesController } from './pictures.controller';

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

    await controller.upload({ filename: 'x.png' }, 'l1', { user: { id: 'u1' } });

    expect(service.create).toHaveBeenCalledWith(
      { listingId: 'l1', url: '/uploads/listings/x.png' },
      'u1',
    );
    expect(optimizer.resizeInPlace).toHaveBeenCalled();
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
