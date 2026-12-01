import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { DevicePlatform } from '../../generated/prisma/enums';
import { PrismaService } from '../prisma.service';
import { RegisterExpoPushTokenDto } from './dto/register-expo-push-token.dto';
import { randomUUID } from 'crypto';

type ExpoPushResponse = {
  data?: Array<{
    status: 'ok' | 'error';
    details?: { error?: string };
  }>;
};

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private readonly expoPushUrl = 'https://exp.host/--/api/v2/push/send';

  constructor(private readonly prisma: PrismaService) {}

  async registerExpoPushToken(
    sessionUserId: string,
    dto: RegisterExpoPushTokenDto,
  ) {
    const targetUserId = dto.userId ?? sessionUserId;
    if (targetUserId !== sessionUserId) {
      throw new ForbiddenException(
        'You can only register push tokens for yourself',
      );
    }

    const platform = this.toPlatformEnum(dto.platform);

    const token = await this.prisma.expoPushToken.upsert({
      where: {
        userId_expoPushToken: {
          userId: targetUserId,
          expoPushToken: dto.expoPushToken,
        },
      },
      create: {
        id: randomUUID(),
        userId: targetUserId,
        expoPushToken: dto.expoPushToken,
        platform,
        active: true,
        lastSeenAt: new Date(),
      },
      update: {
        platform,
        active: true,
        lastSeenAt: new Date(),
      },
      select: {
        id: true,
        userId: true,
        expoPushToken: true,
        platform: true,
        active: true,
        createdAt: true,
        updatedAt: true,
        lastSeenAt: true,
      },
    });

    return token;
  }

  /**
   * Notifies every user who saved a listing (except its owner) that the price
   * dropped. Fire-and-forget; errors are logged, never thrown.
   */
  async notifyPriceDrop(listingId: string) {
    try {
      const listing = await this.prisma.listing.findUnique({
        where: { id: listingId },
        select: {
          id: true,
          title: true,
          url: true,
          price: true,
          previousPrice: true,
          userId: true,
          savedBy: { select: { id: true } },
        },
      });
      if (!listing || listing.previousPrice == null) return;

      const recipientIds = listing.savedBy
        .map((user) => user.id)
        .filter((id) => id !== listing.userId);
      if (recipientIds.length === 0) return;

      const recipientTokens = await this.prisma.expoPushToken.findMany({
        where: { userId: { in: recipientIds }, active: true },
        select: { id: true, expoPushToken: true },
      });
      if (recipientTokens.length === 0) return;

      const price = listing.price;
      const was = listing.previousPrice as number;
      const messages = recipientTokens.map((token) => ({
        to: token.expoPushToken,
        sound: 'default',
        title: 'Price drop!',
        body: `${listing.title} is now ${Math.round(price)} Ft (was ${Math.round(was)} Ft).`,
        data: { listingUrl: listing.url, listingId: listing.id },
      }));

      await this.sendExpoPush(messages, recipientTokens);
    } catch (error) {
      this.logger.warn('Failed to send price drop notifications', error as Error);
    }
  }

  /** Generic one-recipient push (offers, bans, status changes). */
  async notifyOffer(
    userId: string,
    payload: { title: string; body: string; data?: Record<string, unknown> },
  ) {
    try {
      const tokens = await this.prisma.expoPushToken.findMany({
        where: { userId, active: true },
        select: { id: true, expoPushToken: true },
      });
      if (tokens.length === 0) return;

      const messages = tokens.map((token) => ({
        to: token.expoPushToken,
        sound: 'default' as const,
        title: payload.title,
        body: payload.body.slice(0, 160),
        data: payload.data ?? {},
      }));

      await this.sendExpoPush(messages, tokens);
    } catch (error) {
      this.logger.warn('Failed to send notification', error as Error);
    }
  }

  private async sendExpoPush(
    messages: Array<Record<string, unknown>>,
    tokens: Array<{ id: string; expoPushToken: string }>,
  ) {
    const response = await fetch(this.expoPushUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip, deflate',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(messages),
    });

    if (!response.ok) {
      const responseText = await response.text();
      this.logger.warn(
        `Expo push API error: ${response.status} ${responseText}`,
      );
      return;
    }

    const payload = (await response.json()) as ExpoPushResponse;
    const invalidTokenIds = (payload.data ?? [])
      .map((item, index) => {
        if (item.status !== 'error') {
          return null;
        }

        if (item.details?.error === 'DeviceNotRegistered') {
          return tokens[index]?.id ?? null;
        }

        return null;
      })
      .filter((id): id is string => Boolean(id));

    if (invalidTokenIds.length > 0) {
      await this.prisma.expoPushToken.updateMany({
        where: { id: { in: invalidTokenIds } },
        data: { active: false },
      });
    }
  }

  async notifyNewMessageRecipients(
    chatRoomId: string,
    senderUserId: string,
    content: string,
    recipientFilter?: string[],
  ) {
    try {
      const room = await this.prisma.chatRoom.findUnique({
        where: { id: chatRoomId },
        select: {
          users: {
            where: { id: { not: senderUserId } },
            select: { id: true },
          },
        },
      });

      let recipientIds = room?.users.map((user) => user.id) ?? [];
      if (recipientFilter) {
        const filter = new Set(recipientFilter);
        recipientIds = recipientIds.filter((id) => filter.has(id));
      }
      if (recipientIds.length === 0) {
        return;
      }

      const recipientTokens = await this.prisma.expoPushToken.findMany({
        where: {
          userId: { in: recipientIds },
          active: true,
        },
        select: {
          id: true,
          expoPushToken: true,
        },
      });

      if (recipientTokens.length === 0) {
        return;
      }

      const messages = recipientTokens.map((token) => ({
        to: token.expoPushToken,
        sound: 'default',
        title: 'New message',
        body: content.slice(0, 160),
        data: { chatRoomId },
      }));

      await this.sendExpoPush(messages, recipientTokens);
    } catch (error) {
      this.logger.warn(
        'Failed to send chat push notifications',
        error as Error,
      );
    }
  }

  private toPlatformEnum(platform: 'ios' | 'android'): DevicePlatform {
    return platform === 'ios' ? DevicePlatform.IOS : DevicePlatform.ANDROID;
  }
}
