import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { ForbiddenException } from '@nestjs/common';
import { AuditService } from './audit.service';
import { Session } from '@thallesp/nestjs-better-auth';

@ApiTags('Audit')
@Controller('admin/audit')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @ApiOperation({ summary: 'Recent admin actions (admin, read-only)' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  list(@Query('limit') limit?: string, @Session() session?: any) {
    if (session?.user?.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can view the audit log');
    }
    const parsed = limit ? Number(limit) : 100;
    return this.auditService.list(Number.isFinite(parsed) ? parsed : 100);
  }
}
