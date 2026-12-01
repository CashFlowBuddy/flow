import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { UpdateUserDto } from './dto/update-user.dto';
import { PrismaService } from '../prisma.service';
import { AuditService } from '../audit/audit.service';
import { auth } from '../../lib/auth';
import { promises as fs } from 'fs';
import { join } from 'path';

/** Absolute path of the local avatar upload directory. */
const AVATAR_DIR = join(process.cwd(), 'uploads', 'avatars');

/**
 * A locally-uploaded image is always a flat UUID filename under
 * /uploads/avatars (see users.controller.ts). Must match the pattern in
 * UpdateUserDto — kept in sync by the dto's comment.
 */
const LOCAL_IMAGE_URL_PATTERN = /^\/uploads\/avatars\/[A-Za-z0-9._-]+$/;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async findAll() {
    return this.prisma.user.findMany({
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        role: true,
        banned: true,
        banReason: true,
        createdAt: true,
      },
    });
  }

  /** Admin-only role change. */
  async updateRole(id: string, role?: 'USER' | 'ADMIN') {
    if (!role || (role !== 'USER' && role !== 'ADMIN')) {
      throw new BadRequestException('Role must be USER or ADMIN');
    }
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return this.prisma.user.update({
      where: { id },
      data: { role },
      select: { id: true, name: true, email: true, role: true },
    });
  }

  /**
   * Bans a user through the better-auth admin plugin (which revokes their
   * sessions), archives all their non-archived listings, and writes the
   * audit trail.
   */
  async banUser(userId: string, reason: string, adminId: string, cookie?: string) {
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, banned: true },
    });
    if (!target) throw new NotFoundException('User not found');
    if (target.banned) {
      throw new ForbiddenException('User is already banned');
    }

    const headers = new Headers(cookie ? { cookie } : {});
    await auth.api.banUser({
      body: { userId, banReason: reason },
      headers,
    });

    const archived = await this.prisma.listing.updateMany({
      where: { userId, status: { notIn: ['ARCHIVED'] } },
      data: { status: 'ARCHIVED', statusReason: `Account banned: ${reason}` },
    });

    await this.auditService.record({
      adminId,
      action: 'user.ban',
      targetType: 'user',
      targetId: userId,
      detail: { reason, listingsArchived: archived.count },
    });

    return { ok: true, listingsArchived: archived.count };
  }

  /** Lifts a ban through the admin plugin. */
  async unbanUser(userId: string, adminId: string, cookie?: string) {
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, banned: true },
    });
    if (!target) throw new NotFoundException('User not found');
    if (!target.banned) {
      throw new ForbiddenException('User is not banned');
    }

    const headers = new Headers(cookie ? { cookie } : {});
    await auth.api.unbanUser({
      body: { userId },
      headers,
    });

    await this.auditService.record({
      adminId,
      action: 'user.unban',
      targetType: 'user',
      targetId: userId,
    });

    return { ok: true };
  }

  /**
   * Estimates how quickly the seller replies: median time between the other
   * participant's message and the seller's next message across their chats.
   */
  async getResponseTime(userId: string): Promise<{ label: string | null }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const messages = await this.prisma.message.findMany({
      where: { chatRoom: { users: { some: { id: userId } } } },
      orderBy: { createdAt: 'asc' },
      take: 300,
      select: { chatRoomId: true, byUserId: true, createdAt: true },
    });

    const deltas: number[] = [];
    for (let i = 1; i < messages.length; i++) {
      const current = messages[i];
      const previous = messages[i - 1];
      if (
        current.byUserId === userId &&
        previous.byUserId !== userId &&
        previous.chatRoomId === current.chatRoomId
      ) {
        const delta = current.createdAt.getTime() - previous.createdAt.getTime();
        // Ignore unrealistic gaps (e.g. days-old unanswered pings)
        if (delta > 0 && delta < 14 * 24 * 60 * 60 * 1000) {
          deltas.push(delta);
        }
      }
    }

    if (deltas.length === 0) {
      return { label: null };
    }

    deltas.sort((a, b) => a - b);
    const median = deltas[Math.floor(deltas.length / 2)];

    const label =
      median < 60 * 60 * 1000
        ? 'Usually replies within an hour'
        : median < 24 * 60 * 60 * 1000
          ? `Usually replies in ~${Math.max(Math.round(median / (60 * 60 * 1000)), 1)} h`
          : `Usually replies in ~${Math.round(median / (24 * 60 * 60 * 1000))} d`;

    return { label };
  }

  async getAdminStats() {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [
      users,
      listingsTotal,
      pending,
      available,
      sold,
      newThisWeek,
      chatRooms,
      messagesThisWeek,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.listing.count(),
      this.prisma.listing.count({ where: { status: 'PENDING' } }),
      this.prisma.listing.count({ where: { status: 'AVAILABLE' } }),
      this.prisma.listing.count({ where: { status: 'SOLD' } }),
      this.prisma.listing.count({ where: { createdAt: { gte: weekAgo } } }),
      this.prisma.chatRoom.count(),
      this.prisma.message.count({ where: { createdAt: { gte: weekAgo } } }),
    ]);

    return {
      users,
      listingsTotal,
      pending,
      available,
      sold,
      newThisWeek,
      chatRooms,
      messagesThisWeek,
    };
  }

  async findOne(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        image: true,
        createdAt: true,
        listings: {
          where: { status: { in: ['AVAILABLE', 'FROZEN', 'SOLD'] } },
          orderBy: { createdAt: 'desc' },
          include: {
            pictures: true,
            user: { select: { id: true, name: true, image: true } },
          },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async findMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { listings: true, savedListings: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const { ...rest } = user;
    return rest;
  }

  async update(id: string, dto: UpdateUserDto, requesterId: string) {
    const requester = await this.prisma.user.findUnique({
      where: { id: requesterId },
      select: { role: true },
    });

    const isAdmin = requester?.role === 'ADMIN';
    if (id !== requesterId && !isAdmin) {
      throw new ForbiddenException('You can only update your own profile');
    }

    if (dto.role && !isAdmin) {
      throw new ForbiddenException('Only admins can change user role');
    }

    return this.prisma.user.update({
      where: { id },
      data: dto,
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        role: true,
        createdAt: true,
      },
    });
  }

  async uploadAvatar(id: string, requesterId: string, imageUrl: string) {
    if (id !== requesterId)
      throw new ForbiddenException('You can only update your own profile');

    const existingUser = await this.prisma.user.findUnique({
      where: { id },
      select: { image: true },
    });

    if (!existingUser) throw new NotFoundException('User not found');

    const updatedUser = await this.prisma.user.update({
      where: { id },
      data: { image: imageUrl },
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        role: true,
        createdAt: true,
      },
    });

    if (
      existingUser.image &&
      LOCAL_IMAGE_URL_PATTERN.test(existingUser.image)
    ) {
      // Only unlink files that match the safe local avatar pattern; the
      // resolved path is additionally pinned inside the uploads directory
      // so a poisoned DB value can never reach the filesystem.
      const oldFileName = existingUser.image.split('/').pop()!;
      if (oldFileName && oldFileName !== '.' && oldFileName !== '..') {
        const oldFilePath = join(AVATAR_DIR, oldFileName);
        if (oldFilePath.startsWith(AVATAR_DIR + '/')) {
          try {
            await fs.unlink(oldFilePath);
          } catch {
            // Ignore missing files and keep API response successful.
          }
        }
      }
    }

    return updatedUser;
  }

  async remove(id: string, requesterId: string) {
    const requester = await this.prisma.user.findUnique({
      where: { id: requesterId },
      select: { role: true },
    });

    const isAdmin = requester?.role === 'ADMIN';
    if (id !== requesterId && !isAdmin) {
      throw new ForbiddenException('You can only delete your own account');
    }

    return this.prisma.user.delete({ where: { id } });
  }
}
