import { IsString, IsNotEmpty, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class BanUserDto {
  @ApiProperty({ example: 'Repeated scam reports' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}
