import { IsString, IsOptional, MaxLength, Matches } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { Role } from 'generated/prisma/enums';

/**
 * A locally-uploaded image is always a flat UUID filename under
 * /uploads/avatars (see users.controller.ts); anything else must be an
 * absolute http(s) URL. Rejecting everything else keeps path-traversal
 * strings out of the stored image value.
 */
export const LOCAL_IMAGE_URL_PATTERN = /^\/uploads\/avatars\/[A-Za-z0-9._-]+$/;
export const IMAGE_URL_PATTERN = new RegExp(
  `^(https?:\\/\\/\\S+|${LOCAL_IMAGE_URL_PATTERN.source.slice(1, -1)})$`,
);

export class UpdateUserDto {
  @ApiPropertyOptional({ example: 'John Doe' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  name?: string;

  @ApiPropertyOptional({ example: 'https://example.com/avatar.jpg' })
  @IsOptional()
  @Matches(IMAGE_URL_PATTERN, {
    message:
      'image must be an http(s) URL or a local /uploads/avatars/<filename> path',
  })
  image?: string;

  @ApiPropertyOptional({ enum: Role, example: Role.USER })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;
}
