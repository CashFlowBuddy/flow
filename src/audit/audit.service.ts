import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Fire-and-forget audit trail write. Never throws. */
  async record(params: {
    adminId: string;
    action: string;
    targetType: string;
    targetId: string;
    detail?: Record<string, unknown> | string | null;
  }): Promise<void> {
    try {
      await this.prisma.adminAction.create({
        data: {
          adminId: params.adminId,
          action: params.action,
          targetType: params.targetType,
          targetId: params.targetId,
          detail:
            params.detail == null
              ? null
              : typeof params.detail === 'string'
                ? params.detail
                : JSON.stringify(params.detail),
        },
      });
    } catch {
      // The audit log must never break the action it is recording
    }
  }

  async list(take = 100) {
    return this.prisma.adminAction.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(take, 200),
      include: {
        admin: { select: { id: true, name: true, email: true } },
      },
    });
  }
}
