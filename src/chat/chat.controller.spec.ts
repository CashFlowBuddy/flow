import { ChatController } from './chat.controller';

jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => undefined,
  OptionalAuth: () => () => undefined,
  Session: () => () => undefined,
}));

jest.mock('../prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

jest.mock('@nestjs/event-emitter', () => ({
  EventEmitter2: class EventEmitter2 {
    emit = jest.fn();
  },
}));

describe('ChatController', () => {
  let controller: ChatController;
  let service: any;

  beforeEach(() => {
    service = {
      createRoom: jest.fn(),
      getRoomsForUser: jest.fn(),
      getMessageHistory: jest.fn(),
    };

    controller = new ChatController(service);
  });

  it('create should call service with listing and user id', () => {
    controller.create({ listingId: 'l1' }, { user: { id: 'u1' } });

    expect(service.createRoom).toHaveBeenCalledWith('l1', 'u1');
  });

  it('findAll should call service with current user id', () => {
    controller.findAll({ user: { id: 'u1' } });

    expect(service.getRoomsForUser).toHaveBeenCalledWith('u1');
  });

  it('findMessages should call service with room, user id and pagination opts', () => {
    controller.findMessages(
      'room-1',
      { user: { id: 'u1' } },
      '2024-01-01T00:00:00.000Z',
      '25',
    );

    expect(service.getMessageHistory).toHaveBeenCalledWith('room-1', 'u1', {
      before: '2024-01-01T00:00:00.000Z',
      limit: 25,
    });
  });
});
