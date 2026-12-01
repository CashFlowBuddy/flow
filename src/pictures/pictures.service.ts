import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { CreatePictureDto } from './dto/create-picture.dto';
import { PrismaService } from '../prisma.service';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { promises as fs } from 'fs';

@Injectable()
export class PicturesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreatePictureDto, userId: string) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: dto.listingId },
    });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.userId !== userId)
      throw new ForbiddenException(
        'You can only add pictures to your own listings',
      );
    const count = await this.prisma.picture.count({
      where: { listingId: dto.listingId },
    });
    if (count >= 6)
      throw new ForbiddenException(
        'You can only have up to 6 pictures per listing',
      );

    const maxOrder = await this.prisma.picture.aggregate({
      where: { listingId: dto.listingId },
      _max: { order: true },
    });
    const order = (maxOrder._max.order ?? -1) + 1;

    return this.prisma.picture.create({
      data: { id: randomUUID(), ...dto, order },
    });
  }

  async findByListing(listingId: string) {
    return this.prisma.picture.findMany({
      where: { listingId },
      orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async findOne(id: string) {
    const picture = await this.prisma.picture.findUnique({ where: { id } });
    if (!picture) throw new NotFoundException('Picture not found');
    return picture;
  }

  /**
   * Owner reorders the pictures of their listing. `orderedIds` must contain
   * exactly the listing's picture ids in the desired order.
   */
  async reorder(listingId: string, orderedIds: string[], userId: string) {
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      select: { id: true, userId: true },
    });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.userId !== userId) {
      throw new ForbiddenException('You can only reorder your own listings');
    }

    const pictures = await this.prisma.picture.findMany({
      where: { listingId },
      select: { id: true },
    });
    const currentIds = new Set(pictures.map((picture) => picture.id));
    if (
      orderedIds.length !== pictures.length ||
      !orderedIds.every((id) => currentIds.has(id))
    ) {
      throw new BadRequestException(
        'orderedIds must contain exactly the pictures of the listing',
      );
    }

    await this.prisma.$transaction(
      orderedIds.map((id, index) =>
        this.prisma.picture.update({
          where: { id },
          data: { order: index },
        }),
      ),
    );

    return this.findByListing(listingId);
  }

  async remove(id: string, userId: string) {
    const picture = await this.prisma.picture.findUnique({
      where: { id },
      include: { listing: true },
    });
    if (!picture) throw new NotFoundException('Picture not found');
    if (picture.listing.userId !== userId)
      throw new ForbiddenException(
        'You can only delete pictures from your own listings',
      );
    const deleted = await this.prisma.picture.delete({ where: { id } });

    if (picture.url.startsWith('/uploads/')) {
      const filePath = join(process.cwd(), picture.url.replace(/^\//, ''));
      try {
        await fs.unlink(filePath);
      } catch {}
    }

    return deleted;
  }
}
