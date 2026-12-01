import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  Query,
  Patch,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { PicturesService } from './pictures.service';
import { ImageOptimizerService } from './image-optimizer.service';
import { CreatePictureDto } from './dto/create-picture.dto';
import { PictureEntity } from './entities/picture.entity';
import { AllowAnonymous, Session } from '@thallesp/nestjs-better-auth';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { promises as fs } from 'fs';
import { detectImageExtension } from '../common/image-validation';

@ApiTags('Pictures')
@Controller('pictures')
export class PicturesController {
  constructor(
    private readonly picturesService: PicturesService,
    private readonly imageOptimizer: ImageOptimizerService,
  ) {}

  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      // In-memory storage so the magic bytes can be validated before the
      // file touches the disk. The extension is derived from the detected
      // content, never from the client-supplied filename. Note: file.buffer
      // is only populated after the stream completes, so content validation
      // happens in the handler body below — fileFilter only sees headers.
      storage: memoryStorage(),
      fileFilter: (_req, file, cb) => {
        if (!file.mimetype.startsWith('image/')) {
          cb(new BadRequestException('Only image files are allowed'), false);
          return;
        }
        cb(null, true);
      },
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  @ApiOperation({ summary: 'Upload an image file for a listing' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        listingId: { type: 'string' },
        file: { type: 'string', format: 'binary' },
      },
      required: ['listingId', 'file'],
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Picture uploaded',
    type: PictureEntity,
  })
  @ApiResponse({ status: 400, description: 'Invalid file input' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  async upload(
    @UploadedFile() file: any,
    @Body('listingId') listingId: string,
    @Session() session,
  ) {
    if (!listingId) {
      throw new BadRequestException('listingId is required');
    }
    if (!file) {
      throw new BadRequestException('file is required');
    }

    // Validate the actual content before persisting anything. file.buffer is
    // fully populated here (memoryStorage completes the stream before the
    // handler runs); the extension comes from the detected content, never
    // from the client.
    const ext = detectImageExtension(file.buffer);
    if (!ext) {
      throw new BadRequestException(
        'File content is not a supported image format',
      );
    }
    const filename = `${randomUUID()}${ext}`;
    const uploadDir = join(process.cwd(), 'uploads', 'listings');
    await fs.mkdir(uploadDir, { recursive: true });
    await fs.writeFile(join(uploadDir, filename), file.buffer);

    const url = `/uploads/listings/${filename}`;
    const result = await this.picturesService.create({ url, listingId }, session.user.id);

    // Downscale in the background — the response never waits for it
    void this.imageOptimizer.resizeInPlace(
      join(uploadDir, filename),
      1600,
    );

    return result;
  }

  @AllowAnonymous()
  @Get()
  @ApiOperation({ summary: 'Get all pictures for a listing' })
  @ApiQuery({ name: 'listingId', required: true, description: 'Listing ID' })
  @ApiResponse({
    status: 200,
    description: 'List of pictures',
    type: PictureEntity,
    isArray: true,
  })
  findByListing(@Query('listingId') listingId: string) {
    return this.picturesService.findByListing(listingId);
  }

  @AllowAnonymous()
  @Get(':id')
  @ApiOperation({ summary: 'Get a picture by ID' })
  @ApiParam({ name: 'id', description: 'Picture ID' })
  @ApiResponse({ status: 200, description: 'The picture', type: PictureEntity })
  @ApiResponse({ status: 404, description: 'Picture not found' })
  findOne(@Param('id') id: string) {
    return this.picturesService.findOne(id);
  }

  @Patch('reorder')
  @ApiOperation({ summary: 'Reorder the pictures of a listing (owner)' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        listingId: { type: 'string' },
        orderedIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['listingId', 'orderedIds'],
    },
  })
  @ApiResponse({ status: 200, description: 'Pictures reordered' })
  reorder(
    @Body('listingId') listingId: string,
    @Body('orderedIds') orderedIds: string[],
    @Session() session,
  ) {
    if (!listingId || !Array.isArray(orderedIds)) {
      throw new BadRequestException('listingId and orderedIds are required');
    }
    return this.picturesService.reorder(listingId, orderedIds, session.user.id);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a picture' })
  @ApiParam({ name: 'id', description: 'Picture ID' })
  @ApiResponse({
    status: 200,
    description: 'Picture deleted',
    type: PictureEntity,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Picture not found' })
  remove(@Param('id') id: string, @Session() session) {
    return this.picturesService.remove(id, session.user.id);
  }
}
