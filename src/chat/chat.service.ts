import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma.service';
import { randomUUID } from 'crypto';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async createRoom(listingId: string, requestingUserId: string) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      select: { id: true, userId: true },
    });

    if (!listing) {
      throw new NotFoundException('Listing not found');
    }

    if (listing.userId === requestingUserId) {
      throw new BadRequestException(
        'You cannot start a chat on your own listing',
      );
    }
    const existingRoom = await this.prisma.chatRoom.findFirst({
      where: {
        forListingId: listingId,
        users: {
          every: {
            id: { in: [requestingUserId, listing.userId] },
          },
        },
      },
      include: {
        users: { select: { id: true, name: true, image: true } },
        forListing: {
          select: {
            id: true,
            userId: true,
            title: true,
            url: true,
            price: true,
            discountedPrice: true,
            status: true,
            pictures: {
              orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
              select: { id: true, url: true, order: true },
            },
          },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (existingRoom) {
      return { room: existingRoom, existed: true };
    }

    const room = await this.prisma.chatRoom.create({
      data: {
        id: randomUUID(),
        forListingId: listingId,
        users: {
          connect: [{ id: requestingUserId }, { id: listing.userId }],
        },
      },
      include: {
        users: { select: { id: true, name: true, image: true } },
        forListing: {
          select: {
            id: true,
            userId: true,
            title: true,
            url: true,
            price: true,
            discountedPrice: true,
            status: true,
            pictures: {
              orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
              select: { id: true, url: true, order: true },
            },
          },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    // Let the seller's open chat lists pick up the new conversation live
    this.eventEmitter.emit('chat.room-created', {
      room,
      sellerId: listing.userId,
      buyerId: requestingUserId,
    });

    return { room, existed: false };
  }

  async getRoomsForUser(userId: string) {
    const rooms = await this.prisma.chatRoom.findMany({
      where: { users: { some: { id: userId } } },
      take: 200,
      include: {
        users: { select: { id: true, name: true, image: true } },
        forListing: {
          select: {
            id: true,
            userId: true,
            title: true,
            url: true,
            price: true,
            discountedPrice: true,
            status: true,
            pictures: {
              orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
              select: { id: true, url: true, order: true },
            },
          },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    return rooms.sort((a, b) => {
      const aDate = a.messages[0]?.createdAt ?? new Date(0);
      const bDate = b.messages[0]?.createdAt ?? new Date(0);
      return bDate.getTime() - aDate.getTime();
    });
  }

  /**
   * Cursor-paginated message history: returns the latest `limit` messages
   * before `before` (ISO date), oldest-first, plus whether more exist.
   */
  async getMessageHistory(
    chatRoomId: string,
    userId: string,
    opts?: { before?: string; limit?: number },
  ) {
    const isUserInRoom = await this.isUserInRoom(chatRoomId, userId);
    if (!isUserInRoom) {
      throw new ForbiddenException(
        'You are not a participant in this chat room',
      );
    }

    // Viewing history marks the room as read
    await this.markRoomRead(chatRoomId, userId);

    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 100);
    const messages = await this.prisma.message.findMany({
      select: {
        id: true,
        byUserId: true,
        content: true,
        createdAt: true,
      },
      where: {
        chatRoomId,
        ...(opts?.before ? { createdAt: { lt: new Date(opts.before) } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
    });

    const hasMore = messages.length > limit;
    const page = messages.slice(0, limit).reverse();

    return {
      messages: page,
      hasMore,
      oldestCursor: page[0]?.createdAt?.toISOString() ?? null,
    };
  }

  /** Upserts the user's read marker for a room. */
  async markRoomRead(chatRoomId: string, userId: string) {
    await this.prisma.lastRead.upsert({
      where: { userId_chatRoomId: { userId, chatRoomId } },
      update: { lastReadAt: new Date() },
      create: { userId, chatRoomId, lastReadAt: new Date() },
    });
  }

  /** Unread message counts per room for a user (messages after lastRead, excluding own). */
  async getUnreadCounts(userId: string): Promise<Record<string, number>> {
    const memberships = await this.prisma.chatRoom.findMany({
      where: { users: { some: { id: userId } } },
      select: {
        id: true,
        messages: {
          where: { byUserId: { not: userId } },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        },
      },
    });

    const lastReads = await this.prisma.lastRead.findMany({
      where: { userId },
      select: { chatRoomId: true, lastReadAt: true },
    });
    const readAt = new Map(
      lastReads.map((read) => [read.chatRoomId, read.lastReadAt]),
    );

    const counts: Record<string, number> = {};
    for (const room of memberships) {
      const since = readAt.get(room.id);
      const count = since
        ? room.messages.filter((m) => m.createdAt > since).length
        : room.messages.length;
      if (count > 0) {
        counts[room.id] = count;
      }
    }
    return counts;
  }

  async saveMessage(chatRoomId: string, byUserId: string, content: string) {
    const message = await this.prisma.message.create({
      data: {
        id: randomUUID(),
        content,
        byUserId,
        chatRoomId,
      },
    });

    // Push notifications are handled by the gateway (which knows who is
    // online / in the room) via notifyOfflineRecipients.

    return message;
  }

  async isUserInRoom(chatRoomId: string, userId: string): Promise<boolean> {
    const room = await this.prisma.chatRoom.findFirst({
      where: {
        id: chatRoomId,
        users: { some: { id: userId } },
      },
    });
    return !!room;
  }

  async getRoomMembers(chatRoomId: string) {
    return this.prisma.chatRoom.findUnique({
      where: { id: chatRoomId },
      select: { users: { select: { id: true, name: true } } },
    });
  }

  /** Pushes new-message notifications only to the given (offline) recipients. */
  async notifyOfflineRecipients(
    chatRoomId: string,
    senderUserId: string,
    content: string,
    recipientIds: string[],
  ) {
    if (recipientIds.length === 0) return;
    return this.notificationsService.notifyNewMessageRecipients(
      chatRoomId,
      senderUserId,
      content,
      recipientIds,
    );
  }
}
