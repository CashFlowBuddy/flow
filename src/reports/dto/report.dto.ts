import {
  IsString,
  IsNotEmpty,
  IsEnum,
  IsOptional,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum ReportTargetType {
  LISTING = 'LISTING',
  USER = 'USER',
  CHAT = 'CHAT',
}

export enum ReportReason {
  SCAM = 'SCAM',
  PROHIBITED_ITEM = 'PROHIBITED_ITEM',
  WRONG_CATEGORY = 'WRONG_CATEGORY',
  SPAM = 'SPAM',
  HARASSMENT = 'HARASSMENT',
  OFF_PLATFORM_PAYMENT = 'OFF_PLATFORM_PAYMENT',
  OTHER = 'OTHER',
}

export class CreateReportDto {
  @ApiProperty({ enum: ReportTargetType, example: ReportTargetType.LISTING })
  @IsEnum(ReportTargetType)
  targetType: ReportTargetType;

  @ApiProperty({ example: 'clx123abc' })
  @IsString()
  @IsNotEmpty()
  targetId: string;

  @ApiProperty({ enum: ReportReason, example: ReportReason.SCAM })
  @IsEnum(ReportReason)
  reasonCategory: ReportReason;

  @ApiPropertyOptional({ example: 'Seller asked me to pay by bank transfer outside the app' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ResolveReportDto {
  @ApiProperty({ enum: ['DISMISSED', 'ACTIONED'], example: 'DISMISSED' })
  @IsEnum(['DISMISSED', 'ACTIONED'])
  status: 'DISMISSED' | 'ACTIONED';

  @ApiPropertyOptional({ example: 'Reported listing was archived' })
  @IsOptional()
  @IsString()
  actionNote?: string;
}
