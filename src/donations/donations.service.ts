import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreateDonationDto } from './dto/create-donation.dto';
import { InjectModel } from '@nestjs/mongoose';
import { User } from '../users/schema/users.schema';
import { Model, PipelineStage, Types } from 'mongoose';
import { PaystackService } from '../paystack/paystack.service';
import { ISuccessResponse } from '../_global/interface/success-response';
import { ConfigService } from '@nestjs/config';
import { InitDonationDto } from './dto/init-donation.dto';
import { Donation } from './donation.schema';
import { PaginationQueryDto } from '../_global/dto/pagination-query.dto';
import { json2csv } from 'json-2-csv';
import { DonationPaginationQueryDto } from './dto/donation-pagination.dto';
import { EmailService } from '../email/email.service';
import { PaypalService } from '../paypal/paypal.service';
import { UserRole } from '../users/user.constant';
import ShortUniqueId from 'short-unique-id';
import { PaymentIntentsService } from '../payment-intents/payment-intents.service';
import {
  PaymentIntentContext,
  PaymentIntentProvider,
} from '../payment-intents/payment-intent.schema';
import { escapeRegex } from '../_common/escape-regex.util';
import { NotificationDispatcherService } from '../notifications/notification-dispatcher.service';
import { NotificationType } from '../notifications/notification.constant';

