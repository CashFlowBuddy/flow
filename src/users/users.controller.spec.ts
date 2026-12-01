import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UsersController } from './users.controller';

jest.mock(
  'generated/prisma/enums',
  () => ({
    Role: {
      ADMIN: 'ADMIN',
      USER: 'USER',
    },
  }),
  { virtual: true },
);

jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => undefined,
  OptionalAuth: () => () => undefined,
  Session: () => () => undefined,
}));

jest.mock('../prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

jest.mock('../../lib/auth', () => ({
  auth: { api: { banUser: jest.fn(), unbanUser: jest.fn() } },
}));

jest.mock('../audit/audit.service', () => ({
  AuditService: class AuditService {},
}));

jest.mock('../chat/chat.gateway', () => ({
  ChatGateway: class ChatGateway {
    isUserOnline = jest.fn().mockReturnValue(false);
  },
}));

describe('UsersController', () => {
  let controller: UsersController;
  let usersService: any;
  let auditService: any;

  beforeEach(() => {
    usersService = {
      findAll: jest.fn(),
      findMe: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      updateRole: jest.fn(),
      uploadAvatar: jest.fn(),
      remove: jest.fn(),
      banUser: jest.fn(),
      unbanUser: jest.fn(),
    };
    auditService = {
      record: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([]),
    };

    controller = new UsersController(usersService, auditService);
  });

  it('findAll should block non-admin users', () => {
    expect(() => controller.findAll({ user: { role: 'USER' } })).toThrow(
      ForbiddenException,
    );
  });

  it('findAll should return users for admins', async () => {
    usersService.findAll.mockResolvedValue([{ id: 'u1' }]);

    const result = await controller.findAll({ user: { role: 'ADMIN' } });

    expect(result).toEqual([{ id: 'u1' }]);
  });

  it('findMe should delegate with session user id', () => {
    controller.findMe({ user: { id: 'u1' } });

    expect(usersService.findMe).toHaveBeenCalledWith('u1');
  });

  it('uploadAvatar should require file', async () => {
    await expect(
      controller.uploadAvatar('u1', null, { user: { id: 'u1' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('removeAdmin should block non-admin users', async () => {
    await expect(
      controller.removeAdmin('u1', { user: { role: 'USER', id: 'u2' } }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('removeAdmin should audit the deletion', async () => {
    usersService.remove.mockResolvedValue({ id: 'u1' });

    await controller.removeAdmin('u1', { user: { role: 'ADMIN', id: 'admin1' } });

    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'user.delete', targetId: 'u1' }),
    );
  });

  it('updateRoleAdmin should block self role changes', async () => {
    await expect(
      controller.updateRoleAdmin(
        'admin1',
        { role: 'USER' },
        { user: { role: 'ADMIN', id: 'admin1' } },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('updateRoleAdmin should delegate and audit', async () => {
    usersService.updateRole.mockResolvedValue({ id: 'u1', role: 'ADMIN' });

    await controller.updateRoleAdmin(
      'u1',
      { role: 'ADMIN' },
      { user: { role: 'ADMIN', id: 'admin1' } },
    );

    expect(usersService.updateRole).toHaveBeenCalledWith('u1', 'ADMIN');
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'user.role', targetId: 'u1' }),
    );
  });

  it('ban should block self bans', async () => {
    await expect(
      controller.ban(
        'admin1',
        { reason: 'spam' },
        { user: { role: 'ADMIN', id: 'admin1' } },
        {},
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('ban should delegate with reason and audit', async () => {
    usersService.banUser.mockResolvedValue({ ok: true });

    await controller.ban(
      'u1',
      { reason: 'spam' },
      { user: { role: 'ADMIN', id: 'admin1' } },
      { headers: { cookie: 'c=1' } },
    );

    expect(usersService.banUser).toHaveBeenCalledWith('u1', 'spam', 'admin1', 'c=1');
  });

  it('remove should pass session user id', () => {
    controller.remove('u1', { user: { id: 'u1' } });

    expect(usersService.remove).toHaveBeenCalledWith('u1', 'u1');
  });
});
