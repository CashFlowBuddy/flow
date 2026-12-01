import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ReportsService } from './reports.service';

jest.mock('../prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

describe('ReportsService', () => {
  let service: ReportsService;
  let prisma: any;
  let audit: any;

  beforeEach(() => {
    prisma = {
      report: {
        create: jest.fn().mockResolvedValue({ id: 'r1' }),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({ id: 'r1', status: 'DISMISSED' }),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      listing: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      user: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      chatRoom: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    };
    audit = {
      record: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([]),
    };

    service = new ReportsService(prisma, audit);
  });

  it('create should reject self reports of a listing', async () => {
    prisma.listing.findUnique.mockResolvedValue({ id: 'l1', userId: 'u1' });

    await expect(
      service.create(
        { targetType: 'LISTING' as any, targetId: 'l1', reason: 'scam' },
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('create should reject self reports of a user', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'u1', banned: false });

    await expect(
      service.create(
        { targetType: 'USER' as any, targetId: 'u1', reason: 'me' },
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('create should allow reporting someone else', async () => {
    prisma.listing.findUnique.mockResolvedValue({ id: 'l1', userId: 'seller' });
    prisma.report.findFirst.mockResolvedValue(null);

    const result = await service.create(
      {
        targetType: 'LISTING' as any,
        targetId: 'l1',
        reasonCategory: 'SCAM' as any,
        reason: 'scam',
      },
      'buyer',
    );

    expect(result).toEqual({ id: 'r1' });
    expect(prisma.report.create).toHaveBeenCalled();
  });

  it('create should deduplicate an open report by the same reporter', async () => {
    prisma.listing.findUnique.mockResolvedValue({ id: 'l1', userId: 'seller' });
    prisma.report.findFirst.mockResolvedValue({ id: 'existing' });

    const result = await service.create(
      {
        targetType: 'LISTING' as any,
        targetId: 'l1',
        reasonCategory: 'SCAM' as any,
      },
      'buyer',
    );

    expect(result).toEqual({ id: 'existing' });
    expect(prisma.report.create).not.toHaveBeenCalled();
  });

  it('create should reject unknown targets', async () => {
    prisma.listing.findUnique.mockResolvedValue(null);

    await expect(
      service.create(
        { targetType: 'LISTING' as any, targetId: 'missing', reason: 'x' },
        'buyer',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('resolve should block non-admins', async () => {
    await expect(
      service.resolve('r1', 'DISMISSED', { id: 'u1', role: 'USER' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('resolve should block already-resolved reports', async () => {
    prisma.report.findUnique.mockResolvedValue({ id: 'r1', status: 'ACTIONED' });

    await expect(
      service.resolve('r1', 'DISMISSED', { id: 'admin1', role: 'ADMIN' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('resolve should update and audit', async () => {
    prisma.report.findUnique.mockResolvedValue({
      id: 'r1',
      status: 'OPEN',
      targetType: 'LISTING',
      targetId: 'l1',
    });

    const result = await service.resolve('r1', 'DISMISSED', {
      id: 'admin1',
      role: 'ADMIN',
    }, 'looked fine');

    expect(result).toEqual({ id: 'r1', status: 'DISMISSED' });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'report.dismissed' }),
    );
  });
});