@Injectable()
export class DonationsService {
  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(Donation.name) private donationModel: Model<Donation>,
    private paystackService: PaystackService,
    private configService: ConfigService,
    private emailService: EmailService,
    private paypalService: PaypalService,
    private paymentIntentsService: PaymentIntentsService,
    private notificationDispatcher?: NotificationDispatcherService,
  ) {}

  async init(id: string, createDonationDto: InitDonationDto): Promise<ISuccessResponse> {
    const { totalAmount, recurring, frequency, areasOfNeed, currency } = createDonationDto;
    const user = await this.userModel.findById(id);
    if (!user) throw new NotFoundException('User not found');
    const minimumAmount = user.role === UserRole.GLOBALNETWORK ? 5 : 500;
    if (totalAmount < minimumAmount) {
      throw new BadRequestException(`Donation amount must be at least ${minimumAmount}`);
    }
    if (user.role !== UserRole.GLOBALNETWORK && currency !== 'NGN') {
      throw new BadRequestException('Local donations must be paid in NGN');
    }
    const calculatedTotal = areasOfNeed.reduce((sum, item) => sum + Number(item.amount), 0);
    if (Math.round(calculatedTotal * 100) !== Math.round(totalAmount * 100)) {
      throw new BadRequestException('Donation total does not match the selected areas of need');
    }
    let transaction: any;
    let donation: Donation;
    const { randomUUID } = new ShortUniqueId({ length: 6, dictionary: 'alphanum_upper' });

    // GLOBAL NETWORK DOCTORS
    if (user.role === UserRole.GLOBALNETWORK) {
      const supportedCurrencies = ['AUD', 'CAD', 'EUR', 'GBP', 'USD'];
      if (!supportedCurrencies.includes(currency)) {
        throw new BadRequestException('Select a supported PayPal currency');
      }
      const paymentSuccessUrl = this.configService.get<string>('PAYMENT_SUCCESS_URL');
      donation = await this.donationModel.create({
        reference: 'UNPAID-' + randomUUID(),
        isPaid: false,
        totalAmount,
        currency,
        recurring: recurring && frequency ? true : false,
        ...(frequency ? { frequency } : {}),
        areasOfNeed,
        user: user._id,
        source: 'PAYPAL',
      });

      const intent = await this.paymentIntentsService.createIntent({
        email: user.email,
        userId: user._id.toString(),
        amount: totalAmount,
        currency,
        provider: PaymentIntentProvider.PAYPAL,
        context: PaymentIntentContext.DONATION,
        contextData: {
          donationId: donation._id.toString(),
          memId: user.membershipId,
          recurring,
          frequency,
          areasOfNeed,
        },
      });
      await this.paymentIntentsService.linkContextEntity(intent.id, donation._id.toString());

      transaction = await this.paypalService.createOrder({
        amount: totalAmount,
        currency,
        description: 'DONATION',
        customId: intent.intentCode,
        requestId: intent.intentCode,
        items: areasOfNeed.map(({ name, amount }) => ({
          name: 'DONATION for ' + name,
          amount,
          quantity: 1,
        })),
        ...(paymentSuccessUrl
          ? {
              returnUrl: `${paymentSuccessUrl}?type=donation&source=paypal`,
              cancelUrl: `${paymentSuccessUrl}?type=donation&source=paypal&cancelled=true`,
            }
          : {}),
      });
      donation = await this.donationModel.findByIdAndUpdate(
        donation._id,
        { reference: transaction.id },
        { new: true },
      );
      await this.paymentIntentsService.updateProviderReference(intent.id, transaction.id);
    } else {
      // STUDENT AND DOCTORS - Create payment intent
      const intent = await this.paymentIntentsService.createIntent({
        email: user.email,
        userId: user._id.toString(),
        amount: totalAmount,
        currency: currency || 'NGN',
        provider: PaymentIntentProvider.PAYSTACK,
        context: PaymentIntentContext.DONATION,
        contextData: {
          recurring,
          frequency,
          areasOfNeed,
          memId: user.membershipId,
        },
      });

      donation = await this.donationModel.create({
        reference: intent.intentCode,
        isPaid: false,
        totalAmount,
        currency: currency || 'NGN',
        recurring: recurring && frequency ? true : false,
        ...(frequency ? { frequency } : {}),
        areasOfNeed,
        user: user._id,
        source: 'PAYSTACK',
      });

      await this.paymentIntentsService.linkContextEntity(intent.id, donation._id.toString());

      transaction = await this.paystackService.initializeTransaction({
        amount: totalAmount * 100,
        email: user.email,
        callback_url: this.configService.get('PAYMENT_SUCCESS_URL') + '?type=donation',
        metadata: JSON.stringify({
          desc: 'DONATION',
          intentId: intent.id,
          recurring,
          frequency,
          currency: currency || 'NGN',
          memId: user.membershipId,
          areasOfNeed,
          donationId: donation._id.toString(),
        }),
      });
      if (!transaction.status) {
        throw new Error(transaction.message);
      }

      await this.paymentIntentsService.attachCheckoutData(
        intent.id,
        transaction.data.authorization_url,
      );
      await this.paymentIntentsService.updateProviderReference(
        intent.id,
        transaction.data.reference,
      );
    }

    return {
      success: true,
      message: 'Donation session initiated',
      data:
        user.role === UserRole.GLOBALNETWORK
          ? transaction
          : {
              checkout_url: transaction.data.authorization_url,
              access_code: transaction.data.access_code,
              reference: transaction.data.reference,
            },
    };
  }

  async create(
    userId: string | undefined,
    createDonationDto: CreateDonationDto,
  ): Promise<ISuccessResponse> {
    const { reference, source } = createDonationDto;
    let donation: Donation;
    let user: User;

    const alreadyExist = await this.donationModel.findOne({ reference });
    if (alreadyExist?.isPaid) {
      if (!userId) {
        return {
          success: true,
          message: 'Donation payment was already confirmed',
          data: alreadyExist,
        };
      }
      throw new ConflictException('Donation with this reference has already been confirmed');
    }

    if (source && source?.toLowerCase() === 'paypal') {
      const transaction = await this.paypalService.captureOrGetCompletedOrder(reference);

      if (transaction?.status !== 'COMPLETED') {
        throw new Error(transaction.message || 'Payment with Paypal was NOT successful');
      }

      const details = transaction.purchase_units[0].payments.captures[0];
      const customId = details.custom_id || transaction.purchase_units?.[0]?.custom_id;
      const paymentIntent = customId?.startsWith('INT-')
        ? await this.paymentIntentsService.findByCode(customId)
        : null;
      let metadata: any;
      if (paymentIntent) {
        if (
          paymentIntent.provider !== PaymentIntentProvider.PAYPAL ||
          paymentIntent.context !== PaymentIntentContext.DONATION ||
          (userId && paymentIntent.user?.toString() !== userId) ||
          Math.round(Number(details.amount.value) * 100) !==
            Math.round(paymentIntent.amount * 100) ||
          details.amount.currency_code !== paymentIntent.currency
        ) {
          throw new NotFoundException('Donation reference not found for this user');
        }
        metadata = paymentIntent.contextData || {};
      } else {
        try {
          metadata = JSON.parse(Buffer.from(customId, 'base64').toString('utf-8'));
        } catch {
          throw new BadRequestException('Invalid PayPal donation metadata');
        }
      }
      const { donationId, memId } = metadata;

      user = paymentIntent
        ? await this.userModel.findById(paymentIntent.user)
        : await this.userModel.findOne({ membershipId: memId });
      if (!user || (userId && user._id.toString() !== userId)) {
        throw new NotFoundException('Donation reference not found for this user');
      }

      const pendingDonation = await this.donationModel.findById(donationId);
      if (!pendingDonation || (userId && pendingDonation.user.toString() !== userId)) {
        throw new NotFoundException('Donation record not found for this user');
      }

      donation = await this.donationModel.findByIdAndUpdate(
        donationId,
        { reference, isPaid: true },
        { new: true },
      );
      if (paymentIntent) {
        await this.paymentIntentsService.markAsSuccessful(paymentIntent.id, transaction);
      }
    } else {
      const transaction = await this.paystackService.verifyTransaction(reference);

      if (!transaction.status) {
        throw new Error(transaction.message);
      }
      const {
        amount,
        metadata: { recurring, frequency, currency, areasOfNeed, memId, donationId, intentId },
      } = transaction.data;

      user = await this.userModel.findOne({ membershipId: memId });
      if (!user || (userId && user._id.toString() !== userId)) {
        throw new NotFoundException('Donation reference not found for this user');
      }

      // Update existing intent if it exists, otherwise create new
      if (donationId) {
        const pendingDonation = await this.donationModel.findById(donationId);
        if (!pendingDonation || (userId && pendingDonation.user.toString() !== userId)) {
          throw new NotFoundException('Donation record not found for this user');
        }
        donation = await this.donationModel.findByIdAndUpdate(
          donationId,
          { reference, isPaid: true },
          { new: true },
        );

        if (intentId) {
          await this.paymentIntentsService.markAsSuccessful(intentId, transaction.data);
        }
      } else {
        // Fallback for old payments without intent
        donation = await this.donationModel.create({
          reference,
          totalAmount: amount / 100,
          currency,
          isPaid: true,
          recurring: recurring && frequency ? true : false,
          ...(frequency ? { frequency } : {}),
          areasOfNeed,
          user: user._id,
          source: 'PAYSTACK',
        });
      }
    }

    if (
      (user as any).notificationPreferences?.emailNotifications !== false &&
      (user as any).notificationPreferences?.payments !== false &&
      (await this.claimConfirmationEmail(donation._id.toString()))
    ) {
      try {
        await this.emailService.sendDonationConfirmedEmail({
          name: user.fullName,
          email: user.email,
        });
      } catch (emailError) {
        console.error('Failed to send donation confirmation email:', emailError);
        await this.releaseConfirmationEmail(donation._id.toString());
      }
    }
    void this.notificationDispatcher?.notify({
      userId: user._id.toString(),
      type: NotificationType.DONATION,
      title: 'Donation confirmed',
      body: 'Thank you. Your donation has been received successfully.',
      idempotencyKey: `donation:${donation._id}:paid`,
      preference: 'payments',
      data: { donationId: donation._id.toString(), paymentId: reference },
    });

    return {
      success: true,
      message: 'Donation saved successfully',
      data: donation,
    };
  }

  async findAll(query: DonationPaginationQueryDto): Promise<ISuccessResponse> {
    const { searchBy, limit, page, role, region, areasOfNeed } = query;
    const perPage = Number(limit) || 10;
    const currentPage = Number(page) || 1;

    // Filter: isPaid is true OR doesn't exist (for old records before isPaid field was added)
    const searchCriteria: any = {
      $or: [{ isPaid: true }, { isPaid: { $exists: false } }],
    };

    if (searchBy) {
      const searchNumber = Number(searchBy);
      const searchConditions = [
        { reference: { $regex: escapeRegex(searchBy), $options: 'i' } },
        !isNaN(searchNumber) ? { totalAmount: searchNumber } : false,
      ].filter(Boolean);

      // Combine isPaid filter with search conditions
      searchCriteria.$and = [
        { $or: [{ isPaid: true }, { isPaid: { $exists: false } }] },
        { $or: searchConditions },
      ];
      delete searchCriteria.$or;
    }

    if (areasOfNeed) {
      if (searchCriteria.$and) {
        searchCriteria.$and.push({ areasOfNeed: { $elemMatch: { name: areasOfNeed } } });
      } else {
        searchCriteria.areasOfNeed = { $elemMatch: { name: areasOfNeed } };
      }
    }

    const pipeline: PipelineStage[] = [
      { $match: searchCriteria },
      { $lookup: { from: 'users', localField: 'user', foreignField: '_id', as: 'user' } },
      { $unwind: '$user' },
      {
        $match: {
          $and: [role ? { 'user.role': role } : {}, region ? { 'user.region': region } : {}],
        },
      },
      {
        $project: {
          //  hide these
          'user.password': 0,
          'user.verificationCode': 0,
          'user.eventsRegistered': 0,
          'user.volunteerships': 0,
        },
      },
    ];

    const paginationCriteria: any = [
      { $sort: { createdAt: -1 } },
      { $skip: (currentPage - 1) * perPage },
      { $limit: perPage },
    ];

    const aggregatedDonors = await this.donationModel.aggregate(
      pipeline.concat(paginationCriteria),
    );

    let totalItems: any = await this.donationModel.aggregate(pipeline);
    totalItems = totalItems.length;
    const totalPages = Math.ceil(totalItems / perPage);

    return {
      success: true,
      message: 'Donation records fetched successfully',
      data: {
        items: aggregatedDonors,
        meta: { currentPage, itemsPerPage: perPage, totalItems, totalPages },
      },
    };
  }

  async exportAll(query: DonationPaginationQueryDto): Promise<any> {
    const { searchBy, role, region, areasOfNeed, userId } = query;

    // Filter: isPaid is true OR doesn't exist (for old records before isPaid field was added)
    const searchCriteria: any = {
      $or: [{ isPaid: true }, { isPaid: { $exists: false } }],
    };

    if (searchBy) {
      const searchNumber = Number(searchBy);
      const searchConditions = [
        { reference: { $regex: escapeRegex(searchBy), $options: 'i' } },
        !isNaN(searchNumber) ? { totalAmount: searchNumber } : false,
      ].filter(Boolean);

      // Combine isPaid filter with search conditions
      searchCriteria.$and = [
        { $or: [{ isPaid: true }, { isPaid: { $exists: false } }] },
        { $or: searchConditions },
      ];
      delete searchCriteria.$or;
    }

    if (areasOfNeed) {
      if (searchCriteria.$and) {
        searchCriteria.$and.push({ areasOfNeed: { $elemMatch: { name: areasOfNeed } } });
      } else {
        searchCriteria.areasOfNeed = { $elemMatch: { name: areasOfNeed } };
      }
    }

    if (userId) {
      if (searchCriteria.$and) {
        searchCriteria.$and.push({ user: new Types.ObjectId(userId) });
      } else {
        searchCriteria.user = new Types.ObjectId(userId);
      }
    }

    const pipeline: PipelineStage[] = [
      { $match: searchCriteria },
      {
        $lookup: {
          from: 'users',
          localField: 'user',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      {
        $match: {
          $and: [role ? { 'user.role': role } : {}, region ? { 'user.region': region } : {}],
        },
      },
      { $sort: { createdAt: -1 } },
      {
        $project: {
          _id: 0,
          DATE: {
            $dateToString: { format: '%d-%b-%Y', date: '$createdAt' },
          },
          SOURCE: { $ifNull: ['$source', 'N/A'] },
          REFERENCE: '$reference',
          CURRENCY: '$currency',
          TOTAL_AMOUNT: '$totalAmount',
          NAME: { $ifNull: ['$user.fullName', 'N/A'] },
          EMAIL: { $ifNull: ['$user.email', 'N/A'] },
          ROLE: { $ifNull: ['$user.role', 'N/A'] },
          REGION: { $ifNull: ['$user.region', 'N/A'] },
          FREQUENCY: { $ifNull: ['$frequency', 'One-time'] },
          AREAS_OF_NEED: {
            $reduce: {
              input: {
                $map: {
                  input: '$areasOfNeed',
                  as: 'area',
                  in: {
                    $concat: [
                      '$$area.name',
                      ' - ',
                      { $toString: '$$area.amount' },
                      ' ',
                      '$currency',
                    ],
                  },
                },
              },
              initialValue: '',
              in: {
                $concat: [
                  '$$value',
                  { $cond: { if: { $eq: ['$$value', ''] }, then: '', else: ', ' } },
                  '$$this',
                ],
              },
            },
          },
        },
      },
    ];

    const donations = await this.donationModel.aggregate(pipeline);

    const csv = await json2csv(donations);

    return csv;
  }

  async findUserDonations(id: string, query: PaginationQueryDto): Promise<ISuccessResponse> {
    const { searchBy, limit, page } = query;
    const perPage = Number(limit) || 10;
    const currentPage = Number(page) || 1;
    const searchCriteria: any = {
      user: id,
      // Include both paid and unpaid (intents) donations
    };
    if (searchBy) {
      const searchNumber = Number(searchBy);
      searchCriteria.$or = [
        { reference: { $regex: escapeRegex(searchBy), $options: 'i' } },
        !isNaN(searchNumber) ? { totalAmount: searchNumber } : false,
      ].filter(Boolean);
    }

    const donations = await this.donationModel
      .find(searchCriteria)
      .sort({ createdAt: -1 })
      .limit(perPage)
      .skip(perPage * (currentPage - 1));
    const totalItems = await this.donationModel.countDocuments(searchCriteria);
    const totalPages = Math.ceil(totalItems / perPage);

    return {
      success: true,
      message: 'User donations fetched successfully',
      data: {
        items: donations,
        meta: { currentPage, itemsPerPage: perPage, totalItems, totalPages },
      },
    };
  }

  async assertCanDownloadReceipt(
    donationId: string,
    requesterId: string,
    isAdmin: boolean,
  ): Promise<void> {
    const criteria: Record<string, unknown> = {
      _id: donationId,
      $or: [{ isPaid: true }, { isPaid: { $exists: false } }],
    };

    if (!isAdmin) {
      criteria.user = requesterId;
    }

    const receiptExists = await this.donationModel.exists(criteria);
    if (!receiptExists) {
      throw new NotFoundException('Receipt not available');
    }
  }

  async getStats(): Promise<ISuccessResponse> {
    const totalDonationCount = await this.donationModel.countDocuments({ isPaid: true });

    const totalDonationAmount = {};
    const currencies = await this.donationModel.distinct('currency');

    for (const currency of currencies) {
      const aggregatedTotal = await this.donationModel.aggregate([
        { $match: { currency, isPaid: true } },
        { $group: { _id: null, totalAmount: { $sum: '$totalAmount' } } },
      ]);
      totalDonationAmount[currency] =
        aggregatedTotal.length > 0 ? aggregatedTotal[0].totalAmount : 0;
    }
    // removec currencies with value 0
    Object.entries(totalDonationAmount).forEach(([key, val]) => {
      if (!val) delete totalDonationAmount[key];
    });

    const today = new Date().toISOString().split('T')[0];
    const startOfToday = new Date(`${today}T00:00:00+01:00`);
    const endOfToday = new Date(`${today}T23:59:59+01:00`);
    const todayDonationCount = await this.donationModel.countDocuments({
      isPaid: true,
      createdAt: { $gte: startOfToday, $lte: endOfToday },
    });

    return {
      success: true,
      message: 'Donation statistics calculated successfully',
      data: {
        totalDonationCount,
        totalDonationAmount,
        todayDonationCount,
      },
    };
  }
  async findOne(id: string): Promise<ISuccessResponse> {
    const donation = await this.donationModel.findById(id).populate('user', '_id fullName email');

    if (!donation) {
      throw new NotFoundException('Donation with such id does not exist');
    }
    return {
      success: true,
      message: 'Donation fetched successfully',
      data: donation,
    };
  }
  async syncPaymentStatus(userId: string, reference: string): Promise<ISuccessResponse> {
    if (reference.startsWith('UNPAID-')) {
      return {
        success: false,
        message: 'This donation was never initiated with payment gateway',
        data: null,
      };
    }

    const requestedReference = reference;
    let providerReference = reference;
    let linkedIntent: any = null;

    if (reference.startsWith('INT-')) {
      linkedIntent = await this.paymentIntentsService.findByCode(reference);
      if (
        !linkedIntent ||
        linkedIntent.user?.toString() !== userId ||
        linkedIntent.context !== PaymentIntentContext.DONATION
      ) {
        throw new NotFoundException('Donation payment intent not found for this user');
      }
      if (!linkedIntent.providerReference) {
        return {
          success: false,
          message: 'Payment provider reference is not available yet',
          data: null,
        };
      }
      providerReference = linkedIntent.providerReference;
    }

    const existingDonation = await this.donationModel.findOne({
      user: userId,
      reference: { $in: [requestedReference, providerReference] },
    });

    if (existingDonation?.isPaid) {
      return {
        success: true,
        message: 'Donation payment is already confirmed',
        data: existingDonation,
      };
    }

    const requestingUser = await this.userModel.findById(userId);
    if (!requestingUser) {
      throw new NotFoundException('User not found');
    }

    if (existingDonation?.source === 'PAYPAL' || requestingUser.role === UserRole.GLOBALNETWORK) {
      return this.create(userId, { reference: providerReference, source: 'PAYPAL' });
    }

    const transaction = await this.paystackService.verifyTransaction(providerReference);
    if (!transaction.status) {
      return {
        success: false,
        message: 'Payment verification failed - transaction not successful',
        data: null,
      };
    }

    const { amount, metadata = {} } = transaction.data;
    const { recurring, frequency, currency, areasOfNeed, memId, donationId, intentId } = metadata;
    const user = await this.userModel.findOne({ membershipId: memId });

    if (!user || user._id.toString() !== userId) {
      throw new NotFoundException('User mismatch - donation reference not valid for this user');
    }

    const targetDonationId = donationId || existingDonation?._id;
    let donation: Donation;

    if (targetDonationId) {
      const targetDonation = await this.donationModel.findById(targetDonationId);
      if (!targetDonation || targetDonation.user.toString() !== userId) {
        throw new NotFoundException('Donation record not found for this user');
      }

      donation = await this.donationModel.findByIdAndUpdate(
        targetDonationId,
        {
          reference: providerReference,
          isPaid: true,
          totalAmount: amount / 100,
          currency: currency || targetDonation.currency || 'NGN',
          recurring: recurring && frequency ? true : false,
          ...(frequency ? { frequency } : {}),
          ...(Array.isArray(areasOfNeed) ? { areasOfNeed } : {}),
        },
        { new: true },
      );
    } else {
      donation = await this.donationModel.create({
        reference: providerReference,
        totalAmount: amount / 100,
        currency: currency || 'NGN',
        isPaid: true,
        recurring: recurring && frequency ? true : false,
        ...(frequency ? { frequency } : {}),
        areasOfNeed,
        user: userId,
        source: 'PAYSTACK',
      });
    }

    const resolvedIntentId = intentId || linkedIntent?.id;
    if (resolvedIntentId) {
      await this.paymentIntentsService.markAsSuccessful(resolvedIntentId, transaction.data);
    }

    if (
      (user as any).notificationPreferences?.emailNotifications !== false &&
      (user as any).notificationPreferences?.payments !== false &&
      (await this.claimConfirmationEmail(donation._id.toString()))
    ) {
      try {
        await this.emailService.sendDonationConfirmedEmail({
          name: user.fullName,
          email: user.email,
        });
      } catch (emailError) {
        console.error('Failed to send donation confirmation email:', emailError);
        await this.releaseConfirmationEmail(donation._id.toString());
      }
    }

    return {
      success: true,
      message: 'Donation payment status synchronized successfully',
      data: donation,
    };
  }

  /**
   * Atomically claim the one-time confirmation email for a donation. Whichever
   * path confirms the payment first (provider webhook, client callback or
   * status sync) wins the claim; every later path skips the send.
   */
  private async claimConfirmationEmail(donationId: string): Promise<boolean> {
    const claimed = await this.donationModel.findOneAndUpdate(
      { _id: donationId, confirmationEmailSent: { $ne: true } },
      { $set: { confirmationEmailSent: true } },
      { new: false },
    );
    return Boolean(claimed);
  }

  /** Release a failed send so a later retry can deliver the email. */
  private async releaseConfirmationEmail(donationId: string): Promise<void> {
    await this.donationModel
      .updateOne({ _id: donationId }, { $set: { confirmationEmailSent: false } })
      .catch(() => undefined);
  }
}
