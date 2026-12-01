import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateOfferDto } from './dto/create-offer.dto';
import { randomUUID } from 'crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';

@Injectable()
export class OffersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async create(dto: CreateOfferDto, buyerId: string) {
    const room = await this.prisma.chatRoom.findUnique({
      where: { id: dto.chatRoomId },
      include: {
        users: { select: { id: true } },
        forListing: {
          select: { id: true, userId: true, status: true, price: true, title: true },
        },
      },
    });
    if (!room) throw new NotFoundException('Chat room not found');
    if (!room.users.some((user) => user.id === buyerId)) {
      throw new ForbiddenException('You are not a participant in this chat');
    }
    const listing = room.forListing;
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.userId === buyerId) {
      throw new BadRequestException('You cannot make an offer on your own listing');
    }
    if (listing.status !== 'AVAILABLE' && listing.status !== 'FROZEN') {
      throw new BadRequestException('This listing is no longer active');
    }
    if (dto.amount >= listing.price) {
      throw new BadRequestException(
        'Your offer is at or above the asking price — just message the seller instead',
      );
    }

    const existingPending = await this.prisma.offer.findFirst({
      where: { chatRoomId: dto.chatRoomId, buyerId, status: 'PENDING' },
    });
    if (existingPending) {
      throw new BadRequestException(
        'You already have a pending offer in this chat — wait for a response or withdraw it',
      );
    }

    const offer = await this.prisma.offer.create({
      data: {
        id: randomUUID(),
        chatRoomId: dto.chatRoomId,
        listingId: listing.id,
        buyerId,
        amount: dto.amount,
      },
      include: {
        buyer: { select: { id: true, name: true, image: true } },
      },
    });

    this.eventEmitter.emit('offer.created', {
      offer,
      chatRoomId: dto.chatRoomId,
      sellerId: listing.userId,
      buyerId,
    });
    void this.notificationsService.notifyOffer(listing.userId, {
      title: 'New offer!',
      body: `${offer.buyer?.name ?? 'A buyer'} offered ${Math.round(dto.amount)} Ft for "${listing.title}"`,
    });

    return offer;
  }

  async findByRoom(chatRoomId: string, userId: string) {
    const inRoom = await this.prisma.chatRoom.findFirst({
      where: { id: chatRoomId, users: { some: { id: userId } } },
    });
    if (!inRoom) {
      throw new ForbiddenException('You are not a participant in this chat');
    }
    return this.prisma.offer.findMany({
      where: { chatRoomId },
      orderBy: { createdAt: 'asc' },
      include: { buyer: { select: { id: true, name: true, image: true } } },
    });
  }

  async respond(
    offerId: string,
    action: 'accept' | 'decline',
    userId: string,
    isAdmin = false,
  ) {
    const offer = await this.prisma.offer.findUnique({
      where: { id: offerId },
      include: {
        listing: { select: { id: true, userId: true, status: true } },
        chatRoom: { select: { id: true } },
      },
    });
    if (!offer) throw new NotFoundException('Offer not found');
    if (offer.status !== 'PENDING') {
      throw new BadRequestException('This offer has already been resolved');
    }
    if (offer.listing.status !== 'AVAILABLE' && offer.listing.status !== 'FROZEN') {
      throw new BadRequestException('This listing is no longer active');
    }

    // A buyer's offer is answered by the seller; a seller's counteroffer is
    // answered by the buyer it was made to.
    const isSeller = offer.listing.userId === userId || isAdmin;
    const isCounter = offer.counteredById != null;
    if (isCounter ? offer.buyerId !== userId : !isSeller) {
      throw new ForbiddenException(
        isCounter
          ? 'Only the buyer can respond to a counteroffer'
          : 'Only the seller can respond to an offer',
      );
    }

    const status = action === 'accept' ? 'ACCEPTED' : 'DECLINED';
    const updated = await this.prisma.offer.update({
      where: { id: offerId },
      data: { status, respondedAt: new Date() },
      include: { buyer: { select: { id: true, name: true, image: true } } },
    });

    this.eventEmitter.emit('offer.updated', {
      offer: updated,
      chatRoomId: offer.chatRoom.id,
      buyerId: offer.buyerId,
    });

    if (action === 'accept') {
      void this.auditService.record({
        adminId: userId,
        action: 'offer.accepted',
        targetType: 'offer',
        targetId: offerId,
        detail: { listingId: offer.listing.id, amount: offer.amount, counter: isCounter },
      });
      if (isCounter) {
        // The seller made this counteroffer — notify them it was accepted
        void this.notificationsService.notifyOffer(offer.counteredById!, {
          title: 'Counteroffer accepted!',
          body: `${updated.buyer?.name ?? 'The buyer'} accepted your ${Math.round(offer.amount)} Ft counteroffer — agree on the handover in the chat.`,
        });
      } else {
        void this.notificationsService.notifyOffer(offer.buyerId, {
          title: 'Offer accepted!',
          body: `Your offer of ${Math.round(offer.amount)} Ft was accepted — agree on the handover in the chat.`,
        });
      }
    }

    return updated;
  }

  /**
   * Seller counters a pending buyer offer: the original is marked COUNTERED
   * and a new PENDING offer is created for the same buyer at the new amount.
   */
  async counter(offerId: string, amount: number, userId: string, isAdmin = false) {
    const offer = await this.prisma.offer.findUnique({
      where: { id: offerId },
      include: {
        listing: {
          select: { id: true, userId: true, status: true, title: true, price: true },
        },
        chatRoom: { select: { id: true } },
      },
    });
    if (!offer) throw new NotFoundException('Offer not found');
    if (offer.listing.userId !== userId && !isAdmin) {
      throw new ForbiddenException('Only the seller can counter an offer');
    }
    if (offer.status !== 'PENDING') {
      throw new BadRequestException('This offer has already been resolved');
    }
    if (offer.listing.status !== 'AVAILABLE' && offer.listing.status !== 'FROZEN') {
      throw new BadRequestException('This listing is no longer active');
    }
    if (amount >= offer.listing.price) {
      throw new BadRequestException('A counteroffer must be below the asking price');
    }
    if (amount === offer.amount) {
      throw new BadRequestException('That is the same amount — accept the offer instead');
    }

    const countered = await this.prisma.offer.update({
      where: { id: offerId },
      data: { status: 'COUNTERED', respondedAt: new Date() },
    });

    const counterOffer = await this.prisma.offer.create({
      data: {
        id: randomUUID(),
        chatRoomId: offer.chatRoomId,
        listingId: offer.listingId,
        buyerId: offer.buyerId,
        counteredById: userId,
        amount,
      },
      include: { buyer: { select: { id: true, name: true, image: true } } },
    });

    this.eventEmitter.emit('offer.created', {
      offer: counterOffer,
      chatRoomId: offer.chatRoomId,
      sellerId: offer.listing.userId,
      buyerId: offer.buyerId,
    });

    // The original offer is now COUNTERED — tell everyone watching it
    this.eventEmitter.emit('offer.updated', {
      offer: countered,
      chatRoomId: offer.chatRoomId,
      buyerId: offer.buyerId,
    });

    void this.notificationsService.notifyOffer(offer.buyerId, {
      title: 'Counteroffer!',
      body: `The seller counters your ${Math.round(offer.amount)} Ft offer with ${Math.round(amount)} Ft for "${offer.listing.title}".`,
      data: { chatRoomId: offer.chatRoomId },
    });

    void this.auditService.record({
      adminId: userId,
      action: 'offer.countered',
      targetType: 'offer',
      targetId: offerId,
      detail: { originalAmount: countered.amount, counterAmount: amount },
    });

    return counterOffer;
  }

  async withdraw(offerId: string, userId: string) {
    const offer = await this.prisma.offer.findUnique({ where: { id: offerId } });
    if (!offer) throw new NotFoundException('Offer not found');
    if (offer.buyerId !== userId) {
      throw new ForbiddenException('You can only withdraw your own offers');
    }
    if (offer.status !== 'PENDING') {
      throw new BadRequestException('This offer has already been resolved');
    }
    const updated = await this.prisma.offer.update({
      where: { id: offerId },
      data: { status: 'WITHDRAWN', respondedAt: new Date() },
      include: { buyer: { select: { id: true, name: true, image: true } } },
    });
    this.eventEmitter.emit('offer.updated', {
      offer: updated,
      chatRoomId: offer.chatRoomId,
      buyerId: offer.buyerId,
    });
    return updated;
  }
}
