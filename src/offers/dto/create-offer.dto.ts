import { IsString, IsNotEmpty, IsNumber, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateOfferDto {
  @ApiProperty({ example: 'room-uuid' })
  @IsString()
  @IsNotEmpty()
  chatRoomId: string;

  @ApiProperty({ example: 15000, minimum: 1 })
  @IsNumber()
  @Min(1)
  amount: number;
}
