import { InjectModel } from '@nestjs/mongoose';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Message } from './schema/message.schema';
import { Connection, Model, Types } from 'mongoose';
import { ChatLog } from './schema/chat-log.schema';
import { User } from '../users/schema/users.schema';
import { AuthService } from '../auth/auth.service';
import { IJwtPayload } from '../_global/interface/jwt-payload';
import { AllAdminRoles, AdminRole } from '../admin/admin.constant';
import { SOCKET_IO_CORS } from '../_global/constants/cors.constants';
import { BroadcastMessageDto } from './dto/broadcast-message.dto';
import { SendMessageDto } from './dto/send-message.dto';
import { Optional, ValidationPipe } from '@nestjs/common';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ChatBlock } from './schema/chat-block.schema';
import { ChatOutbox } from './schema/chat-outbox.schema';
import { InjectConnection } from '@nestjs/mongoose';
import { RabbitMqService } from '../queue/rabbitmq.service';
import { OperationalMetricsService } from '../monitoring/operational-metrics.service';

type AuthenticatedSocket = Socket & {
  data: { user?: IJwtPayload; accessToken?: string; expirationTimer?: NodeJS.Timeout };
};

@WebSocketGateway({ cors: SOCKET_IO_CORS, transports: ['websocket'] })
export class ChatGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Server;

  private readonly messageRateLimits = new Map<string, number[]>();

  constructor(
    @InjectModel(Message.name) private readonly messageModel: Model<Message>,
    @InjectModel(ChatLog.name) private readonly chatLogModel: Model<ChatLog>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(ChatBlock.name) private readonly chatBlockModel: Model<ChatBlock>,
    @InjectModel(ChatOutbox.name) private readonly outboxModel: Model<ChatOutbox>,
    @InjectConnection() private readonly connection: Connection,
    private readonly authService: AuthService,
    @Optional() private readonly rabbitMq?: RabbitMqService,
    @Optional() private readonly metrics?: OperationalMetricsService,
  ) {}

  async handleConnection(client: AuthenticatedSocket) {
    const token = this.extractSocketToken(client);

    try {
      if (!token) throw new Error('Missing token');
      const user = await this.authService.validateToken(token);
      client.data.user = user;
      this.metrics?.socketConnected();
      client.data.accessToken = token;
      await client.join(this.userRoom(this.chatIdentity(user)));
      // Anything sent while this member was offline has now reached a device: second tick for the senders.
      void this.markDeliveredOnConnect(this.chatIdentity(user)).catch(() => undefined);
      const expiresIn = Math.max(0, user.exp * 1000 - Date.now());
      client.data.expirationTimer = setTimeout(
        () => {
          client.emit('auth_error', { message: 'Session expired' });
          client.disconnect(true);
        },
        Math.min(expiresIn, 2_147_000_000),
      );
      client.once('disconnect', () => {
        clearTimeout(client.data.expirationTimer);
        this.metrics?.socketDisconnected();
      });
    } catch {
      client.emit('auth_error', { message: 'Authentication required' });
      client.disconnect(true);
    }
  }

  @SubscribeMessage('newMessage')
  async handleMessage(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    )
    data: SendMessageDto,
  ) {
    const user = await this.requireSocketUser(client);
    this.assertRateLimit(`message:${user.id}`, 20);
    try {
      return await this.sendMessage({
        sender: this.chatIdentity(user),
        receiver: data.receiver.trim(),
        content: data.content.trim(),
        clientMessageId: data.clientMessageId,
      });
    } catch (error) {
      throw new WsException(error?.message || 'Unable to send message');
    }
  }

  async sendMessage(data: {
    sender: string;
    receiver: string;
    content: string;
    clientMessageId?: string;
  }) {
    const { sender, receiver, content, clientMessageId } = data;

    if (receiver !== 'admin') {
      const recipientExists = await this.userModel.exists({
        _id: receiver,
        isActive: { $ne: false },
        isBanned: { $ne: true },
      });
      if (!recipientExists) throw new NotFoundException('Recipient is unavailable');
    }

    if (sender !== 'admin' && receiver !== 'admin') {
      const blocked = await this.chatBlockModel.exists({
        $or: [
          { blocker: sender, blocked: receiver },
          { blocker: receiver, blocked: sender },
        ],
      });
      if (blocked) throw new ForbiddenException('Messaging is unavailable for this conversation');
    }

    if (clientMessageId) {
      const existingMessage = await this.messageModel.findOne({ sender, clientMessageId });
      if (existingMessage) return existingMessage;
    }

    let newMessage: Message;
    try {
      await this.connection.transaction(async (session) => {
        [newMessage] = await this.messageModel.create(
          [{ sender, receiver, content, clientMessageId }],
          { session },
        );

        await Promise.all([
          this.chatLogModel.findOneAndUpdate(
            { user: sender, chatWith: receiver },
            { lastMessage: content },
            { upsert: true, new: true, session },
          ),
          this.chatLogModel.findOneAndUpdate(
            { user: receiver, chatWith: sender },
            { lastMessage: content },
            { upsert: true, new: true, session },
          ),
        ]);

        if (receiver !== 'admin') {
          await this.outboxModel.create(
            [{ message: newMessage._id, receiver, status: 'pending', nextAttemptAt: new Date() }],
            { session },
          );
        }
      });
    } catch (error) {
      if (error?.code === 11000 && clientMessageId) {
        return this.messageModel.findOne({ sender, clientMessageId });
      }
      throw error;
    }

    // Second tick straight away when the receiver has the app or website open somewhere.
    if (await this.isOnline(receiver)) {
      const deliveredAt = new Date();
      await this.messageModel.updateOne({ _id: newMessage._id }, { $set: { deliveredAt } });
      newMessage.deliveredAt = deliveredAt;
    }

    this.emitToConversation(sender, receiver, newMessage);
    if (receiver !== 'admin') await this.rabbitMq?.publish('chat-outbox');

    return newMessage;
  }

  /** Typing indicator: forwarded to the other person only, never stored. */
  @SubscribeMessage('typing')
  async handleTyping(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { to?: string; isTyping?: boolean },
  ) {
    const user = client.data.user;
    if (!user) throw new WsException('Authentication required');
    const from = this.chatIdentity(user);
    const to = this.parseChatPartner(data?.to);
    if (!to || to === from || !this.withinRateLimit(`typing:${user.id}`, 40)) return { ok: false };
    if (from !== 'admin' && to !== 'admin' && (await this.isBlocked(from, to))) return { ok: false };
    this.server.to(this.userRoom(to)).emit('typing', { from, isTyping: data?.isTyping !== false });
    return { ok: true };
  }

  /** The member is looking at the conversation: mark the other person's messages read. */
  @SubscribeMessage('message:read')
  async handleRead(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() data: { with?: string },
  ) {
    const user = await this.requireSocketUser(client);
    const other = this.parseChatPartner(data?.with);
    if (!other || !this.withinRateLimit(`read:${user.id}`, 120)) return { ok: false };
    const count = await this.markConversationRead(this.chatIdentity(user), other);
    return { ok: true, count };
  }

  /** The chat identity for a signed-in user: admins share the "admin" inbox. */
  identityOf(user: IJwtPayload): string {
    return this.chatIdentity(user);
  }

  /**
   * Marks every unread message from `other` to `reader` as read, then tells `other` (blue ticks)
   * and the reader's other devices (so their unread badges clear). Returns how many were marked.
   */
  async markConversationRead(reader: string, other: string): Promise<number> {
    if (!this.parseChatPartner(other) || reader === other) return 0;
    const unread = await this.messageModel
      .find({ sender: other, receiver: reader, read: false })
      .select('_id')
      .limit(1000)
      .lean();
    if (!unread.length) return 0;
    const ids = unread.map((message) => message._id);
    const at = new Date();
    await this.messageModel.updateMany({ _id: { $in: ids } }, { $set: { read: true, readAt: at } });
    await this.messageModel.updateMany(
      { _id: { $in: ids }, deliveredAt: null },
      { $set: { deliveredAt: at } },
    );
    this.emitStatus(other, reader, ids, 'read', at);
    this.server?.to(this.userRoom(reader)).emit('conversation:read', { with: other });
    return ids.length;
  }

  private async markDeliveredOnConnect(identity: string) {
    const pending = await this.messageModel
      .find({ receiver: identity, read: false, deliveredAt: null })
      .select('_id sender')
      .limit(1000)
      .lean();
    if (!pending.length) return;
    const at = new Date();
    await this.messageModel.updateMany(
      { _id: { $in: pending.map((message) => message._id) } },
      { $set: { deliveredAt: at } },
    );
    const bySender = new Map<string, unknown[]>();
    for (const message of pending) {
      const sender = String(message.sender);
      bySender.set(sender, [...(bySender.get(sender) || []), message._id]);
    }
    bySender.forEach((ids, sender) => this.emitStatus(sender, identity, ids, 'delivered', at));
  }

  /** Tells the original sender that some of their messages were delivered or read. */
  private emitStatus(
    sender: string,
    receiver: string,
    ids: unknown[],
    status: 'delivered' | 'read',
    at: Date,
  ) {
    this.server
      ?.to(this.userRoom(sender))
      .emit('message:status', { with: receiver, messageIds: ids.map(String), status, at });
  }

  private async isOnline(identity: string): Promise<boolean> {
    if (!this.server) return false;
    const sockets = await this.server.in(this.userRoom(identity)).fetchSockets();
    return sockets.length > 0;
  }

  private async isBlocked(a: string, b: string): Promise<boolean> {
    return Boolean(
      await this.chatBlockModel.exists({
        $or: [
          { blocker: a, blocked: b },
          { blocker: b, blocked: a },
        ],
      }),
    );
  }

  /** "admin" or a valid user id; anything else is ignored. */
  private parseChatPartner(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const id = value.trim();
    if (id === 'admin') return id;
    return Types.ObjectId.isValid(id) && /^[a-f\d]{24}$/i.test(id) ? id : null;
  }

  //  admin sending broadcast message to selected users
  @SubscribeMessage('broadcastMessage')
  async handleBroadcast(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    )
    data: BroadcastMessageDto,
  ) {
    const user = await this.requireSocketUser(client);
    if (!AllAdminRoles.includes(user.role as AdminRole)) {
      throw new WsException('Admin role required');
    }
    this.assertRateLimit(`broadcast:${user.id}`, 5);

    return this.broadcastMessage(data);
  }

  async broadcastMessage(data: BroadcastMessageDto) {
    const sender = 'admin';
    const { receiverCriteria, content } = data;
    const { role, region, searchBy } = receiverCriteria;

    const searchCriteria: any = {
      isActive: { $ne: false },
      isBanned: { $ne: true },
    };
    if (searchBy) {
      const escapedSearch = searchBy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      searchCriteria.$or = [
        { firstName: new RegExp(escapedSearch, 'i') },
        { middleName: new RegExp(escapedSearch, 'i') },
        { lastName: new RegExp(escapedSearch, 'i') },
        { email: new RegExp(escapedSearch, 'i') },
        { specialty: new RegExp(escapedSearch, 'i') },
        { licenseNumber: new RegExp(escapedSearch, 'i') },
        { membershipId: new RegExp(escapedSearch, 'i') },
      ];
    }
    if (role) searchCriteria.role = role;
    if (region) searchCriteria.region = region;

    const receivers = await this.userModel.find(searchCriteria).lean();
    const BATCH_SIZE = 50;

    // Process receivers in batches to avoid overwhelming the database
    let delivered = 0;
    for (let i = 0; i < receivers.length; i += BATCH_SIZE) {
      const batch = receivers.slice(i, i + BATCH_SIZE);

      await Promise.all(
        batch.map(async (receiver) => {
          try {
            await this.sendMessage({
              sender,
              receiver: receiver._id.toString(),
              content,
            });
            delivered += 1;
          } catch (error) {
            console.error(`Failed to send broadcast message to ${receiver._id}:`, error.message);
          }
        }),
      );
    }

    return { matched: receivers.length, delivered };
  }

  private extractSocketToken(client: Socket): string | undefined {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken) return authToken;

    const authorization = client.handshake.headers.authorization;
    if (typeof authorization !== 'string') return undefined;
    const [type, token] = authorization.split(' ');
    return type === 'Bearer' ? token : undefined;
  }

  private async requireSocketUser(client: AuthenticatedSocket): Promise<IJwtPayload> {
    if (!client.data.user || !client.data.accessToken) {
      throw new WsException('Authentication required');
    }
    try {
      const user = await this.authService.validateToken(client.data.accessToken);
      client.data.user = user;
      return user;
    } catch {
      client.emit('auth_error', { message: 'Session expired or revoked' });
      client.disconnect(true);
      throw new WsException('Authentication required');
    }
  }

  private chatIdentity(user: IJwtPayload): string {
    return AllAdminRoles.includes(user.role as AdminRole) ? 'admin' : user.id;
  }

  private userRoom(userId: string): string {
    return `user:${userId}`;
  }

  private emitToConversation(sender: string, receiver: string, message: Message) {
    let target = this.server.to(this.userRoom(sender));
    if (receiver !== sender) target = target.to(this.userRoom(receiver));
    target.emit(`newMessage_${[sender, receiver].sort().join('_')}`, message);
    // One app-wide event too, so contact lists and unread badges update live.
    target.emit('message:new', message);
  }

  /** Soft rate limit for chatty events (typing, read receipts): drop instead of erroring. */
  private withinRateLimit(key: string, limit: number): boolean {
    const now = Date.now();
    const attempts = (this.messageRateLimits.get(key) || []).filter((t) => t > now - 60_000);
    if (attempts.length >= limit) return false;
    attempts.push(now);
    this.messageRateLimits.set(key, attempts);
    return true;
  }

  private assertRateLimit(key: string, limit: number) {
    const now = Date.now();
    const windowStart = now - 60_000;
    const attempts = (this.messageRateLimits.get(key) || []).filter(
      (timestamp) => timestamp > windowStart,
    );

    if (attempts.length >= limit) throw new WsException('Too many requests');
    attempts.push(now);
    this.messageRateLimits.set(key, attempts);
  }
}
