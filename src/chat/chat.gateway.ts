import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { ChatService } from './chat.service';
import { SendMessageDto } from './dto/send-message.dto';
import { JoinRoomDto } from './dto/join-room.dto';
import { TypingDto } from './dto/typing.dto';
import { auth } from '../../lib/auth';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

/** Extend the Socket type to carry authenticated user data. */
interface AuthenticatedSocket extends Socket {
  data: {
    userId: string;
    userName: string;
    /** In-flight authentication promise, resolved by handleConnection. */
    authReady?: Promise<{ user?: { id: string; name: string } }>;
  };
}

@WebSocketGateway({
  cors: {
    origin: process.env.CORS_ORIGIN?.split(',') ?? '*',
    credentials: true,
  },
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(ChatGateway.name);

  /** userId -> connected socket ids (presence tracking for push gating). */
  private onlineUsers = new Map<string, Set<string>>();

  /** userId -> timestamps of sendMessage events in the current window. */
  private sendTimestamps = new Map<string, number[]>();
  private static readonly SEND_WINDOW_MS = 60_000;
  private static readonly SEND_LIMIT = 30;

  constructor(private readonly chatService: ChatService) {}

  /**
   * Simple per-user fixed-window rate limit for websocket messages.
   * The HTTP ThrottlerGuard only covers REST requests, so without this a
   * client could stream unbounded sendMessage events.
   */
  private allowSend(userId: string): boolean {
    const now = Date.now();
    const stamps = (this.sendTimestamps.get(userId) ?? []).filter(
      (t) => now - t < ChatGateway.SEND_WINDOW_MS,
    );
    if (stamps.length >= ChatGateway.SEND_LIMIT) {
      this.sendTimestamps.set(userId, stamps);
      return false;
    }
    stamps.push(now);
    this.sendTimestamps.set(userId, stamps);
    return true;
  }

  async handleConnection(client: AuthenticatedSocket) {
    // Expose the auth promise immediately so early events (joinRoom can race
    // the connection handshake) can await it instead of seeing undefined.
    client.data.authReady = this.authenticate(client);

    try {
      const session = await client.data.authReady;
      if (!session?.user) throw new Error('Invalid session');

      // Personal room for targeted events (unread counts etc.)
      await client.join(`user:${session.user.id}`);

      // Presence
      if (!this.onlineUsers.has(session.user.id)) {
        this.onlineUsers.set(session.user.id, new Set());
      }
      this.onlineUsers.get(session.user.id)!.add(client.id);

      // Initial unread counts
      const unreadCounts = await this.chatService.getUnreadCounts(
        session.user.id,
      );
      if (Object.keys(unreadCounts).length > 0) {
        client.emit('unreadCounts', unreadCounts);
      }

      this.logger.log(`Client connected: ${session.user.name} (${client.id})`);
    } catch (error) {
      this.logger.warn(`Unauthorized connection attempt: ${client.id}`);
      client.emit('error', { message: 'Unauthorized' });
      client.disconnect(true);
    }
  }

  /** Resolves the socket's authenticated user, waiting for auth if in flight. */
  private async resolveUserId(client: AuthenticatedSocket): Promise<string | null> {
    if (client.data?.userId) return client.data.userId;
    if (client.data?.authReady) {
      try {
        const session = await client.data.authReady;
        return session?.user?.id ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Authenticates the socket from its cookie and attaches user data. */
  private async authenticate(client: AuthenticatedSocket) {
    const cookies = client.handshake.headers.cookie;
    if (!cookies) throw new Error('No cookies');

    const session = await auth.api.getSession({
      headers: new Headers({ cookie: cookies }),
    });

    if (!session?.user) throw new Error('Invalid session');

    client.data.userId = session.user.id;
    client.data.userName = session.user.name;
    return session;
  }

  handleDisconnect(client: AuthenticatedSocket) {
    const sockets = this.onlineUsers.get(client.data?.userId);
    if (sockets) {
      sockets.delete(client.id);
      if (sockets.size === 0) {
        this.onlineUsers.delete(client.data.userId);
        this.sendTimestamps.delete(client.data.userId);
      }
    }
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  isUserOnline(userId: string): boolean {
    return this.onlineUsers.has(userId);
  }

  /** True when any socket of the given user is currently joined to the room. */
  private async hasUserInRoom(chatRoomId: string, userId: string): Promise<boolean> {
    try {
      const sockets = await this.server.in(chatRoomId).fetchSockets();
      return sockets.some(
        (socket) => (socket.data as { userId?: string })?.userId === userId,
      );
    } catch {
      return false;
    }
  }

  // ─── Events ────────────────────────────────────────────────

  @SubscribeMessage('joinRoom')
  async handleJoinRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() dto: JoinRoomDto,
  ) {
    const userId = await this.resolveUserId(client);
    if (!userId) {
      client.emit('error', { message: 'Unauthorized' });
      return;
    }
    const allowed = await this.chatService.isUserInRoom(dto.chatRoomId, userId);
    if (!allowed) {
      client.emit('error', { message: 'You are not a member of this room' });
      return;
    }
    client.join(dto.chatRoomId);
    // Opening a room marks it read and clears the unread badge
    await this.chatService.markRoomRead(dto.chatRoomId, userId);
    const history = await this.chatService.getMessageHistory(
      dto.chatRoomId,
      userId,
    );
    client.emit('messageHistory', history.messages);
    client.emit('unreadCounts', {
      ...(await this.chatService.getUnreadCounts(userId)),
      [dto.chatRoomId]: 0,
    });

    this.logger.log(`${client.data.userName} joined room ${dto.chatRoomId}`);
  }

  @SubscribeMessage('leaveRoom')
  handleLeaveRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() dto: JoinRoomDto,
  ) {
    client.leave(dto.chatRoomId);
    this.logger.log(`${client.data.userName} left room ${dto.chatRoomId}`);
  }

  @SubscribeMessage('readRoom')
  async handleReadRoom(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() dto: JoinRoomDto,
  ) {
    const userId = await this.resolveUserId(client);
    if (!userId) return;
    const allowed = await this.chatService.isUserInRoom(dto.chatRoomId, userId);
    if (!allowed) return;

    await this.chatService.markRoomRead(dto.chatRoomId, userId);
    const unreadCounts = await this.chatService.getUnreadCounts(userId);
    this.server
      .to(`user:${userId}`)
      .emit('unreadCounts', { ...unreadCounts, [dto.chatRoomId]: 0 });
  }

  @SubscribeMessage('sendMessage')
  async handleSendMessage(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() dto: SendMessageDto,
  ) {
    const userId = await this.resolveUserId(client);
    if (!userId) {
      client.emit('error', { message: 'Unauthorized' });
      return;
    }
    const allowed = await this.chatService.isUserInRoom(dto.chatRoomId, userId);
    if (!allowed) {
      client.emit('error', { message: 'You are not a member of this room' });
      return;
    }

    if (!this.allowSend(userId)) {
      client.emit('error', { message: 'Too many messages, slow down' });
      return;
    }

    const message = await this.chatService.saveMessage(
      dto.chatRoomId,
      userId,
      dto.content,
    );
    this.server.to(dto.chatRoomId).emit('newMessage', message);

    // Update unread badges for members who are not in this room right now.
    // Push notifications are skipped for users who are online (in the room).
    const room = await this.chatService.getRoomMembers(dto.chatRoomId);
    const otherMemberIds = (room?.users ?? [])
      .map((user) => user.id)
      .filter((id) => id !== userId);

    const offlineRecipients: string[] = [];
    for (const memberId of otherMemberIds) {
      if (!this.isUserOnline(memberId)) {
        offlineRecipients.push(memberId);
      }

      // Members currently viewing the room see the message live — mark it
      // read for them instead of raising a badge they'd have to clear.
      const viewingRoom = await this.hasUserInRoom(dto.chatRoomId, memberId);
      if (viewingRoom) {
        await this.chatService.markRoomRead(dto.chatRoomId, memberId);
        continue;
      }

      const unreadCounts = await this.chatService.getUnreadCounts(memberId);
      this.server
        .to(`user:${memberId}`)
        .emit('unreadCounts', { ...unreadCounts, [dto.chatRoomId]: (unreadCounts[dto.chatRoomId] ?? 0) });
    }

    // Refresh the chat list previews for every member (including the sender)
    for (const memberId of [...otherMemberIds, userId]) {
      this.server
        .to(`user:${memberId}`)
        .emit('roomUpdated', {
          chatRoomId: dto.chatRoomId,
          message,
          senderId: userId,
        });
    }

    await this.chatService.notifyOfflineRecipients(
      dto.chatRoomId,
      userId,
      dto.content,
      offlineRecipients,
    );
  }

  @SubscribeMessage('typing')
  async handleTyping(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() dto: TypingDto,
  ) {
    const userId = await this.resolveUserId(client);
    if (!userId) return;
    // Presence is only broadcast inside rooms the user actually belongs to —
    // without this check any authenticated user could spoof "X is typing…"
    // into rooms they are not a member of.
    const allowed = await this.chatService.isUserInRoom(dto.chatRoomId, userId);
    if (!allowed) return;
    client.to(dto.chatRoomId).emit('userTyping', {
      userId,
      userName: client.data.userName,
      isTyping: dto.isTyping,
    });
  }

  // ─── Offer events (bridged from the REST OffersService) ───────

  @OnEvent('offer.created')
  handleOfferCreated(payload: {
    offer: unknown;
    chatRoomId: string;
    buyerId?: string;
    sellerId?: string;
  }) {
    // Room-scoped for anyone actively in the chat…
    this.server.to(payload.chatRoomId).emit('newOffer', payload.offer);
    // …and personal rooms so both parties get it even outside the room
    if (payload.buyerId) {
      this.server.to(`user:${payload.buyerId}`).emit('newOffer', payload.offer);
    }
    if (payload.sellerId) {
      this.server.to(`user:${payload.sellerId}`).emit('newOffer', payload.offer);
    }
  }

  @OnEvent('chat.room-created')
  handleRoomCreated(payload: { room: unknown; sellerId: string; buyerId: string }) {
    // Both participants' open chat lists should pick up the new conversation
    this.server.to(`user:${payload.sellerId}`).emit('roomCreated', payload.room);
    this.server.to(`user:${payload.buyerId}`).emit('roomCreated', payload.room);
  }

  @OnEvent('offer.updated')
  handleOfferUpdated(payload: { offer: unknown; chatRoomId: string }) {
    this.server
      .to(payload.chatRoomId)
      .emit('offerUpdated', payload.offer);
  }
}
