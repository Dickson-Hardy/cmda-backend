import { randomBytes } from 'crypto';
import { verifyUnsubscribeToken } from './unsubscribe.util';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ISuccessResponse } from '../_global/interface/success-response';
import { User } from './schema/users.schema';
import { UserPaginationQueryDto } from './dto/user-pagination.dto';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { TransitionStatus, UserRole, getUserExperienceCategory } from './user.constant';
import { json2csv } from 'json-2-csv';
import { UserSettings } from './schema/user-settings.schema';
import { UpdateUserSettingsDto } from './dto/user-settings.dto';
import { UserTransition } from './schema/user-transition.schema';
import { CreateUserTransitionDto } from './dto/create-transition.dto';
import { EmailService } from '../email/email.service';
import { PipelineStage } from 'mongoose';
import { CreateMemberDto } from './dto/create-member.dto';
import { UpdateMemberDto } from './dto/update-member.dto';
import * as bcrypt from 'bcryptjs';
import { EventAudience } from '../events/events.constant';
import { escapeRegex } from '../_common/escape-regex.util';
import { activeStatusFilter, isStatusExpired } from './status-expiry';
import { AdminRole, AllAdminRoles } from '../admin/admin.constant';
import { IJwtPayload } from '../_global/interface/jwt-payload';

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(UserSettings.name) private userSettingsModel: Model<UserSettings>,
    @InjectModel(UserTransition.name) private transitionModel: Model<UserTransition>,
    private cloudinaryService: CloudinaryService,
    private emailService: EmailService,
  ) {}

  async findAll(query: UserPaginationQueryDto, requester?: IJwtPayload): Promise<ISuccessResponse> {
    const { searchBy, limit, page, role, region } = query;
    // Calls without a requester originate from the admin-only member-management service.
    const isAdmin = !requester || AllAdminRoles.includes(requester.role as AdminRole);
    const perPage = Number(limit) || 10;
    const currentPage = Number(page) || 1;
    const searchCriteria: any = {};
    if (searchBy) {
      const trimmedSearchBy = searchBy.trim();
      searchCriteria.$or = await [
        { firstName: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { middleName: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { lastName: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { gender: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { fullName: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        ...(isAdmin
          ? [{ email: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } }]
          : []),
        { specialty: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { licenseNumber: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { membershipId: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
      ];
    }
    if (role) searchCriteria.role = role;
    if (region) searchCriteria.region = region;
    const withStatus = query.withStatus === 'true';
    if (withStatus) {
      searchCriteria.statusText = { $nin: [null, ''] };
      searchCriteria.$and = [activeStatusFilter()];
    }

    const users = await this.userModel
      .find(searchCriteria)
      .sort(withStatus ? { statusUpdatedAt: -1 } : { createdAt: -1 })
      .limit(perPage)
      .skip(perPage * (currentPage - 1))
      .lean();
    const totalItems = await this.userModel.countDocuments(searchCriteria);
    const totalPages = Math.ceil(totalItems / perPage);

    return {
      success: true,
      message: 'Users fetched successfully',
      data: {
        items: users.map((user) =>
          isAdmin ? this.stripSecrets(user) : this.hideContactDetails(user),
        ),
        meta: { currentPage, itemsPerPage: perPage, totalItems, totalPages },
      },
    };
  }

  async exportAll(query: UserPaginationQueryDto): Promise<any> {
    const { searchBy, role, region } = query;
    const searchCriteria: any = {};
    if (searchBy) {
      const trimmedSearchBy = searchBy.trim();
      searchCriteria.$or = await [
        { firstName: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { middleName: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { lastName: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { gender: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { fullName: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { email: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { specialty: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { licenseNumber: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
        { membershipId: { $regex: escapeRegex(trimmedSearchBy), $options: 'i' } },
      ];
    }
    if (role) searchCriteria.role = role;
    if (region) searchCriteria.region = region;

    const pipeline: PipelineStage[] = [
      { $match: searchCriteria },
      { $sort: { createdAt: -1 } },
      {
        $project: {
          _id: 0,
          MEMBER_ID: '$membershipId',
          FIRST_NAME: '$firstName',
          MIDDLE_NAME: '$middleName',
          LAST_NAME: '$lastName',
          GENDER: '$gender',
          EMAIL: '$email',
          PHONE: { $ifNull: ['$phone', '--'] },
          BIRTH_DATE: {
            $cond: {
              if: '$dateOfBirth',
              then: {
                $dateToString: { format: '%d-%b-%Y', date: '$dateOfBirth' },
              },
              else: '--',
            },
          },
          ROLE: '$role',
          REGION: '$region',
          SUBSCRIPTION: {
            $cond: { if: '$subscribed', then: 'Active', else: 'Inactive' },
          },
          DATE_JOINED: {
            $dateToString: { format: '%d-%b-%Y', date: '$createdAt' },
          },
        },
      },
    ];

    const users = await this.userModel.aggregate(pipeline);
    const csv = await json2csv(users);

    return csv;
  }

  async getStats(): Promise<ISuccessResponse> {
    const todayISO = new Date().toISOString().split('T')[0]; // Get today's date in YYYY-MM-DD format
    const startOfToday = new Date(`${todayISO}T00:00:00.000Z`);
    const endOfToday = new Date(`${todayISO}T23:59:59.999Z`);

    const firstDayOfMonthISO = new Date(new Date().getFullYear(), new Date().getMonth(), 1)
      .toISOString()
      .split('T')[0];
    const startOfMonth = new Date(`${firstDayOfMonthISO}T00:00:00.000Z`);
    const firstDayOfNextMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1)
      .toISOString()
      .split('T')[0];
    const endOfMonth = new Date(`${firstDayOfNextMonth}T00:00:00.000Z`);

    const totalMembers = await this.userModel.countDocuments();
    const totalStudents = await this.userModel.countDocuments({ role: UserRole.STUDENT });
    const totalDoctors = await this.userModel.countDocuments({ role: UserRole.DOCTOR });
    const totalGlobalNetworks = await this.userModel.countDocuments({
      role: UserRole.GLOBALNETWORK,
    });

    // Users registered today
    const registeredToday = await this.userModel.countDocuments({
      createdAt: { $gte: startOfToday, $lte: endOfToday },
    });

    // Users registered this month
    const registeredThisMonth = await this.userModel.countDocuments({
      createdAt: { $gte: startOfMonth, $lt: endOfMonth },
    });

    return {
      success: true,
      message: 'User statistics calculated successfully',
      data: {
        totalMembers,
        totalStudents,
        totalDoctors,
        totalGlobalNetworks,
        registeredToday,
        registeredThisMonth,
      },
    };
  }

  async findOne(id: string, requester: IJwtPayload): Promise<ISuccessResponse> {
    let user: any;
    if (id.startsWith('CM')) {
      user = await this.userModel.findOne({ membershipId: id }).lean();
    } else {
      user = await this.userModel.findById(id).lean();
    }
    if (!user) {
      throw new NotFoundException('User with id/membershipId does not exist');
    }
    return {
      success: true,
      message: 'User fetched successfully',
      data:
        AllAdminRoles.includes(requester.role as AdminRole) ||
        user._id.toString() === requester.id
          ? this.stripSecrets(user)
          : this.hideContactDetails(user),
    };
  }

  // Lean queries skip the schema's toJSON transform, so credentials must be removed here.
  private stripSecrets<T extends Record<string, any>>(user: T): T {
    const {
      password: _password,
      passwordResetToken: _passwordResetToken,
      passwordResetTokenExpires: _passwordResetTokenExpires,
      verificationCode: _verificationCode,
      verificationCodeExpires: _verificationCodeExpires,
      refreshSessions: _refreshSessions,
      tokenVersion: _tokenVersion,
      dispatchLastFeedbackSequence: _dispatchLastFeedbackSequence,
      dispatchConsentFeedbackSequence: _dispatchConsentFeedbackSequence,
      dispatchConsentChangedAt: _dispatchConsentChangedAt,
      ...safe
    } = user;
    if (isStatusExpired(safe)) {
      delete (safe as any).statusText;
      delete (safe as any).statusUpdatedAt;
      delete (safe as any).statusExpiresAt;
    }
    return safe as T;
  }

  private hideContactDetails<T extends Record<string, any>>(user: T): Omit<T, 'email' | 'phone'> {
    const { email: _email, phone: _phone, ...publicProfile } = this.stripSecrets(user);
    return publicProfile;
  }

  async getSettings(user: string): Promise<ISuccessResponse> {
    const [settings,member] = await Promise.all([
      this.userSettingsModel.findOne({ user }).lean(),
      this.userModel.findById(user).select('dispatchLastFeedbackSequence notificationPreferences').lean(),
    ]);
    return { success:true,message:'User settings fetched successfully',data:{...(settings || {}),...((member as any)?.notificationPreferences || {}),marketingConsentVersion:Number((member as any)?.dispatchLastFeedbackSequence || 0)} };
  }

  async updateSettings(user: string, dto: UpdateUserSettingsDto): Promise<ISuccessResponse> {
    const member:any = await this.userModel.findById(user).select('notificationPreferences dispatchLastFeedbackSequence').lean();
    if (!member) throw new NotFoundException('Member not found');
    const version=Number(member.dispatchLastFeedbackSequence || 0);
    const changesConsent=dto.marketing !== undefined && dto.marketing !== member.notificationPreferences?.marketing;
    if(changesConsent && dto.marketing===true && version>0 && (dto.marketingConsentConfirmed!==true || dto.marketingConsentVersion!==version)) {
      throw new ConflictException('Refresh your preferences and explicitly confirm that you want to receive marketing emails again.');
    }
    const {marketingConsentConfirmed:_confirmation,marketingConsentVersion:_version,...values}=dto;
    const notificationFields=['pushNotifications','emailNotifications','events','payments','announcements','reminders','marketing'];
    const notificationPreferences=Object.fromEntries(notificationFields.filter(field=>values[field]!==undefined).map(field=>[field,values[field]]));
    if(Object.keys(notificationPreferences).length){
      const filter:any={_id:user};
      // Do not accept a preference change over an opt-out arriving during this request.
      if(changesConsent && dto.marketing===true)filter.$or=[{dispatchLastFeedbackSequence:version},...(version===0?[{dispatchLastFeedbackSequence:{$exists:false}}]:[])];
      const updated=await this.userModel.updateOne(filter,{$set:{...Object.fromEntries(Object.entries(notificationPreferences).map(([field,value])=>[`notificationPreferences.${field}`,value])),...(changesConsent?{dispatchConsentChangedAt:new Date(),dispatchConsentFeedbackSequence:version}:{})}});
      if(!updated.matchedCount)throw new ConflictException('Preferences changed while saving. Refresh and try again.');
    }
    const settings=await this.userSettingsModel.findOneAndUpdate({user},{$set:values,$setOnInsert:{user}},{new:true,upsert:true,setDefaultsOnInsert:true});
    return {success:true,message:'User settings updated successfully',data:{...settings.toObject(),marketingConsentVersion:version}};
  }

  /**
   * Apply an unsubscribe link token. Always returns false for unknown/invalid
   * tokens so the public endpoint cannot reveal whether an address is registered.
   */
  async unsubscribeByToken(token?: string): Promise<boolean> {
    const email = verifyUnsubscribeToken(token);
    if (!email) return false;

    const user = await this.userModel.findOne({
      email: { $regex: `^${escapeRegex(email)}$`, $options: 'i' },
    }).select('_id');
    if (!user) return false;

    await this.userModel.updateOne(
      { _id: user._id },
      {
        $set: {
          'notificationPreferences.marketing': false,
          dispatchConsentChangedAt: new Date(),
        },
      },
    );
    return true;
  }

  async getTransition(user: string): Promise<ISuccessResponse> {
    const transition = await this.transitionModel.findOne({ user });
    return {
      success: true,
      message: 'User transition info fetched successfully',
      data: transition,
    };
  }
  async getAllTransitions(): Promise<ISuccessResponse> {
    const transitions = await this.transitionModel.find().populate('user', '_id fullName role');
    return {
      success: true,
      message: 'All transition requests fetched successfully',
      data: transitions,
    };
  }

  async createTransition(
    user: string,
    createUserTransitionDto: CreateUserTransitionDto,
  ): Promise<ISuccessResponse> {
    const transition = await this.transitionModel.findOneAndUpdate(
      { user },
      createUserTransitionDto,
      { new: true, upsert: true },
    );
    return {
      success: true,
      message: 'User transition info updated successfully',
      data: transition,
    };
  }

  async updateTransitionStatus(id: string, status: TransitionStatus): Promise<ISuccessResponse> {
    const transition = await this.transitionModel
      .findByIdAndUpdate(id, { status }, { new: true })
      .populate('user', '_id role fullName email');

    if (!transition) {
      throw new NotFoundException('Transition request not found');
    }

    const { user, region, specialty, licenseNumber }: any = transition;

    if (status === TransitionStatus.COMPLETED) {
      if (!user) {
        throw new BadRequestException('Transition request is not linked to a valid member');
      }

      const newRole =
        user.role === UserRole.STUDENT ? UserRole.DOCTOR : UserRole.GLOBALNETWORK;

      await this.userModel.findByIdAndUpdate(user._id, {
        region,
        specialty,
        licenseNumber,
        role: newRole,
        admissionYear: null,
        yearOfStudy: null,
      });

      await this.transitionModel.findByIdAndDelete(transition._id);

      const res = await this.emailService.sendTransitionSuccessEmal({
        name: user.fullName,
        email: user.email,
        oldRole: user.role,
        newRole,
        specialty,
        licenseNumber,
        newRegion: region,
      });

      if (!res?.success) {
        this.logger.error(
          `Transition ${transition._id} was completed but the confirmation email to ${user.email} could not be sent`,
        );
      }
    }

    return {
      success: true,
      message: 'User transition changed to ' + status,
      data: transition,
    };
  }

  async remove(membershipId: string): Promise<ISuccessResponse> {
    const user = await this.userModel.findOneAndDelete({ membershipId });
    if (!user) {
      throw new NotFoundException('User with membershipId does not exist');
    }
    if (user.avatarCloudId) {
      await this.cloudinaryService.deleteFile(user.avatarCloudId);
    }

    return {
      success: true,
      message: 'User deleted successfully',
      data: user,
    };
  }

  async createMember(createMemberDto: CreateMemberDto): Promise<ISuccessResponse> {
    try {
      const {
        email,
        role,
        admissionYear, // student
        yearOfStudy, // student
        licenseNumber, // doctor || globalnetwork
        specialty, // doctor || globalnetwork
        yearsOfExperience, // doctor || globalnetwork
        ...createUserDto
      } = createMemberDto;

      const isExists = await this.userModel.findOne({
        email: { $regex: `^${escapeRegex(email)}$`, $options: 'i' },
      });
      if (isExists) {
        throw new ConflictException('Email already exists');
      }

      // check for role specific fields and throw error
      if (role === UserRole.STUDENT) {
        if (!admissionYear || !yearOfStudy)
          throw new BadRequestException('admissionYear, yearOfStudy are compulsory for students');
      } else {
        if (!licenseNumber || !specialty || !yearsOfExperience) {
          throw new BadRequestException(
            'licenseNumber, specialty, yearsOfExperience are compulsory for doctors / globalnetwork members',
          );
        }
      }

      // generate password
      const password = randomBytes(12).toString('base64url');

      // hash password
      const hashedPassword = await bcrypt.hash(password, 10);
      // create user based on role && ignore non-related fields

      const user = await this.userModel.create({
        ...createUserDto,
        email,
        password: hashedPassword,
        role,
        ...(role === UserRole.STUDENT
          ? { admissionYear, yearOfStudy }
          : { licenseNumber, specialty, yearsOfExperience }),
      });

      await this.emailService.sendMemberCredentialsEmail({
        name: createUserDto.firstName,
        email,
        password,
        userId: user._id.toString(),
        role: user.role,
      });

      return {
        success: true,
        message: 'Member account created successfully',
        data: user,
      };
    } catch (error) {
      if (error.code === 11000) {
        throw new ConflictException('Email already exists');
      }
      throw error;
    }
  }

  async updateMember(id: string, updateMemberDto: UpdateMemberDto): Promise<ISuccessResponse> {
    const NON_EDITABLES = [
      '_id',
      'membershipId',
      'eventsRegistered',
      'avatarUrl',
      'avatarCloudId',
      'role',
    ];
    NON_EDITABLES.forEach((key) => {
      delete updateMemberDto[key];
    });

    let user: User;
    if (id.startsWith('CM')) {
      user = await this.userModel.findOne({ membershipId: id });
    } else {
      user = await this.userModel.findById(id);
    }
    if (!user) {
      throw new NotFoundException('User with id/membershipId does not exist');
    }

    const {
      admissionYear,
      yearOfStudy,
      licenseNumber,
      specialty,
      yearsOfExperience,
      ...otherUpdateData
    } = updateMemberDto;

    const newUser = await this.userModel.findByIdAndUpdate(
      user._id,
      {
        ...otherUpdateData,
        ...(user.role === UserRole.STUDENT
          ? { admissionYear, yearOfStudy }
          : { licenseNumber, specialty, yearsOfExperience }),
      },
      { new: true },
    );

    return {
      success: true,
      message: 'Member profile updated successfully',
      data: newUser,
    };
  }

  /**
   * Get user's experience category for event visibility
   * @param user - User document
   * @returns EventAudience enum value
   */
  getUserExperienceCategory(user: User): EventAudience {
    return getUserExperienceCategory(user.role as UserRole, user.yearsOfExperience);
  }

  /**
   * Check if user can see a specific conference based on member groups
   * @param user - User document
   * @param membersGroup - Array of member groups for the conference
   * @returns boolean indicating visibility
   */
  canUserSeeConference(user: User, membersGroup: EventAudience[]): boolean {
    const userCategory = this.getUserExperienceCategory(user);

    // Check if user's category is in the conference's member groups
    if (membersGroup.includes(userCategory)) {
      return true;
    }

    // Check for legacy support - if conference includes old DOCTOR enum
    // and user is any doctor category, allow access
    if (
      membersGroup.includes(EventAudience.DOCTOR) &&
      (userCategory === EventAudience.DOCTOR_0_5_YEARS ||
        userCategory === EventAudience.DOCTOR_ABOVE_5_YEARS)
    ) {
      return true;
    }

    return false;
  }

  /**
   * Get user's member group string for payment plan and conference filtering
   * @param user - User document
   * @returns string representing the user's member group
   */
  getUserMemberGroup(user: User): string {
    if (!user?.role) return EventAudience.STUDENT;
    return this.getUserExperienceCategory(user);
  }
}
