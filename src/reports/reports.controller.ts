import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { ReportsService } from './reports.service';
import { CreateReportDto, ResolveReportDto } from './dto/report.dto';
import { Session } from '@thallesp/nestjs-better-auth';
import { ForbiddenException } from '@nestjs/common';

@ApiTags('Reports')
@Controller()
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}
  @Post('reports')
  @ApiOperation({ summary: 'Report a listing, user, or chat' })
  create(@Body() dto: CreateReportDto, @Session() session?: any) {
    if (!session?.user?.id) {
      throw new ForbiddenException('Sign in to submit a report');
    }
    return this.reportsService.create(dto, session.user.id);
  }

  @Get('reports/admin')
  @ApiOperation({ summary: 'List reports (admin)' })
  @ApiQuery({ name: 'status', required: false, enum: ['ALL', 'OPEN', 'DISMISSED', 'ACTIONED'] })
  findAll(@Query('status') status?: string, @Session() session?: any) {
    if (session?.user?.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can view reports');
    }
    return this.reportsService.findAllForAdmin(status);
  }

  @Get('reports/admin/chat/:roomId/messages')
  @ApiOperation({ summary: 'Read-only transcript of a reported chat (admin)' })
  @ApiParam({ name: 'roomId', description: 'Chat room ID' })
  @ApiResponse({ status: 200, description: 'Participants, listing and messages' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  chatTranscript(@Param('roomId') roomId: string, @Session() session?: any) {
    if (session?.user?.role !== 'ADMIN') {
      throw new ForbiddenException('Only admins can view chat transcripts');
    }
    return this.reportsService.getChatTranscript(roomId, session.user);
  }

  @Patch('reports/admin/:id')
  @ApiOperation({ summary: 'Resolve a report (admin)' })
  resolve(
    @Param('id') id: string,
    @Body() dto: ResolveReportDto,
    @Session() session?: any,
  ) {
    return this.reportsService.resolve(id, dto.status, session?.user, dto.actionNote);
  }
}
