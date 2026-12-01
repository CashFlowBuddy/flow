import { Module } from '@nestjs/common';
import { ListingsService } from './listings.service';
import { ListingsController } from './listings.controller';
import { CategoriesModule } from '../categories/categories.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [CategoriesModule, NotificationsModule, AuditModule],
  controllers: [ListingsController],
  providers: [ListingsService],
})
export class ListingsModule {}
