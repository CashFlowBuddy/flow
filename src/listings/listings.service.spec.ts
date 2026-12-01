import {
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ListingsService } from './listings.service';

jest.mock('../prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

describe('ListingsService', () => {
  let service: ListingsService;
  let prisma: any;
  let categories: any;
  let notifications: any;
  let audit: any;

  beforeEach(() => {
    prisma = {
      listing: {
        create: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({ id: 'l1' }),
        updateMany: jest.fn(),
        count: jest.fn(),
        delete: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    categories = {
      assertUsable: jest.fn().mockResolvedValue(undefined),
    };
    notifications = {
      notifyPriceDrop: jest.fn().mockResolvedValue(undefined),
    };
    audit = {
      record: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([]),
    };

    service = new ListingsService(prisma, categories, notifications, audit);
  });

  it('create should persist listing with generated url and owner', async () => {
    prisma.listing.create.mockResolvedValue({ id: 'l1' });

    const result = await service.create(
      {
        title: 'My New Listing',
        description: 'desc',
        categoryId: 'c1',
        subcategoryId: 's1',
        price: 100,
      },
      'u1',
    );

    expect(result).toEqual({ id: 'l1' });
    expect(categories.assertUsable).toHaveBeenCalledWith('c1', 's1');
    expect(prisma.listing.create).toHaveBeenCalledTimes(1);
    expect(prisma.listing.create.mock.calls[0][0].data.userId).toBe('u1');
    expect(prisma.listing.create.mock.calls[0][0].data.categoryId).toBe('c1');
    expect(prisma.listing.create.mock.calls[0][0].data.url).toContain(
      'my-new-listing-',
    );
  });

  it('create should reject an unusable category', async () => {
    categories.assertUsable.mockRejectedValue(
      new BadRequestException(
        'Selected category does not exist or is not active',
      ),
    );

    await expect(
      service.create(
        { title: 'x', description: 'd', categoryId: 'bad', price: 10 },
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.listing.create).not.toHaveBeenCalled();
  });

  it('findAllAdmin should throw for non-admin', async () => {
    await expect(service.findAllAdmin(undefined, false)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('findOne should throw when listing does not exist', async () => {
    prisma.listing.findFirst.mockResolvedValue(null);

    await expect(service.findOne('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('findOne should compute isSaved and watchers for authenticated users', async () => {
    prisma.listing.findFirst.mockResolvedValue({
      id: 'l1',
      title: 'x',
      userId: 'u1',
      status: 'AVAILABLE',
      savedBy: [{ id: 'u1' }],
      _count: { savedBy: 3 },
    });

    const result = await service.findOne('l1', 'u1');

    expect(result).toEqual({
      id: 'l1',
      title: 'x',
      userId: 'u1',
      status: 'AVAILABLE',
      isSaved: true,
      watchersCount: 3,
      acceptedOfferPrice: null,
    });
  });

  it('findOne should expose watchersCount for anonymous visitors', async () => {
    prisma.listing.findFirst.mockResolvedValue({
      id: 'l1',
      title: 'x',
      userId: 'u1',
      status: 'AVAILABLE',
      _count: { savedBy: 7 },
    });

    const result = await service.findOne('l1');

    expect(result).toEqual({
      id: 'l1',
      title: 'x',
      userId: 'u1',
      status: 'AVAILABLE',
      watchersCount: 7,
    });
    expect(prisma.listing.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'l1' } }),
    );
  });

  it('findOne should expose the buyers accepted offer price', async () => {
    prisma.listing.findFirst.mockResolvedValue({
      id: 'l1',
      title: 'x',
      userId: 'buyer1',
      status: 'AVAILABLE',
      savedBy: [],
      offers: [{ amount: 80, respondedAt: new Date() }],
      _count: { savedBy: 1 },
    });

    const result = await service.findOne('l1', 'buyer1');

    expect(result.acceptedOfferPrice).toBe(80);
    expect(result.isSaved).toBe(false);
  });

  it('findOne should hide non-public listings from non-owner users', async () => {
    prisma.listing.findFirst.mockResolvedValue({
      id: 'l1',
      userId: 'owner',
      status: 'DRAFT',
      _count: { savedBy: 0 },
    });
    prisma.user.findUnique.mockResolvedValue({ role: 'USER' });

    await expect(service.findOne('l1', 'stranger')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('findOne should let admins view non-public listings', async () => {
    prisma.listing.findFirst.mockResolvedValue({
      id: 'l1',
      userId: 'owner',
      status: 'PENDING',
      _count: { savedBy: 0 },
    });
    prisma.user.findUnique.mockResolvedValue({ role: 'ADMIN' });

    const result = await service.findOne('l1', 'admin1');
    expect(result.id).toBe('l1');
  });

  it('findOne should let the owner view their own draft', async () => {
    prisma.listing.findFirst.mockResolvedValue({
      id: 'l1',
      userId: 'u1',
      status: 'DRAFT',
      savedBy: [],
      _count: { savedBy: 0 },
    });

    const result = await service.findOne('l1', 'u1');
    expect(result.id).toBe('l1');
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('renew should bump createdAt for the owner of an active listing', async () => {
    prisma.listing.findUnique.mockResolvedValue({
      id: 'l1',
      userId: 'u1',
      status: 'AVAILABLE',
    });
    prisma.listing.update.mockResolvedValue({ id: 'l1' });

    const result = await service.renew('l1', 'u1');

    expect(result).toEqual({ id: 'l1' });
    expect(prisma.listing.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'l1' },
        data: { createdAt: expect.any(Date) },
      }),
    );
  });

  it('renew should reject other users', async () => {
    prisma.listing.findUnique.mockResolvedValue({
      id: 'l1',
      userId: 'owner',
      status: 'AVAILABLE',
    });

    await expect(service.renew('l1', 'u1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('findAll should attach the buyers accepted offer price', async () => {
    prisma.$transaction.mockResolvedValue([[{ id: 'l1' }], 1]);
    prisma.offer = {
      findMany: jest.fn().mockResolvedValue([
        { listingId: 'l1', amount: 18000, respondedAt: new Date() },
      ]),
    };

    const result = await service.findAll({ userId: 'buyer1' });

    expect(result.items[0]).toEqual(
      expect.objectContaining({ id: 'l1', acceptedOfferPrice: 18000 }),
    );
  });

  it('findAll should not attach prices for anonymous visitors', async () => {
    prisma.$transaction.mockResolvedValue([[{ id: 'l1' }], 1]);

    const result = await service.findAll({});

    expect(result.items[0]).toEqual({ id: 'l1' });
    expect(prisma.offer?.findMany).toBeUndefined();
  });

  it('updateStatusBulk should reject non-admins', async () => {
    await expect(
      service.updateStatusBulk(['l1'], 'AVAILABLE', { id: 'admin1', isAdmin: false }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('updateStatusBulk should update the given ids and audit', async () => {
    prisma.listing.updateMany.mockResolvedValue({ count: 2 });

    const result = await service.updateStatusBulk(['a', 'b'], 'ARCHIVED', {
      id: 'admin1',
      isAdmin: true,
    });

    expect(result).toEqual({ updated: 2 });
    expect(prisma.listing.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'b'] } },
      data: { status: 'ARCHIVED' },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'listing.bulk_status' }),
    );
  });

  it('update should throw for missing listing', async () => {
    prisma.listing.findUnique.mockResolvedValue(null);

    await expect(
      service.update('l1', { title: 'new' }, 'u1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('update should throw for non-owner non-admin', async () => {
    prisma.listing.findUnique.mockResolvedValue({
      id: 'l1',
      userId: 'owner',
      status: 'AVAILABLE',
      price: 100,
    });

    await expect(
      service.update('l1', { title: 'new' }, 'u1', false),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('update should drop the price, remember the old one and notify savers', async () => {
    prisma.listing.findUnique.mockResolvedValue({
      id: 'l1',
      userId: 'u1',
      status: 'AVAILABLE',
      price: 100,
      previousPrice: null,
    });
    prisma.listing.update.mockResolvedValue({
      id: 'l1',
      price: 80,
      previousPrice: 100,
    });

    const result = await service.update('l1', { price: 80 }, 'u1', false);

    expect(result).toEqual({ id: 'l1', price: 80, previousPrice: 100 });
    const data = prisma.listing.update.mock.calls[0][0].data;
    expect(data.price).toBe(80);
    expect(data.previousPrice).toBe(100);
    expect(data.priceChangedAt).toBeInstanceOf(Date);
    expect(notifications.notifyPriceDrop).toHaveBeenCalledWith('l1');
  });

  it('update should raise the price and clear any previous-price history', async () => {
    prisma.listing.findUnique.mockResolvedValue({
      id: 'l1',
      userId: 'u1',
      status: 'AVAILABLE',
      price: 100,
      previousPrice: 120,
    });
    prisma.listing.update.mockResolvedValue({ id: 'l1', price: 140 });

    await service.update('l1', { price: 140 }, 'u1', false);

    const data = prisma.listing.update.mock.calls[0][0].data;
    expect(data.price).toBe(140);
    expect(data.previousPrice).toBeNull();
    expect(notifications.notifyPriceDrop).not.toHaveBeenCalled();
  });

  it('update should keep the "was" when raising within the reduction band', async () => {
    // was 20000, now 15000 — owner raises to 18000: still reduced from 20000
    prisma.listing.findUnique.mockResolvedValue({
      id: 'l1',
      userId: 'u1',
      status: 'AVAILABLE',
      price: 15000,
      previousPrice: 20000,
    });
    prisma.listing.update.mockResolvedValue({ id: 'l1', price: 18000 });

    await service.update('l1', { price: 18000 }, 'u1', false);

    const data = prisma.listing.update.mock.calls[0][0].data;
    expect(data.price).toBe(18000);
    // previousPrice is intentionally left untouched — the DB keeps 20000
    expect(data.previousPrice).toBeUndefined();
    expect(data.priceChangedAt).toBeInstanceOf(Date);
    expect(notifications.notifyPriceDrop).not.toHaveBeenCalled();
  });

  it('update should keep the highest "was" when dropping again mid-story', async () => {
    // was 25000, now 20000 — owner drops further to 18000
    prisma.listing.findUnique.mockResolvedValue({
      id: 'l1',
      userId: 'u1',
      status: 'AVAILABLE',
      price: 20000,
      previousPrice: 25000,
    });
    prisma.listing.update.mockResolvedValue({ id: 'l1', price: 18000 });

    await service.update('l1', { price: 18000 }, 'u1', false);

    const data = prisma.listing.update.mock.calls[0][0].data;
    expect(data.price).toBe(18000);
    expect(data.previousPrice).toBe(25000);
    expect(notifications.notifyPriceDrop).toHaveBeenCalledWith('l1');
  });

  it('update should ignore an unchanged price', async () => {
    prisma.listing.findUnique.mockResolvedValue({
      id: 'l1',
      userId: 'u1',
      status: 'AVAILABLE',
      price: 100,
      previousPrice: 120,
    });

    await service.update('l1', { price: 100 }, 'u1', false);

    const data = prisma.listing.update.mock.calls[0][0].data;
    expect(data.price).toBeUndefined();
    expect(data.previousPrice).toBeUndefined();
  });

  it('findAll should paginate and apply price filters', async () => {
    prisma.$transaction.mockResolvedValue([[{ id: 'l1' }], 1]);

    const result = await service.findAll({
      page: 2,
      pageSize: 10,
      minPrice: 100,
      maxPrice: 500,
      sort: 'price_asc',
    });

    expect(result.pageCount).toBe(1);
    expect(result.total).toBe(1);
    const findManyArgs = prisma.listing.findMany.mock.calls[0][0];
    expect(findManyArgs.skip).toBe(10);
    expect(findManyArgs.where.price).toEqual({ gte: 100, lte: 500 });
    expect(findManyArgs.orderBy).toEqual({ price: 'asc' });
  });

  it('remove should throw for non-owner non-admin', async () => {
    prisma.listing.findUnique.mockResolvedValue({ id: 'l1', userId: 'owner' });

    await expect(service.remove('l1', 'u1', false)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('save should throw when listing does not exist', async () => {
    prisma.listing.findFirst.mockResolvedValue(null);

    await expect(service.save('unknown', 'u1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('unsave should disconnect user when listing exists', async () => {
    prisma.listing.findFirst.mockResolvedValue({ id: 'l1' });
    prisma.listing.update.mockResolvedValue({ id: 'l1' });

    const result = await service.unsave('l1', 'u1');

    expect(result).toEqual({ id: 'l1' });
    expect(prisma.listing.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { savedBy: { disconnect: { id: 'u1' } } },
    });
  });
});
