import { AdminRole } from '../admin/admin.constant';
import { UserRole } from './user.constant';
import { UsersService } from './users.service';

describe('UsersService contact privacy', () => {
  const profile = {
    _id: { toString: () => 'member-2' },
    fullName: 'Ada Member',
    email: 'ada@example.com',
    phone: '+2348000000000',
    membershipId: 'CM0002',
  };
  const userModel = {
    findById: jest.fn(() => ({ lean: jest.fn().mockResolvedValue(profile) })),
  } as any;
  const service = new UsersService(userModel, null, null, null, null);

  const requester = (id: string, role: UserRole | AdminRole) =>
    ({ id, role } as any);

  beforeEach(() => jest.clearAllMocks());

  it('omits email and phone when a member views another member', async () => {
    const response = await service.findOne('member-2', requester('member-1', UserRole.DOCTOR));

    expect(response.data).not.toHaveProperty('email');
    expect(response.data).not.toHaveProperty('phone');
    expect(response.data).toMatchObject({ fullName: 'Ada Member', membershipId: 'CM0002' });
  });

  it('keeps contact details in the member own profile', async () => {
    const response = await service.findOne('member-2', requester('member-2', UserRole.DOCTOR));

    expect(response.data).toMatchObject({
      email: 'ada@example.com',
      phone: '+2348000000000',
    });
  });

  it('keeps contact details available to authorized administrators', async () => {
    const response = await service.findOne(
      'member-2',
      requester('admin-1', AdminRole.MEMBER_MANAGER),
    );

    expect(response.data).toMatchObject({
      email: 'ada@example.com',
      phone: '+2348000000000',
    });
  });
});

describe('UsersService credential privacy', () => {
  const secrets = {
    password: '$2b$10$hash',
    passwordResetToken: 'reset-token',
    passwordResetTokenExpires: new Date(),
    verificationCode: '123456',
    verificationCodeExpires: new Date(),
    refreshSessions: [{ sessionId: 's1', tokenHash: 'h1' }],
    tokenVersion: 3,
  };
  const record = {
    _id: { toString: () => 'member-2' },
    fullName: 'Ada Member',
    email: 'ada@example.com',
    statusText: 'On call this weekend',
    ...secrets,
  };
  const chain = (result: any) => {
    const query: any = {};
    ['sort', 'limit', 'skip'].forEach((method) => (query[method] = jest.fn(() => query)));
    query.lean = jest.fn().mockResolvedValue(result);
    return query;
  };
  const userModel = {
    find: jest.fn(() => chain([record])),
    findById: jest.fn(() => chain(record)),
    countDocuments: jest.fn().mockResolvedValue(1),
  } as any;
  const service = new UsersService(userModel, null, null, null, null);
  const requester = (id: string, role: UserRole | AdminRole) => ({ id, role } as any);

  const expectNoSecrets = (data: any) =>
    Object.keys(secrets).forEach((key) => expect(data).not.toHaveProperty(key));

  it('never returns credentials in the member directory', async () => {
    const asMember: any = await service.findAll({}, requester('member-1', UserRole.DOCTOR));
    const asAdmin: any = await service.findAll({}, requester('admin-1', AdminRole.MEMBER_MANAGER));

    expectNoSecrets(asMember.data.items[0]);
    expectNoSecrets(asAdmin.data.items[0]);
    expect(asMember.data.items[0]).toMatchObject({ statusText: 'On call this weekend' });
  });

  it('never returns credentials for a single profile, including your own', async () => {
    expectNoSecrets((await service.findOne('member-2', requester('member-1', UserRole.DOCTOR))).data);
    expectNoSecrets((await service.findOne('member-2', requester('member-2', UserRole.DOCTOR))).data);
  });

  it('lists only members with a status, newest first, when asked', async () => {
    await service.findAll({ withStatus: 'true' }, requester('member-1', UserRole.DOCTOR));

    expect(userModel.find).toHaveBeenLastCalledWith(
      expect.objectContaining({ statusText: { $nin: [null, ''] } }),
    );
    const query = userModel.find.mock.results.at(-1).value;
    expect(query.sort).toHaveBeenCalledWith({ statusUpdatedAt: -1 });
  });
});
