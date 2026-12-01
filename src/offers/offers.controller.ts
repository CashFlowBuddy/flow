import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { OffersService } from './offers.service';
import { CreateOfferDto } from './dto/create-offer.dto';
import { Session } from '@thallesp/nestjs-better-auth';

@ApiTags('Offers')
@Controller('offers')
export class OffersController {
  constructor(private readonly offersService: OffersService) {}

  @Post()
  @ApiOperation({ summary: 'Make a price offer as a buyer' })
  create(@Body() dto: CreateOfferDto, @Session() session?: any) {
    return this.offersService.create(dto, session.user.id);
  }

  @Get()
  @ApiOperation({ summary: 'List offers for a chat room' })
  @ApiQuery({ name: 'chatRoomId', required: true })
  findByRoom(@Query('chatRoomId') chatRoomId: string, @Session() session?: any) {
    return this.offersService.findByRoom(chatRoomId, session.user.id);
  }

  @Post(':id/accept')
  @ApiOperation({ summary: 'Accept an offer (seller)' })
  accept(@Param('id') id: string, @Session() session?: any) {
    return this.offersService.respond(id, 'accept', session.user.id, session.user.role === 'ADMIN');
  }

  @Post(':id/decline')
  @ApiOperation({ summary: 'Decline an offer (seller)' })
  decline(@Param('id') id: string, @Session() session?: any) {
    return this.offersService.respond(id, 'decline', session.user.id, session.user.role === 'ADMIN');
  }

  @Post(':id/counter')
  @ApiOperation({ summary: 'Counter a pending offer with a new amount (seller)' })
  counter(
    @Param('id') id: string,
    @Body('amount') amount: number,
    @Session() session?: any,
  ) {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('A valid amount is required');
    }
    return this.offersService.counter(id, amount, session.user.id, session.user.role === 'ADMIN');
  }

  @Post(':id/withdraw')
  @ApiOperation({ summary: 'Withdraw your own pending offer (buyer)' })
  withdraw(@Param('id') id: string, @Session() session?: any) {
    return this.offersService.withdraw(id, session.user.id);
  }
}
