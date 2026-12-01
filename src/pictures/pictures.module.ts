import { Module } from '@nestjs/common';
import { PicturesController } from './pictures.controller';
import { PicturesService } from './pictures.service';
import { ImageOptimizerService } from './image-optimizer.service';

@Module({
  controllers: [PicturesController],
  providers: [PicturesService, ImageOptimizerService],
  exports: [ImageOptimizerService],
})
export class PicturesModule {}
