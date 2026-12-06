import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';
import { PwaInstallation } from './pwa-installation.schema';
import { WebPushSubscription } from './web-push-subscription.schema';
import { User } from '../users/schema/users.schema';
import { ReportPwaInstallDto } from './dto/report-pwa-install.dto';
import { ListPwaInstallsQueryDto } from './dto/list-pwa-installs-query.dto';
import { ISuccessResponse } from '../_global/interface/success-response';

@Injectable()
export class PwaInstallService {
  private readonly logger = new Logger(PwaInstallService.name);

  constructor(
    @InjectModel(PwaInstallation.name)
    private readonly pwaInstallModel: Model<PwaInstallation>,
    @InjectModel(WebPushSubscription.name)
    private readonly webPushModel: Model<WebPushSubscription>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {}

  async recordInstall(
    dto: ReportPwaInstallDto,
    userId?: string,
    headerUserAgent?: string,
  ): Promise<ISuccessResponse> {
    const deviceId = dto.deviceId.trim();
    const now = new Date();
    const platform = dto.platform || 'unknown';
    const browser = (dto.browser || 'Other').trim().slice(0, 60);
    const displayMode = (dto.displayMode || 'standalone').trim().slice(0, 40);
    const source = dto.source || 'standalone_launch';
    const userAgent = (dto.userAgent || headerUserAgent || '').trim().slice(0, 300);

    const setFields: Record<string, unknown> = {
      platform,
      browser,
      displayMode,
      lastSeenAt: now,
    };

    if (userAgent) setFields.userAgent = userAgent;
    if (source === 'appinstalled') setFields.source = 'appinstalled';

    if (userId && mongoose.Types.ObjectId.isValid(userId)) {
      setFields.userId = new mongoose.Types.ObjectId(userId);
    }

    const doc = await this.pwaInstallModel
      .findOneAndUpdate(
        { deviceId },
        {
          $set: setFields,
          $setOnInsert: {
            deviceId,
            installedAt: now,
            ...(source !== 'appinstalled' ? { source } : {}),
          },
          $inc: { launchCount: 1 },
        },
        { upsert: true, new: true },
      )
      .lean()
      .exec();

    this.logger.debug(
      `Recorded PWA ${source} for device ${deviceId.slice(0, 12)} (${platform}/${browser})`,
    );

    return {
      success: true,
      message: 'PWA installation recorded',
      data: {
        deviceId: doc.deviceId,
        platform: doc.platform,
        installedAt: doc.installedAt,
        lastSeenAt: doc.lastSeenAt,
      },
    };
  }

  async getAdminAnalytics(query: ListPwaInstallsQueryDto): Promise<ISuccessResponse> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 15));
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    // Fetch active web push user IDs once so we can accurately compute push-enabled install counts
    const [activePushUserIdsRaw, totalWebPushSubscriptions, platformCountsRaw] = await Promise.all([
      this.webPushModel.distinct('userId', { active: true }),
      this.webPushModel.countDocuments({ active: true }),
      this.pwaInstallModel.aggregate([
        { $group: { _id: '$platform', count: { $sum: 1 } } },
      ]),
    ]);

    const activePushUserIdStrings = new Set(activePushUserIdsRaw.map((id) => String(id)));
    const activePushObjectIds = activePushUserIdsRaw
      .filter((id) => mongoose.Types.ObjectId.isValid(String(id)))
      .map((id) => new mongoose.Types.ObjectId(String(id)));

    const [totalInstalls, linkedMemberIds, activeLast7Days, activeLast30Days, pushEnabledInstalls] =
      await Promise.all([
        this.pwaInstallModel.countDocuments(),
        this.pwaInstallModel.distinct('userId', { userId: { $ne: null } }),
        this.pwaInstallModel.countDocuments({ lastSeenAt: { $gte: sevenDaysAgo } }),
        this.pwaInstallModel.countDocuments({ lastSeenAt: { $gte: thirtyDaysAgo } }),
        activePushObjectIds.length
          ? this.pwaInstallModel.countDocuments({ userId: { $in: activePushObjectIds } })
          : Promise.resolve(0),
      ]);

    const byPlatform = { ios: 0, android: 0, desktop: 0, unknown: 0 };
    for (const row of platformCountsRaw) {
      const key = String(row._id || 'unknown') as keyof typeof byPlatform;
      if (key in byPlatform) byPlatform[key] = row.count;
      else byPlatform.unknown += row.count;
    }

    // Build table filter
    const filter: Record<string, unknown> = {};
    if (query.platform) {
      filter.platform = query.platform;
    }

    if (query.pushOnly === 'true') {
      filter.userId = { $in: activePushObjectIds };
    }

    const search = query.search?.trim();
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      const matchingUsers = await this.userModel
        .find({
          $or: [
            { fullName: regex },
            { email: regex },
            { membershipId: regex },
          ],
        })
        .select('_id')
        .limit(200)
        .lean()
        .exec();

      const matchingUserIds = matchingUsers.map((u) => u._id);
      const searchOr: Record<string, unknown>[] = [
        { deviceId: regex },
        { browser: regex },
        { platform: regex },
      ];
      if (matchingUserIds.length) {
        searchOr.push({ userId: { $in: matchingUserIds } });
      }
      filter.$or = searchOr;
    }

    const [rawItems, filteredTotal] = await Promise.all([
      this.pwaInstallModel
        .find(filter)
        .populate('userId', 'fullName email role membershipId region avatarUrl')
        .sort({ lastSeenAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.pwaInstallModel.countDocuments(filter),
    ]);

    const items = rawItems.map((item: any) => {
      const userObj = item.userId && typeof item.userId === 'object' ? item.userId : null;
      const uid = userObj?._id ? String(userObj._id) : item.userId ? String(item.userId) : null;
      return {
        _id: item._id,
        deviceId: item.deviceId,
        platform: item.platform,
        browser: item.browser,
        displayMode: item.displayMode,
        source: item.source,
        installedAt: item.installedAt,
        lastSeenAt: item.lastSeenAt,
        launchCount: item.launchCount || 1,
        pushEnabled: uid ? activePushUserIdStrings.has(uid) : false,
        user: userObj
          ? {
              _id: userObj._id,
              fullName: userObj.fullName,
              email: userObj.email,
              role: userObj.role,
              membershipId: userObj.membershipId,
              region: userObj.region,
            }
          : null,
      };
    });

    return {
      success: true,
      message: 'PWA install analytics fetched successfully',
      data: {
        summary: {
          totalInstalls,
          authenticatedMembers: linkedMemberIds.length,
          activeLast7Days,
          activeLast30Days,
          pushEnabledInstalls,
          totalWebPushSubscriptions,
          byPlatform,
        },
        items,
        meta: {
          totalItems: filteredTotal,
          currentPage: page,
          totalPages: Math.max(1, Math.ceil(filteredTotal / limit)),
          itemsPerPage: limit,
        },
      },
    };
  }
}
