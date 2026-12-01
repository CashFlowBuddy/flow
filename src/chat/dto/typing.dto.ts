import { IsNotEmpty, IsString, IsBoolean, MaxLength } from 'class-validator';

export class TypingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  chatRoomId: string;

  @IsBoolean()
  isTyping: boolean;
}
