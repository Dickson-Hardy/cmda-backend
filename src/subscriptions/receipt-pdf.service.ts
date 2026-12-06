import { Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Subscription } from './subscription.schema';
import { User } from '../users/schema/users.schema';
import { ReceiptSettingsService } from '../receipt-settings/receipt-settings.service';
import { renderReceiptPdf } from '../receipt-settings/receipt-pdf.renderer';

@Injectable()
export class ReceiptPdfService {
  constructor(
    @InjectModel(Subscription.name) private subscriptionModel: Model<Subscription>,
    @InjectModel(User.name) private userModel: Model<User>,
    @Optional() private readonly receiptSettingsService?: ReceiptSettingsService,
  ) {}

  async generateReceiptPdf(subscriptionId: string): Promise<Buffer> {
    const subscription = await this.subscriptionModel
      .findById(subscriptionId)
      .populate('user')
      .exec();

    if (!subscription) {
      throw new Error('Subscription not found');
    }

    const user = (subscription.user as any) || {};
    const userData = {
      fullName: user.fullName || `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'N/A',
      email: user.email || 'N/A',
      role: user.role || 'N/A',
      membershipId: user.membershipId || 'N/A',
      region: user.region || 'N/A',
    };

    const createdAt = (subscription as any).createdAt
      ? new Date((subscription as any).createdAt)
      : new Date();
    const transactionDate = createdAt.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const shortDate = createdAt.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    });
    const expiryDate = subscription.expiryDate
      ? new Date(subscription.expiryDate).toLocaleDateString('en-GB')
      : 'N/A';

    const currency = (subscription.currency || 'NGN').toUpperCase();
    const isGlobal = currency !== 'NGN' || user.role === 'GlobalNetwork';
    const currencySymbol = currency === 'USD' || currency === '$' ? '$' : currency;

    const invoiceNo =
      subscription.reference || subscription._id.toString().substring(0, 12).toUpperCase();

    const description = this.getSubscriptionDescription(subscription);
    const amountFormatted = Number(subscription.amount || 0).toLocaleString();

    const settings = this.receiptSettingsService
      ? await this.receiptSettingsService.getProfileSettings(
          isGlobal ? 'global_subscription' : 'nigeria_subscription',
        )
      : undefined;

    return renderReceiptPdf(
      {
        kind: 'subscription',
        invoiceNo,
        transactionDate,
        payeeSectionLabel: 'MEMBER DETAILS',
        payeeName: userData.fullName,
        payeeEmail: userData.email,
        payeeMeta: `Member ID: ${userData.membershipId}  |  ${userData.role}  |  ${userData.region}`,
        isPaid: Boolean(subscription.isPaid ?? true),
        isGlobal,
        currencySymbol,
        totalAmountFormatted: amountFormatted,
        items: [
          {
            date: shortDate,
            description,
            amount: `${currencySymbol} ${amountFormatted}`,
          },
          {
            date: 'Expiry:',
            description: expiryDate,
            amount: subscription.frequency || 'Annual',
            isMetaRow: true,
          },
        ],
      },
      settings,
    );
  }

  private getSubscriptionDescription(subscription: any): string {
    const frequency = subscription.frequency || 'Annual';
    if (subscription.isLifetime) {
      return `Lifetime Membership (${subscription.lifetimeType || 'Standard'})`;
    }
    if (subscription.isVisionPartner) {
      return 'Vision Partner Donation';
    }
    if (subscription.incomeBracket) {
      return `Global Network ${frequency} Subscription`;
    }
    return `${frequency} Membership Subscription`;
  }
}
