import {
  Controller,
  Get,
  Patch,
  Param,
  Delete,
  Body,
  Post,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
  ForbiddenException,
  Req,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { UsersService } from './users.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { BanUserDto } from './dto/ban-user.dto';
import { AuditService } from '../audit/audit.service';
import { UserEntity } from './entities/user.entity';
import { OptionalAuth, Session } from '@thallesp/nestjs-better-auth';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { randomUUID } from 'crypto';
import { extname, join } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { ImageOptimizerService } from '../pictures/image-optimizer.service';
import { ChatGateway } from '../chat/chat.gateway';

@ApiTags('Users')
@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly auditService: AuditService,
    private readonly chatGateway: ChatGateway,
    private readonly imageOptimizer: ImageOptimizerService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Get all users' })
  @ApiResponse({
    status: 200,
    description: 'List of users',
    type: UserEntity,
    isArray: true,
  })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  findAll(@Session() session) {
    if (session.user.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can view all users');
    }

    return this.usersService.findAll();
  }

  @Get('admin/stats')
  @ApiOperation({ summary: 'Dashboard stats (admin)' })
  @ApiResponse({ status: 200, description: 'Aggregate counts' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  getStats(@Session() session) {
    if (session.user.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can view stats');
    }
    return this.usersService.getAdminStats();
  }

  @Get('me')
  @ApiOperation({ summary: 'Get the current authenticated user' })
  @ApiResponse({
    status: 200,
    description: 'Current user profile',
    type: UserEntity,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  findMe(@Session() session) {
    return this.usersService.findMe(session.user.id);
  }

  @Get(':id/online')
  @ApiOperation({ summary: 'Whether the user currently has a live socket connection' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'Presence snapshot' })
  isOnline(@Param('id') id: string) {
    return { online: this.chatGateway.isUserOnline(id) };
  }

  @Get(':id/response-time')
  @ApiOperation({ summary: 'Seller response-time estimate' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'Human-readable response time label' })
  getResponseTime(@Param('id') id: string) {
    return this.usersService.getResponseTime(id);
  }

  @OptionalAuth()
  @Get(':id')
  @ApiOperation({ summary: 'Get a user by ID' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'The user', type: UserEntity })
  @ApiResponse({ status: 404, description: 'User not found' })
  findOne(@Param('id') id: string) {
    return this.usersService.findOne(id);
  }

  @Patch('admin/:id')
  @ApiOperation({ summary: 'Update a user role as admin' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'Role updated', type: UserEntity })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async updateRoleAdmin(
    @Param('id') id: string,
    @Body() dto: { role?: 'USER' | 'ADMIN' },
    @Session() session,
  ) {
    if (session.user.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can update roles');
    }
    if (id === session.user.id) {
      throw new BadRequestException('You cannot change your own role');
    }
    const updated = await this.usersService.updateRole(id, dto.role);
    await this.auditService.record({
      adminId: session.user.id,
      action: 'user.role',
      targetType: 'user',
      targetId: id,
      detail: { role: dto.role },
    });
    return updated;
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a user' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'User updated', type: UserEntity })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
    @Session() session,
  ) {
    return this.usersService.update(id, dto, session.user.id);
  }

  @Post(':id/avatar')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const uploadDir = join(process.cwd(), 'uploads', 'avatars');
          if (!existsSync(uploadDir)) {
            mkdirSync(uploadDir, { recursive: true });
          }
          cb(null, uploadDir);
        },
        filename: (_req, file, cb) => {
          cb(null, `${randomUUID()}${extname(file.originalname)}`);
        },
      }),
      fileFilter: (_req, file, cb) => {
        if (!file.mimetype.startsWith('image/')) {
          cb(new BadRequestException('Only image files are allowed'), false);
          return;
        }
        cb(null, true);
      },
      limits: { fileSize: 8 * 1024 * 1024 },
    }),
  )
  @ApiOperation({ summary: 'Upload profile avatar' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
      },
      required: ['file'],
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Avatar uploaded',
    type: UserEntity,
  })
  async uploadAvatar(
    @Param('id') id: string,
    @UploadedFile() file: any,
    @Session() session,
  ) {
    if (!file) {
      throw new BadRequestException('file is required');
    }

    const imageUrl = `/uploads/avatars/${file.filename}`;

    const result = await this.usersService.uploadAvatar(id, session.user.id, imageUrl);
    void this.imageOptimizer.resizeInPlace(
      join(process.cwd(), 'uploads', 'avatars', file.filename),
      512,
    );
    return result;
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a user' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'User deleted', type: UserEntity })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'User not found' })
  remove(@Param('id') id: string, @Session() session) {
    return this.usersService.remove(id, session.user.id);
  }

  @Delete('admin/:id')
  @ApiOperation({ summary: 'Delete a user as admin' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'User deleted', type: UserEntity })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async removeAdmin(@Param('id') id: string, @Session() session) {
    if (session.user.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can delete users');
    }
    if (id === session.user.id) {
      throw new BadRequestException('You cannot delete your own account here');
    }

    const result = await this.usersService.remove(id, session.user.id);
    await this.auditService.record({
      adminId: session.user.id,
      action: 'user.delete',
      targetType: 'user',
      targetId: id,
    });
    return result;
  }

  @Post('admin/:id/ban')
  @ApiOperation({ summary: 'Ban a user and archive their listings (admin)' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'User banned' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async ban(
    @Param('id') id: string,
    @Body() dto: BanUserDto,
    @Session() session: any,
    @Req() req: any,
  ) {
    if (session.user.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can ban users');
    }
    if (id === session.user.id) {
      throw new BadRequestException('You cannot ban yourself');
    }
    return this.usersService.banUser(id, dto.reason, session.user.id, req.headers.cookie);
  }

  @Post('admin/:id/unban')
  @ApiOperation({ summary: 'Lift a user ban (admin)' })
  @ApiParam({ name: 'id', description: 'User ID' })
  @ApiResponse({ status: 200, description: 'User unbanned' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async unban(@Param('id') id: string, @Session() session: any, @Req() req: any) {
    if (session.user.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can unban users');
    }
    return this.usersService.unbanUser(id, session.user.id, req.headers.cookie);
  }
}
