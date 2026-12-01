import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CategoriesService } from './categories.service';

jest.mock('../prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

describe('CategoriesService', () => {
  let service: CategoriesService;
  let prisma: any;

  const categoryInclude = {
    subcategories: {
      where: { active: true },
      orderBy: [{ order: 'asc' }, { label: 'asc' }],
      select: { id: true, slug: true, label: true, order: true },
    },
  };

  beforeEach(() => {
    prisma = {
      category: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        aggregate: jest.fn().mockResolvedValue({ _max: { order: null } }),
        count: jest.fn(),
        $transaction: jest.fn(),
      },
      subcategory: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        aggregate: jest.fn().mockResolvedValue({ _max: { order: null } }),
        count: jest.fn(),
      },
      listing: { count: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([]),
    };

    service = new CategoriesService(prisma);
  });

  it('create should derive a slug from the label and start at order 0', async () => {
    prisma.category.findUnique.mockResolvedValue(null);
    prisma.category.create.mockResolvedValue({ id: 'c1', slug: 'electronics' });

    await service.create({ label: 'Electronics' });

    expect(prisma.category.create).toHaveBeenCalledWith({
      data: { slug: 'electronics', label: 'Electronics', order: 0 },
    });
  });

  it('create should reject duplicate slugs', async () => {
    prisma.category.findUnique.mockResolvedValue({ id: 'c1' });

    await expect(
      service.create({ label: 'Electronics' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('update should block deactivation while non-archived listings exist', async () => {
    prisma.category.findUnique.mockResolvedValue({
      id: 'c1',
      active: true,
      _count: { listings: 2 },
    });
    prisma.listing.count.mockResolvedValue(2);

    await expect(
      service.update('c1', { active: false }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('update should allow deactivation when listings are archived only', async () => {
    prisma.category.findUnique.mockResolvedValue({
      id: 'c1',
      active: true,
      _count: { listings: 3 },
    });
    prisma.listing.count.mockResolvedValue(0);
    prisma.category.update.mockResolvedValue({ id: 'c1', active: false });

    const result = await service.update('c1', { active: false });

    expect(result).toEqual({ id: 'c1', active: false });
  });

  it('update should throw for a missing category', async () => {
    prisma.category.findUnique.mockResolvedValue(null);

    await expect(
      service.update('missing', { active: false }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('swapOrder should exchange the two order values', async () => {
    prisma.$transaction.mockResolvedValue([
      { id: 'a', order: 1 },
      { id: 'b', order: 4 },
    ]);
    prisma.category.update.mockResolvedValue({});

    await service.swapOrder('a', 'b');

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it('remove should soft-delete and block when listings exist', async () => {
    prisma.category.findUnique.mockResolvedValue({
      id: 'c1',
      _count: { listings: 1 },
    });

    await expect(service.remove('c1')).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.category.findUnique.mockResolvedValue({
      id: 'c1',
      _count: { listings: 0 },
    });
    prisma.category.update.mockResolvedValue({ id: 'c1', active: false });

    const result = await service.remove('c1');

    expect(result).toEqual({ ok: true });
    expect(prisma.category.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { active: false },
    });
  });

  it('createSubcategory should reject a slug that already exists', async () => {
    prisma.category.findUnique.mockResolvedValue({ id: 'cat1' });
    prisma.subcategory.findUnique.mockResolvedValue({ id: 's1' });

    await expect(
      service.createSubcategory('cat1', { label: 'Phones' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('createSubcategory should throw when the parent category is missing', async () => {
    prisma.category.findUnique.mockResolvedValue(null);

    await expect(
      service.createSubcategory('missing', { label: 'Phones' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('assertUsable should reject a subcategory from another category', async () => {
    prisma.category.findUnique.mockResolvedValue({ id: 'cat1', active: true });
    prisma.subcategory.findUnique.mockResolvedValue({
      id: 's1',
      active: true,
      categoryId: 'other-cat',
    });

    await expect(service.assertUsable('cat1', 's1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('assertUsable should pass for a matching active pair', async () => {
    prisma.category.findUnique.mockResolvedValue({ id: 'cat1', active: true });
    prisma.subcategory.findUnique.mockResolvedValue({
      id: 's1',
      active: true,
      categoryId: 'cat1',
    });

    await expect(service.assertUsable('cat1', 's1')).resolves.toBeUndefined();
  });
});
