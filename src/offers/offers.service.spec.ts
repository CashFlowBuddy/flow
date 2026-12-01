import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { OffersService } from './offers.service';

jest.mock('../prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

jest.mock('@nestjs/event-emitter', () => ({
  EventEmitter2: class EventEmitter2 {
    emit = jest.fn();
  },
}));

describe('OffersService', () => {
  let service: OffersService;
  let prisma: any;
  let audit: any;
  let notifications: any;
  let eventEmitter: any;

  const baseOffer = {
    id: 'o1',
    amount: 15000,
    status: 'PENDING',
    buyerId: 'buyer1',
    counteredById: null,
    listing: {
      id: 'l1',
      userId: 'seller1',
      status: 'AVAILABLE',
      title: 'GPU',
      price: 20000,
    },
    chatRoom: { id: 'room1' },
  };

  beforeEach(() => {
    prisma = {
      chatRoom: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
      },
      offer: {
        create: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
    };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    notifications = { notifyOffer: jest.fn().mockResolvedValue(undefined) };
    eventEmitter = { emit: jest.fn() };

    service = new OffersService(prisma, audit, notifications, eventEmitter);
  });

  it('create should reject the listing owner making an offer', async () => {
    prisma.chatRoom.findUnique.mockResolvedValue({
      id: 'room1',
      users: [{ id: 'seller1' }],
      forListing: { id: 'l1', userId: 'seller1', status: 'AVAILABLE', price: 20000, title: 'GPU' },
    });

    await expect(
      service.create({ chatRoomId: 'room1', amount: 10000 }, 'seller1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('create should reject offers at or above the asking price', async () => {
    prisma.chatRoom.findUnique.mockResolvedValue({
      id: 'room1',
      users: [{ id: 'buyer1' }, { id: 'seller1' }],
      forListing: { id: 'l1', userId: 'seller1', status: 'AVAILABLE', price: 20000, title: 'GPU' },
    });

    await expect(
      service.create({ chatRoomId: 'room1', amount: 25000 }, 'buyer1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('create should block a second pending offer from the same buyer', async () => {
    prisma.chatRoom.findUnique.mockResolvedValue({
      id: 'room1',
      users: [{ id: 'buyer1' }, { id: 'seller1' }],
      forListing: { id: 'l1', userId: 'seller1', status: 'AVAILABLE', price: 20000, title: 'GPU' },
    });
    prisma.offer.findFirst.mockResolvedValue({ id: 'o0', status: 'PENDING' });

    await expect(
      service.create({ chatRoomId: 'room1', amount: 10000 }, 'buyer1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('respond should block the buyer from answering their own offer', async () => {
    prisma.offer.findUnique.mockResolvedValue(baseOffer);

    await expect(
      service.respond('o1', 'accept', 'buyer1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('respond should let the seller accept a buyer offer', async () => {
    prisma.offer.findUnique.mockResolvedValue(baseOffer);
    prisma.offer.update.mockResolvedValue({
      ...baseOffer,
      status: 'ACCEPTED',
      buyer: { id: 'buyer1', name: 'Jane' },
    });

    const result = await service.respond('o1', 'accept', 'seller1');

    expect(result.status).toBe('ACCEPTED');
    expect(notifications.notifyOffer).toHaveBeenCalledWith(
      'buyer1',
      expect.objectContaining({ title: 'Offer accepted!' }),
    );
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'offer.updated',
      expect.anything(),
    );
  });

  it('respond should let the buyer accept a counteroffer but not the seller', async () => {
    const counterOffer = {
      ...baseOffer,
      counteredById: 'seller1',
      amount: 18000,
    };
    prisma.offer.findUnique.mockResolvedValue(counterOffer);
    prisma.offer.update.mockResolvedValue({
      ...counterOffer,
      status: 'ACCEPTED',
      buyer: { id: 'buyer1', name: 'Jane' },
    });

    await expect(
      service.respond('o1', 'accept', 'seller1'),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const result = await service.respond('o1', 'accept', 'buyer1');
    expect(result.status).toBe('ACCEPTED');
    expect(notifications.notifyOffer).toHaveBeenCalledWith(
      'seller1',
      expect.objectContaining({ title: 'Counteroffer accepted!' }),
    );
  });

  it('counter should block non-sellers', async () => {
    prisma.offer.findUnique.mockResolvedValue(baseOffer);

    await expect(
      service.counter('o1', 18000, 'buyer1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('counter should mark the original COUNTERED and create a new pending offer', async () => {
    prisma.offer.findUnique.mockResolvedValue(baseOffer);
    prisma.offer.update.mockResolvedValue({ ...baseOffer, status: 'COUNTERED' });
    prisma.offer.create.mockResolvedValue({
      id: 'o2',
      amount: 18000,
      status: 'PENDING',
      buyerId: 'buyer1',
      buyer: { id: 'buyer1', name: 'Jane' },
    });

    const result = await service.counter('o1', 18000, 'seller1');

    expect(result).toEqual(
      expect.objectContaining({ id: 'o2', amount: 18000, status: 'PENDING' }),
    );
    expect(prisma.offer.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { status: 'COUNTERED', respondedAt: expect.any(Date) },
    });
    expect(prisma.offer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          buyerId: 'buyer1',
          counteredById: 'seller1',
          amount: 18000,
        }),
      }),
    );
    expect(notifications.notifyOffer).toHaveBeenCalledWith(
      'buyer1',
      expect.objectContaining({ title: 'Counteroffer!' }),
    );
  });

  it('counter should reject amounts equal to the original or above asking', async () => {
    prisma.offer.findUnique.mockResolvedValue(baseOffer);

    await expect(
      service.counter('o1', 15000, 'seller1'),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.counter('o1', 25000, 'seller1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
