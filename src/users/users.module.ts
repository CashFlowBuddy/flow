import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { AuditModule } from '../audit/audit.module';
import { ChatModule } from '../chat/chat.module';
import { PicturesModule } from '../pictures/pictures.module';

@Module({
  imports: [AuditModule, ChatModule, PicturesModule],
  controllers: [UsersController],
  providers: [UsersService],
})
export class UsersModule {}
