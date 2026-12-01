import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { AuditService } from '../audit/audit.service';
import { CreateReportDto, ReportTargetType } from './dto/report.dto';
import { randomUUID } from 'crypto';

const TARGET_HISTORY_LIMIT = 200;

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async create(dto: CreateReportDto, reporterId: string) {
    const target = await this.findTarget(dto.targetType, dto.targetId);
    if (!target) {
      throw new BadRequestException('Reported target does not exist');
    }

    // A user cannot report themselves
    const ownerId =
      dto.targetType === ReportTargetType.LISTING
        ? ((target as unknown as { userId: string }).userId as string | undefined)
        : dto.targetType === ReportTargetType.USER
          ? (target as { id: string }).id
          : null;
    if (ownerId && ownerId === reporterId) {
      throw new BadRequestException('You cannot report your own content');
    }

    // A duplicate open report for the same target by the same user is a no-op
    const existing = await this.prisma.report.findFirst({
      where: {
        targetType: dto.targetType,
        targetId: dto.targetId,
        reportedById: reporterId,
        status: 'OPEN',
      },
    });
    if (existing) {
      return existing;
    }

    return this.prisma.report.create({
      data: {
        id: randomUUID(),
        targetType: dto.targetType,
        targetId: dto.targetId,
        reportedById: reporterId,
        reasonCategory: dto.reasonCategory,
        reason: dto.reason ?? '',
      },
    });
  }

  async findAllForAdmin(status?: string) {
    const reports = await this.prisma.report.findMany({
      where: status && status !== 'ALL' ? { status: status as any } : {},
      orderBy: { createdAt: 'desc' },
      include: {
        reportedBy: { select: { id: true, name: true, email: true } },
        resolvedBy: { select: { id: true, name: true } },
      },
      take: TARGET_HISTORY_LIMIT,
    });

    // Batched live snapshots per target type
    const listingIds = reports
      .filter((r) => r.targetType === 'LISTING')
      .map((r) => r.targetId);
    const userIds = reports
      .filter((r) => r.targetType === 'USER')
      .map((r) => r.targetId);
    const chatIds = reports
      .filter((r) => r.targetType === 'CHAT')
      .map((r) => r.targetId);

    const [listings, users, chats] = await Promise.all([
      listingIds.length
        ? this.prisma.listing.findMany({
            where: { id: { in: listingIds } },
            select: {
              id: true,
              title: true,
              price: true,
              status: true,
              viewCount: true,
              createdAt: true,
              user: { select: { id: true, name: true } },
              category: { select: { label: true } },
              pictures: {
                orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
                take: 1,
                select: { url: true },
              },
            },
          })
        : Promise.resolve([]),
      userIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: {
              id: true,
              name: true,
              email: true,
              image: true,
              role: true,
              banned: true,
              banReason: true,
              createdAt: true,
              _count: {
                select: { listings: { where: { status: { notIn: ['ARCHIVED'] } } } },
              },
            },
          })
        : Promise.resolve([]),
      chatIds.length
        ? this.prisma.chatRoom.findMany({
            where: { id: { in: chatIds } },
            select: {
              id: true,
              users: { select: { id: true, name: true, image: true } },
              forListing: {
                select: {
                  id: true,
                  title: true,
                  url: true,
                  price: true,
                  pictures: {
                    orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
                    take: 1,
                    select: { url: true },
                  },
                },
              },
              _count: { select: { messages: true } },
              messages: {
                orderBy: { createdAt: 'desc' },
                take: 1,
                select: { content: true, createdAt: true, byUserId: true },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    const listingById = new Map<string, (typeof listings)[number]>(
      listings.map((l): [string, (typeof listings)[number]] => [l.id, l]),
    );
    const userById = new Map<string, (typeof users)[number]>(
      users.map((u): [string, (typeof users)[number]] => [u.id, u]),
    );
    const chatById = new Map<string, (typeof chats)[number]>(
      chats.map((c): [string, (typeof chats)[number]] => [c.id, c]),
    );

    // Per-target and per-reporter histories
    const targetIds = [...new Set(reports.map((r) => `${r.targetType}:${r.targetId}`))];
    const reporterIds = [...new Set(reports.map((r) => r.reportedById))];

    const [targetGroups, reporterGroups] = await Promise.all([
      this.prisma.report.groupBy({
        by: ['targetType', 'targetId'],
        where: {
          OR: targetIds.map((key) => {
            const [targetType, targetId] = key.split(':');
            return { targetType: targetType as any, targetId };
          }),
        },
        _count: { _all: true },
      }),
      this.prisma.report.groupBy({
        by: ['reportedById'],
        where: { reportedById: { in: reporterIds } },
        _count: { _all: true },
      }),
    ]);

    const targetHistory = new Map<string, { total: number }>(
      targetGroups.map(
        (g): [string, { total: number }] => [
          `${g.targetType}:${g.targetId}`,
          { total: g._count._all },
        ],
      ),
    );
    const reporterHistory = new Map<string, number>(
      reporterGroups.map(
        (g): [string, number] => [g.reportedById, g._count._all],
      ),
    );

    return reports.map((report) => {
      const key = `${report.targetType}:${report.targetId}`;
      return {
        ...report,
        target:
          report.targetType === 'LISTING'
            ? (listingById.get(report.targetId) ?? null)
            : report.targetType === 'USER'
              ? (userById.get(report.targetId) ?? null)
              : (chatById.get(report.targetId) ?? null),
        targetReports: targetHistory.get(key) ?? { total: 1 },
        reporterReports: { total: reporterHistory.get(report.reportedById) ?? 1 },
      };
    });
  }

  /**
   * Admin-only, read-only transcript of a reported chat room. Bypasses the
   * membership check that normal users are subject to.
   */
  async getChatTranscript(chatRoomId: string, admin: { id: string; role: string }) {
    if (admin.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can view chat transcripts');
    }

    const room = await this.prisma.chatRoom.findUnique({
      where: { id: chatRoomId },
      select: {
        id: true,
        users: { select: { id: true, name: true, image: true } },
        forListing: {
          select: {
            id: true,
            title: true,
            url: true,
            price: true,
            pictures: {
              orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
              take: 1,
              select: { url: true },
            },
          },
        },
        messages: {
          orderBy: { createdAt: 'asc' },
          take: 200,
          select: {
            byUserId: true,
            byUser: { select: { name: true } },
            content: true,
            createdAt: true,
          },
        },
      },
    });
    if (!room) throw new NotFoundException('Chat room not found');

    return room;
  }

  /**
   * Resolves a report. When actioned, the admin can attach a note; the actual
   * enforcement (archiving the listing, banning the user) happens through the
   * dedicated endpoints and is recorded in the audit log there.
   */
  async resolve(
    id: string,
    status: 'DISMISSED' | 'ACTIONED',
    admin: { id: string; role: string },
    actionNote?: string,
  ) {
    if (admin.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can resolve reports');
    }
    const report = await this.prisma.report.findUnique({ where: { id } });
    if (!report) throw new NotFoundException('Report not found');
    if (report.status !== 'OPEN') {
      throw new BadRequestException('Report has already been resolved');
    }

    const updated = await this.prisma.report.update({
      where: { id },
      data: {
        status,
        actionNote: actionNote ?? null,
        resolvedById: admin.id,
      },
    });

    await this.auditService.record({
      adminId: admin.id,
      action: status === 'ACTIONED' ? 'report.actioned' : 'report.dismissed',
      targetType: 'report',
      targetId: id,
      detail: {
        reportTarget: report.targetType,
        reportTargetId: report.targetId,
        note: actionNote ?? null,
      },
    });

    return updated;
  }

  private async findTarget(targetType: ReportTargetType, targetId: string) {
    switch (targetType) {
      case ReportTargetType.LISTING:
        return this.prisma.listing.findUnique({
          where: { id: targetId },
          select: { id: true, userId: true, status: true },
        });
      case ReportTargetType.USER:
        return this.prisma.user.findUnique({
          where: { id: targetId },
          select: { id: true, banned: true },
        });
      case ReportTargetType.CHAT:
        return this.prisma.chatRoom.findUnique({
          where: { id: targetId },
          select: { id: true },
        });
    }
  }
}
