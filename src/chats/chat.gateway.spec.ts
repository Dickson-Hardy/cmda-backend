import { WsException } from '@nestjs/websockets';
import { ChatGateway } from './chat.gateway';
import { UserRole } from '../users/user.constant';

describe('ChatGateway security boundaries', () => {
  const makeGateway = (authService: any = {}) =>
    new ChatGateway({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, authService);

  it('disconnects a socket that does not provide a token', async () => {
    const gateway = makeGateway({ validateToken: jest.fn() });
    const client: any = {
      handshake: { auth: {}, headers: {} },
      data: {},
      emit: jest.fn(),
      disconnect: jest.fn(),
      join: jest.fn(),
      once: jest.fn(),
    };

    await gateway.handleConnection(client);

    expect(client.emit).toHaveBeenCalledWith('auth_error', { message: 'Authentication required' });
    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('joins only the verified user room', async () => {
    const payload: any = {
      id: '507f1f77bcf86cd799439011',
      email: 'member@example.com',
      role: UserRole.DOCTOR,
      type: 'access',
      tokenVersion: 0,
      exp: Math.floor(Date.now() / 1000) + 60,
    };
    const gateway = makeGateway({ validateToken: jest.fn().mockResolvedValue(payload) });
    const client: any = {
      handshake: { auth: { token: 'signed-token' }, headers: {} },
      data: {},
      emit: jest.fn(),
      disconnect: jest.fn(),
      join: jest.fn(),
      once: jest.fn(),
    };

    await gateway.handleConnection(client);

    expect(client.data.user).toEqual(payload);
    expect(client.join).toHaveBeenCalledWith(`user:${payload.id}`);
    expect(client.disconnect).not.toHaveBeenCalled();
    clearTimeout(client.data.expirationTimer);
  });

  it('derives the sender from the authenticated socket instead of client input', async () => {
    const socketUser: any = { id: 'verified-user', role: UserRole.DOCTOR };
    const gateway = makeGateway({ validateToken: jest.fn().mockResolvedValue(socketUser) });
    const sendMessage = jest.spyOn(gateway, 'sendMessage').mockResolvedValue({} as any);
    const client: any = {
      data: { user: socketUser, accessToken: 'signed-token' },
    };

    await gateway.handleMessage(client, {
      receiver: '507f1f77bcf86cd799439011',
      content: 'Hello',
      clientMessageId: '59d7e9f8-343e-4f59-8b34-26d486fef94f',
      sender: 'spoofed-user',
    } as any);

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sender: 'verified-user', receiver: '507f1f77bcf86cd799439011' }),
    );
  });

  it('rejects member attempts to use the admin broadcast channel', async () => {
    const socketUser: any = { id: 'member', role: UserRole.DOCTOR };
    const gateway = makeGateway({ validateToken: jest.fn().mockResolvedValue(socketUser) });
    const client: any = {
      data: { user: socketUser, accessToken: 'signed-token' },
    };

    await expect(
      gateway.handleBroadcast(client, { receiverCriteria: {}, content: 'Unauthorized' }),
    ).rejects.toBeInstanceOf(WsException);
  });

  it('emits private chat events only to the two participant rooms', () => {
    const gateway = makeGateway();
    const emit = jest.fn();
    const secondRoom = { emit };
    const firstRoom = { to: jest.fn().mockReturnValue(secondRoom), emit };
    (gateway as any).server = { to: jest.fn().mockReturnValue(firstRoom), emit: jest.fn() };

    (gateway as any).emitToConversation('member-a', 'member-b', { _id: 'message' });

    expect((gateway as any).server.to).toHaveBeenCalledWith('user:member-a');
    expect(firstRoom.to).toHaveBeenCalledWith('user:member-b');
    expect(emit).toHaveBeenCalledWith('newMessage_member-a_member-b', { _id: 'message' });
    expect((gateway as any).server.emit).not.toHaveBeenCalled();
  });

  it('allows legacy recipients whose isActive field is missing', async () => {
    const userModel = { exists: jest.fn().mockResolvedValue(true) };
    const chatBlockModel = { exists: jest.fn().mockResolvedValue(false) };
    const connection = { transaction: jest.fn().mockRejectedValue(new Error('stop after lookup')) };
    const gateway = new ChatGateway(
      {} as any,
      {} as any,
      userModel as any,
      chatBlockModel as any,
      {} as any,
      connection as any,
      {} as any,
    );

    await expect(
      gateway.sendMessage({ sender: 'member-a', receiver: 'member-b', content: 'Hello' }),
    ).rejects.toThrow('stop after lookup');

    expect(userModel.exists).toHaveBeenCalledWith({
      _id: 'member-b',
      isActive: { $ne: false },
      isBanned: { $ne: true },
    });
  });

  describe('typing and read receipts', () => {
    const A = '507f1f77bcf86cd799439011';
    const B = '507f1f77bcf86cd799439022';
    const roomsServer = () => {
      const emits: Array<{ room: string; event: string; payload: any }> = [];
      return {
        emits,
        server: {
          to: (room: string) => ({ emit: (event: string, payload: any) => emits.push({ room, event, payload }) }),
        },
      };
    };

    it('forwards typing only to the other member', async () => {
      const chatBlockModel = { exists: jest.fn().mockResolvedValue(false) };
      const gateway = new ChatGateway({} as any, {} as any, {} as any, chatBlockModel as any, {} as any, {} as any, {} as any);
      const { emits, server } = roomsServer();
      (gateway as any).server = server;
      const client: any = { data: { user: { id: A, role: UserRole.DOCTOR } } };

      await expect(gateway.handleTyping(client, { to: B, isTyping: true })).resolves.toEqual({ ok: true });
      expect(emits).toEqual([{ room: `user:${B}`, event: 'typing', payload: { from: A, isTyping: true } }]);
    });

    it('does not forward typing to a blocked member or an invalid id', async () => {
      const chatBlockModel = { exists: jest.fn().mockResolvedValue(true) };
      const gateway = new ChatGateway({} as any, {} as any, {} as any, chatBlockModel as any, {} as any, {} as any, {} as any);
      const { emits, server } = roomsServer();
      (gateway as any).server = server;
      const client: any = { data: { user: { id: A, role: UserRole.DOCTOR } } };

      await expect(gateway.handleTyping(client, { to: B })).resolves.toEqual({ ok: false });
      await expect(gateway.handleTyping(client, { to: '$where' })).resolves.toEqual({ ok: false });
      expect(emits).toHaveLength(0);
    });

    it('marks unread messages read and tells the sender which ones', async () => {
      const lean = jest.fn().mockResolvedValue([{ _id: 'm1' }, { _id: 'm2' }]);
      const messageModel = {
        find: jest.fn().mockReturnValue({ select: () => ({ limit: () => ({ lean }) }) }),
        updateMany: jest.fn().mockResolvedValue({}),
      };
      const gateway = new ChatGateway(messageModel as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
      const { emits, server } = roomsServer();
      (gateway as any).server = server;

      await expect(gateway.markConversationRead(B, A)).resolves.toBe(2);
      expect(messageModel.find).toHaveBeenCalledWith({ sender: A, receiver: B, read: false });
      const status = emits.find((e) => e.event === 'message:status');
      expect(status?.room).toBe(`user:${A}`);
      expect(status?.payload).toEqual(expect.objectContaining({ with: B, messageIds: ['m1', 'm2'], status: 'read' }));
      expect(emits.find((e) => e.event === 'conversation:read')?.room).toBe(`user:${B}`);
    });

    it('does nothing when there is nothing unread', async () => {
      const messageModel = {
        find: jest.fn().mockReturnValue({ select: () => ({ limit: () => ({ lean: jest.fn().mockResolvedValue([]) }) }) }),
        updateMany: jest.fn(),
      };
      const gateway = new ChatGateway(messageModel as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
      (gateway as any).server = roomsServer().server;

      await expect(gateway.markConversationRead(B, A)).resolves.toBe(0);
      expect(messageModel.updateMany).not.toHaveBeenCalled();
    });
  });
});
