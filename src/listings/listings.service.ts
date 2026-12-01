import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { CreateListingDto } from './dto/create-listing.dto';
import { UpdateListingDto } from './dto/update-listing.dto';
import { PrismaService } from '../prisma.service';
import { CategoriesService } from '../categories/categories.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditService } from '../audit/audit.service';
import { randomUUID } from 'crypto';

const LISTING_INCLUDE = {
  pictures: { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] as any },
  user: { select: { id: true, name: true, image: true } },
  category: { select: { id: true, slug: true, label: true } },
  subcategory: { select: { id: true, slug: true, label: true } },
} as const;

export type ListingSort = 'newest' | 'price_asc' | 'price_desc';

@Injectable()
export class ListingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly categoriesService: CategoriesService,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
  ) {}

  async create(dto: CreateListingDto, userId: string) {
    await this.categoriesService.assertUsable(
      dto.categoryId,
      dto.subcategoryId ?? null,
    );
    const id = randomUUID();
    const url =
      dto.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '') +
      '-' +
      id.slice(0, 8);
    return this.prisma.listing.create({
      data: {
        id,
        url,
        userId,
        title: dto.title,
        description: dto.description,
        categoryId: dto.categoryId,
        subcategoryId: dto.subcategoryId ?? null,
        price: dto.price,
        status: dto.draft ? 'DRAFT' : 'PENDING',
      },
      include: LISTING_INCLUDE,
    });
  }

  /**
   * Attaches each buyer's own accepted-offer price to listings, so the
   * agreed deal price follows them across browse, saved, and similar views.
   */
  private async attachAcceptedOfferPrices<
    T extends { id: string; acceptedOfferPrice?: number | null },
  >(listings: T[], userId?: string): Promise<T[]> {
    if (!userId || listings.length === 0) return listings;
    const offers = await this.prisma.offer.findMany({
      where: {
        listingId: { in: listings.map((listing) => listing.id) },
        buyerId: userId,
        status: 'ACCEPTED',
      },
      select: { listingId: true, amount: true, respondedAt: true },
      orderBy: { respondedAt: 'desc' },
    });
    const acceptedByListing = new Map<string, number>();
    for (const offer of offers) {
      if (!acceptedByListing.has(offer.listingId)) {
        acceptedByListing.set(offer.listingId, offer.amount);
      }
    }
    return listings.map((listing) => ({
      ...listing,
      acceptedOfferPrice: acceptedByListing.get(listing.id) ?? null,
    }));
  }

  async findAll(options: {
    category?: string;
    subcategory?: string;
    search?: string;
    sort?: ListingSort;
    minPrice?: number;
    maxPrice?: number;
    page?: number;
    pageSize?: number;
    userId?: string;
  }) {
    const {
      category,
      subcategory,
      search,
      sort = 'newest',
      minPrice,
      maxPrice,
      page = 1,
      pageSize = 24,
    } = options;

    const where: Record<string, any> = {
      status: { in: ['AVAILABLE', 'FROZEN'] },
      ...(category ? { category: { slug: category } } : {}),
      ...(subcategory ? { subcategory: { slug: subcategory } } : {}),
      ...(search
        ? {
            OR: [
              { title: { contains: search } },
              { description: { contains: search } },
            ],
          }
        : {}),
    };

    if (minPrice !== undefined || maxPrice !== undefined) {
      where.price = {
        ...(minPrice !== undefined ? { gte: minPrice } : {}),
        ...(maxPrice !== undefined ? { lte: maxPrice } : {}),
      };
    }

    const orderBy: Record<string, any> =
      sort === 'price_asc'
        ? { price: 'asc' }
        : sort === 'price_desc'
          ? { price: 'desc' }
          : { createdAt: 'desc' };

    const take = Math.min(Math.max(pageSize, 1), 50);
    const skip = Math.max(page - 1, 0) * take;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.listing.findMany({
        where,
        include: LISTING_INCLUDE,
        orderBy,
        skip,
        take,
      }),
      this.prisma.listing.count({ where }),
    ]);

    const withAccepted = await this.attachAcceptedOfferPrices(items, options.userId);

    return {
      items: withAccepted,
      total,
      page: Math.max(page, 1),
      pageSize: take,
      pageCount: Math.max(Math.ceil(total / take), 1),
    };
  }

  async findAllAdmin(status?: string, isAdmin: boolean = false) {
    if (!isAdmin) {
      throw new ForbiddenException('Only admins can view all listings');
    }
    return this.prisma.listing.findMany({
      where: {
        ...(status ? { status: status as any } : {}),
      },
      include: LISTING_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(idOrUrl: string, userId?: string) {
    const listing = await this.prisma.listing.findFirst({
      where: {
        OR: [{ id: idOrUrl }, { url: idOrUrl }],
      },
      include: {
        pictures: { orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] as any },
        category: { select: { id: true, slug: true, label: true } },
        subcategory: { select: { id: true, slug: true, label: true } },
        user: { select: { id: true, name: true, image: true, role: true } },
        _count: { select: { savedBy: true } },
        ...(userId
          ? {
              savedBy: { where: { id: userId }, select: { id: true } },
              offers: {
                where: { buyerId: userId, status: 'ACCEPTED' },
                orderBy: { respondedAt: 'desc' },
                take: 1,
                select: { amount: true, respondedAt: true },
              },
            }
          : {}),
      },
    });
    if (!listing) throw new NotFoundException('Listing not found');

    // Non-public statuses are only visible to their owner (drafts, pending
    // review) and admins (moderation states) — anyone else gets a plain 404.
    const publicStatuses = ['AVAILABLE', 'FROZEN', 'SOLD'];
    if (!publicStatuses.includes(listing.status)) {
      const isOwner = userId !== undefined && userId === listing.userId;
      let isAdmin = false;
      if (userId && !isOwner) {
        const requester = await this.prisma.user.findUnique({
          where: { id: userId },
          select: { role: true },
        });
        isAdmin = requester?.role === 'ADMIN';
      }
      if (!isOwner && !isAdmin) {
        throw new NotFoundException('Listing not found');
      }
    }

    // Fire-and-forget view counter (never blocks the response)
    void this.prisma.listing
      .update({ where: { id: listing.id }, data: { viewCount: { increment: 1 } } })
      .catch(() => undefined);

    const watchersCount = listing._count?.savedBy ?? 0;
    const acceptedOffer = listing.offers?.[0];
    const { _count, offers, ...rest } = listing;

    if (!userId) return { ...rest, watchersCount };

    const isSaved = listing.savedBy?.length > 0;
    const { savedBy, ...rest2 } = rest;
    return {
      ...rest2,
      isSaved,
      watchersCount,
      acceptedOfferPrice: acceptedOffer?.amount ?? null,
    };
  }

  /** Same active category, price within ±30%, excluding the listing itself. */
  async findSimilar(idOrUrl: string, userId?: string, take = 4) {
    const listing = await this.prisma.listing.findFirst({
      where: { OR: [{ id: idOrUrl }, { url: idOrUrl }] },
      select: { id: true, price: true, categoryId: true },
    });
    if (!listing) throw new NotFoundException('Listing not found');

    const similar = await this.prisma.listing.findMany({
      where: {
        id: { not: listing.id },
        status: { in: ['AVAILABLE', 'FROZEN'] },
        ...(listing.categoryId
          ? { categoryId: listing.categoryId }
          : {}),
        price: {
          gte: listing.price * 0.7,
          lte: listing.price * 1.3,
        },
      },
      include: LISTING_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take,
    });
    return this.attachAcceptedOfferPrices(similar, userId);
  }

  /** Owner bumps their listing back to the top of the browse grid. */
  async renew(id: string, userId: string) {
    const listing = await this.prisma.listing.findUnique({ where: { id } });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.userId !== userId) {
      throw new ForbiddenException('You can only renew your own listings');
    }
    if (listing.status !== 'AVAILABLE' && listing.status !== 'FROZEN') {
      throw new BadRequestException(
        'Only active listings can be renewed',
      );
    }
    return this.prisma.listing.update({
      where: { id },
      data: { createdAt: new Date() },
      include: LISTING_INCLUDE,
    });
  }

  async findByUser(userId: string) {
    return this.prisma.listing.findMany({
      where: { userId },
      include: LISTING_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
  }

  async update(
    id: string,
    dto: UpdateListingDto,
    userId: string,
    isAdmin: boolean = false,
  ) {
    const listing = await this.prisma.listing.findUnique({ where: { id } });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.userId !== userId && !isAdmin)
      throw new ForbiddenException('You can only edit your own listings');

    if (dto.status) {
      if (
        dto.status !== 'PENDING' &&
        listing.status === 'PENDING' &&
        !isAdmin
      ) {
        throw new ForbiddenException(
          'Only admins can change listings from pending status',
        );
      }
      if (
        dto.status === 'ARCHIVED' &&
        listing.status !== 'ARCHIVED' &&
        !isAdmin
      ) {
        throw new ForbiddenException('Only admins can archive listings');
      }
      if (listing.status === 'ARCHIVED' && !isAdmin) {
        throw new ForbiddenException(
          'Only admins can change listings from archived status',
        );
      }
      // Moderation/terminal states are admin-controlled: owners may flip
      // between AVAILABLE and DRAFT (unpublish), but FROZEN is a moderation
      // action and SOLD should only happen through the accepted-offer flow.
      if (
        !isAdmin &&
        (dto.status === 'FROZEN' ||
          (dto.status === 'SOLD' && listing.status !== 'SOLD'))
      ) {
        throw new ForbiddenException(
          'Only admins can set listings to frozen or sold',
        );
      }
    }

    const dataToUpdate: Record<string, any> = {};
    if (typeof dto.title === 'string') dataToUpdate.title = dto.title;
    if (typeof dto.description === 'string')
      dataToUpdate.description = dto.description;
    if (dto.categoryId) {
      await this.categoriesService.assertUsable(
        dto.categoryId,
        dto.subcategoryId ?? null,
      );
      dataToUpdate.categoryId = dto.categoryId;
      dataToUpdate.subcategoryId = dto.subcategoryId ?? null;
    } else if (dto.subcategoryId) {
      throw new BadRequestException('A subcategory requires a category');
    }

    let priceDropped = false;
    // Single-price model: the owner sets the asking price directly.
    // previousPrice preserves the original "was" of the current reduction
    // story: dropping further keeps the highest "was", and a raise that
    // stays below it only moves the price — the strikethrough survives.
    if (typeof dto.price === 'number' && dto.price !== listing.price) {
      if (dto.price < listing.price) {
        // Price drop — remember the highest "was" seen in this streak
        const existingWas = listing.previousPrice ?? listing.price;
        dataToUpdate.previousPrice = Math.max(existingWas, listing.price);
        dataToUpdate.priceChangedAt = new Date();
        dataToUpdate.price = dto.price;
        priceDropped = true;
      } else if (
        listing.previousPrice != null &&
        dto.price < listing.previousPrice
      ) {
        // Raised, but still under the original "was" — still a reduced price
        dataToUpdate.price = dto.price;
        dataToUpdate.priceChangedAt = new Date();
      } else {
        // At or above the original "was" — the reduction story ends
        dataToUpdate.price = dto.price;
        dataToUpdate.previousPrice = null;
        dataToUpdate.priceChangedAt = new Date();
      }
    }

    if (dto.status) dataToUpdate.status = dto.status;
    // statusReason is the admin moderation note; owners must not be able to
    // write (or erase) it — otherwise "removed by moderation" text can be
    // spoofed and real admin notes silently overwritten.
    if (typeof dto.statusReason === 'string' && isAdmin) {
      dataToUpdate.statusReason = dto.statusReason;
    }

    const updated = await this.prisma.listing.update({
      where: { id },
      data: dataToUpdate,
      include: LISTING_INCLUDE,
    });

    // Notify users who saved this listing when the price drops
    if (priceDropped) {
      void this.notificationsService.notifyPriceDrop(updated.id);
    }

    // Admin status changes go to the audit log
    if (isAdmin && dto.status && dto.status !== listing.status) {
      void this.auditService.record({
        adminId: userId,
        action: dto.status === 'ARCHIVED' ? 'listing.archived' : 'listing.status',
        targetType: 'listing',
        targetId: id,
        detail: { from: listing.status, to: dto.status, reason: dto.statusReason ?? null },
      });
    }

    return updated;
  }

  /** Admin bulk status change. */
  async updateStatusBulk(
    ids: string[],
    status: string,
    admin: { id: string; isAdmin: boolean },
  ) {
    if (!admin.isAdmin) {
      throw new ForbiddenException('Only admins can bulk update listings');
    }
    if (ids.length === 0) {
      throw new BadRequestException('No listings selected');
    }
    const result = await this.prisma.listing.updateMany({
      where: { id: { in: ids } },
      data: { status: status as any },
    });

    void this.auditService.record({
      adminId: admin.id,
      action: 'listing.bulk_status',
      targetType: 'listing',
      targetId: ids.join(','),
      detail: { status, count: result.count },
    });

    return { updated: result.count };
  }

  async remove(id: string, userId: string, isAdmin: boolean = false) {
    const listing = await this.prisma.listing.findUnique({ where: { id } });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.userId !== userId && !isAdmin)
      throw new ForbiddenException('You can only delete your own listings');
    return this.prisma.listing.delete({ where: { id } });
  }

  async save(listingId: string, userId: string) {
    const listing = await this.prisma.listing.findFirst({
      where: { OR: [{ id: listingId }, { url: listingId }] },
    });
    if (!listing) throw new NotFoundException('Listing not found');
    return this.prisma.listing.update({
      where: { id: listing.id },
      data: { savedBy: { connect: { id: userId } } },
    });
  }

  async unsave(listingId: string, userId: string) {
    const listing = await this.prisma.listing.findFirst({
      where: { OR: [{ id: listingId }, { url: listingId }] },
    });
    if (!listing) throw new NotFoundException('Listing not found');
    return this.prisma.listing.update({
      where: { id: listing.id },
      data: { savedBy: { disconnect: { id: userId } } },
    });
  }

  async findSaved(userId: string) {
    const listings = await this.prisma.listing.findMany({
      where: { savedBy: { some: { id: userId } } },
      include: LISTING_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return this.attachAcceptedOfferPrices(listings, userId);
  }
}
