import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam } from '@nestjs/swagger';
import { CategoriesService } from './categories.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import {
  UpdateCategoryDto,
  CreateSubcategoryDto,
  UpdateSubcategoryDto,
  ReorderDto,
} from './dto/update-category.dto';
import { AllowAnonymous, Session } from '@thallesp/nestjs-better-auth';

function requireAdmin(session?: any) {
  if (session?.user?.role !== 'ADMIN') {
    throw new ForbiddenException('Only admins can manage categories');
  }
  return session.user;
}

@ApiTags('Categories')
@Controller()
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  @AllowAnonymous()
  @Get('categories')
  @ApiOperation({
    summary: 'List active categories with their active subcategories',
  })
  findAll() {
    return this.categoriesService.findAllForPublic();
  }

  @Get('categories/admin')
  @ApiOperation({ summary: 'List all categories including inactive (admin)' })
  findAdmin(@Session() session?: any) {
    requireAdmin(session);
    return this.categoriesService.findAllForAdmin();
  }

  @Post('categories')
  @ApiOperation({ summary: 'Create a category (admin)' })
  create(@Body() dto: CreateCategoryDto, @Session() session?: any) {
    requireAdmin(session);
    return this.categoriesService.create(dto);
  }

  @Patch('categories/:id')
  @ApiOperation({ summary: 'Update a category (admin)' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateCategoryDto,
    @Session() session?: any,
  ) {
    requireAdmin(session);
    return this.categoriesService.update(id, dto);
  }

  @Patch('categories/:id/reorder')
  @ApiOperation({
    summary: 'Reorder a category by swapping with another (admin)',
  })
  reorder(
    @Param('id') id: string,
    @Body() dto: ReorderDto,
    @Session() session?: any,
  ) {
    requireAdmin(session);
    if (dto.swapId) {
      return this.categoriesService.swapOrder(id, dto.swapId);
    }
    return this.categoriesService.update(id, { order: dto.order });
  }

  @Delete('categories/:id')
  @ApiOperation({
    summary: 'Deactivate a category (admin). Blocked while listings use it.',
  })
  remove(@Param('id') id: string, @Session() session?: any) {
    requireAdmin(session);
    return this.categoriesService.remove(id);
  }

  @Post('categories/:id/subcategories')
  @ApiOperation({ summary: 'Create a subcategory (admin)' })
  createSubcategory(
    @Param('id') categoryId: string,
    @Body() dto: CreateSubcategoryDto,
    @Session() session?: any,
  ) {
    requireAdmin(session);
    return this.categoriesService.createSubcategory(categoryId, dto);
  }

  @Patch('subcategories/:id')
  @ApiOperation({ summary: 'Update a subcategory (admin)' })
  updateSubcategory(
    @Param('id') id: string,
    @Body() dto: UpdateSubcategoryDto,
    @Session() session?: any,
  ) {
    requireAdmin(session);
    return this.categoriesService.updateSubcategory(id, dto);
  }

  @Delete('subcategories/:id')
  @ApiOperation({
    summary: 'Deactivate a subcategory (admin). Blocked while listings use it.',
  })
  removeSubcategory(@Param('id') id: string, @Session() session?: any) {
    requireAdmin(session);
    return this.categoriesService.removeSubcategory(id);
  }
}
