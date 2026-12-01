import {
  IsString,
  IsNotEmpty,
  IsNumber,
  Min,
  IsOptional,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateListingDto {
  @ApiProperty({ example: 'iPhone 15 Pro' })
  @IsString()
  @IsNotEmpty()
  title: string;

  @ApiProperty({ example: 'Brand new, sealed in box' })
  @IsString()
  @IsNotEmpty()
  description: string;

  @ApiProperty({
    example: 'clx123abc',
    description: 'ID of an active category',
  })
  @IsString()
  @IsNotEmpty()
  categoryId: string;

  @ApiPropertyOptional({
    example: 'clx456def',
    description: 'Optional ID of a subcategory of the category',
  })
  @IsOptional()
  @IsString()
  subcategoryId?: string;

  @ApiProperty({ example: 999, minimum: 0 })
  @IsNumber()
  @Min(0)
  price: number;

  @ApiPropertyOptional({
    example: false,
    description: 'Save as a private draft instead of submitting for review',
  })
  @IsOptional()
  draft?: boolean;
}
