import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';

const CATEGORY_INCLUDE = {
  subcategories: {
    where: { active: true },
    orderBy: [{ order: 'asc' }, { label: 'asc' }] as any,
    select: { id: true, slug: true, label: true, order: true },
  },
};

function toSlug(label: string): string {
  return label
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAllForPublic() {
    return this.prisma.category.findMany({
      where: { active: true },
      orderBy: [{ order: 'asc' }, { label: 'asc' }],
      select: {
        id: true,
        slug: true,
        label: true,
        order: true,
        ...CATEGORY_INCLUDE,
      },
    });
  }

  async findAllForAdmin() {
    return this.prisma.category.findMany({
      orderBy: [{ order: 'asc' }, { label: 'asc' }],
      select: {
        id: true,
        slug: true,
        label: true,
        order: true,
        active: true,
        _count: { select: { listings: true } },
        subcategories: {
          orderBy: [{ order: 'asc' }, { label: 'asc' }],
          select: {
            id: true,
            slug: true,
            label: true,
            order: true,
            active: true,
            _count: { select: { listings: true } },
          },
        },
      },
    });
  }

  async create(dto: { label: string; slug?: string; order?: number }) {
    const slug = dto.slug?.trim() || toSlug(dto.label);
    if (!slug)
      throw new BadRequestException('Could not derive a slug from the label');
    const existing = await this.prisma.category.findUnique({ where: { slug } });
    if (existing)
      throw new ConflictException(`Category slug "${slug}" already exists`);

    const maxAgg = await this.prisma.category.aggregate({
      _max: { order: true },
    });
    const order =
      dto.order ?? (maxAgg._max.order !== null ? maxAgg._max.order + 1 : 0);

    return this.prisma.category.create({
      data: { slug, label: dto.label.trim(), order },
    });
  }

  async update(
    id: string,
    dto: { label?: string; order?: number; active?: boolean },
  ) {
    const category = await this.prisma.category.findUnique({
      where: { id },
      include: { _count: { select: { listings: true } } },
    });
    if (!category) throw new NotFoundException('Category not found');

    if (dto.active === true && !category.active) {
      // reactivating is always allowed
    }

    if (dto.active === false && category.active) {
      const activeListings = await this.prisma.listing.count({
        where: { categoryId: id, status: { notIn: ['ARCHIVED'] } },
      });
      if (activeListings > 0) {
        throw new ConflictException(
          `This category still has ${activeListings} listing(s). Archive or move them first.`,
        );
      }
    }

    const data: Record<string, any> = {};
    if (dto.label) data.label = dto.label.trim();
    if (dto.order !== undefined) data.order = dto.order;
    if (dto.active !== undefined) data.active = dto.active;

    return this.prisma.category.update({
      where: { id },
      data,
      select: { id: true, slug: true, label: true, order: true, active: true },
    });
  }

  async swapOrder(idA: string, idB: string) {
    const [a, b] = await this.prisma.$transaction([
      this.prisma.category.findUnique({ where: { id: idA } }),
      this.prisma.category.findUnique({ where: { id: idB } }),
    ]);
    if (!a || !b) throw new NotFoundException('Category not found');
    await this.prisma.$transaction([
      this.prisma.category.update({
        where: { id: a.id },
        data: { order: b.order },
      }),
      this.prisma.category.update({
        where: { id: b.id },
        data: { order: a.order },
      }),
    ]);
    return { ok: true };
  }

  async remove(id: string) {
    const category = await this.prisma.category.findUnique({
      where: { id },
      include: { _count: { select: { listings: true } } },
    });
    if (!category) throw new NotFoundException('Category not found');
    if (category._count.listings > 0) {
      throw new ConflictException(
        `This category still has ${category._count.listings} listing(s). Archive or move them first.`,
      );
    }
    await this.prisma.category.update({
      where: { id },
      data: { active: false },
    });
    return { ok: true };
  }

  async createSubcategory(
    categoryId: string,
    dto: { label: string; slug?: string; order?: number },
  ) {
    const category = await this.prisma.category.findUnique({
      where: { id: categoryId },
    });
    if (!category) throw new NotFoundException('Category not found');

    const slug = dto.slug?.trim() || toSlug(dto.label);
    if (!slug)
      throw new BadRequestException('Could not derive a slug from the label');
    const existing = await this.prisma.subcategory.findUnique({
      where: { slug },
    });
    if (existing)
      throw new ConflictException(`Subcategory slug "${slug}" already exists`);

    const maxAgg = await this.prisma.subcategory.aggregate({
      _max: { order: true },
    });
    const order =
      dto.order ?? (maxAgg._max.order !== null ? maxAgg._max.order + 1 : 0);

    return this.prisma.subcategory.create({
      data: { slug, label: dto.label.trim(), order, categoryId },
    });
  }

  async updateSubcategory(
    id: string,
    dto: { label?: string; order?: number; active?: boolean },
  ) {
    const subcategory = await this.prisma.subcategory.findUnique({
      where: { id },
      include: { _count: { select: { listings: true } } },
    });
    if (!subcategory) throw new NotFoundException('Subcategory not found');

    if (dto.active === false && subcategory.active) {
      const activeListings = await this.prisma.listing.count({
        where: { subcategoryId: id, status: { notIn: ['ARCHIVED'] } },
      });
      if (activeListings > 0) {
        throw new ConflictException(
          `This subcategory still has ${activeListings} listing(s). Archive or move them first.`,
        );
      }
    }

    const data: Record<string, any> = {};
    if (dto.label) data.label = dto.label.trim();
    if (dto.order !== undefined) data.order = dto.order;
    if (dto.active !== undefined) data.active = dto.active;

    return this.prisma.subcategory.update({
      where: { id },
      data,
      select: {
        id: true,
        slug: true,
        label: true,
        order: true,
        active: true,
        categoryId: true,
      },
    });
  }

  async removeSubcategory(id: string) {
    const subcategory = await this.prisma.subcategory.findUnique({
      where: { id },
      include: { _count: { select: { listings: true } } },
    });
    if (!subcategory) throw new NotFoundException('Subcategory not found');
    if (subcategory._count.listings > 0) {
      throw new ConflictException(
        `This subcategory still has ${subcategory._count.listings} listing(s). Archive or move them first.`,
      );
    }
    await this.prisma.subcategory.update({
      where: { id },
      data: { active: false },
    });
    return { ok: true };
  }

  /** Validates that a category exists and is active; validates subcategory belongs to it. */
  async assertUsable(categoryId: string, subcategoryId?: string | null) {
    const category = await this.prisma.category.findUnique({
      where: { id: categoryId },
    });
    if (!category || !category.active) {
      throw new BadRequestException(
        'Selected category does not exist or is not active',
      );
    }
    if (subcategoryId) {
      const subcategory = await this.prisma.subcategory.findUnique({
        where: { id: subcategoryId },
      });
      if (
        !subcategory ||
        !subcategory.active ||
        subcategory.categoryId !== categoryId
      ) {
        throw new BadRequestException(
          'Selected subcategory does not belong to the category',
        );
      }
    }
  }
}
