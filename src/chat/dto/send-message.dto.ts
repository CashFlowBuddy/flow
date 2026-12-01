import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class SendMessageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  chatRoomId: string;

  @IsString()
  @IsNotEmpty()
  // Keep in sync with the UI's composer limits; unbounded messages are also
  // a cheap resource-amplification vector over the websocket.
  @MaxLength(2000)
  content: string;
}
