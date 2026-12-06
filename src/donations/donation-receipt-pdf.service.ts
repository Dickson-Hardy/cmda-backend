import { Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Donation } from './donation.schema';
import { User } from '../users/schema/users.schema';
import { ReceiptSettingsService } from '../receipt-settings/receipt-settings.service';
import { renderReceiptPdf } from '../receipt-settings/receipt-pdf.renderer';

@Injectable()
export class DonationReceiptPdfService {
  constructor(
    @InjectModel(Donation.name) private donationModel: Model<Donation>,
    @InjectModel(User.name) private userModel: Model<User>,
    @Optional() private readonly receiptSettingsService?: ReceiptSettingsService,
  ) {}

  async generateReceiptPdf(donationId: string): Promise<Buffer> {
    const donation = await this.donationModel.findById(donationId).populate('user').exec();

    if (!donation) {
      throw new Error('Donation not found');
    }

    const user = (donation.user as any) || {};
    const fullName =
      user.fullName || `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'N/A';
    const email = user.email || 'N/A';

    const createdAt = (donation as any).createdAt ? new Date((donation as any).createdAt) : new Date();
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

    const currency = (donation.currency || 'NGN').toUpperCase();
    const isGlobal = currency !== 'NGN' || user.role === 'GlobalNetwork';
    const currencySymbol = currency === 'USD' || currency === '$' ? '$' : currency;

    const invoiceNo =
      donation.reference || donation._id.toString().substring(0, 12).toUpperCase();

    const rawItems =
      donation.areasOfNeed && donation.areasOfNeed.length > 0
        ? donation.areasOfNeed
        : [{ name: 'Donation', amount: donation.totalAmount }];

    const items = rawItems.map((item) => ({
      date: shortDate,
      description: item.name || 'Donation',
      amount: `${currencySymbol} ${Number(item.amount || 0).toLocaleString()}`,
    }));

    const settings = this.receiptSettingsService
      ? await this.receiptSettingsService.getProfileSettings(
          isGlobal ? 'global_donation' : 'nigeria_donation',
        )
      : undefined;

    return renderReceiptPdf(
      {
        kind: 'donation',
        invoiceNo,
        transactionDate,
        payeeSectionLabel: 'PAYEE DETAILS',
        payeeName: fullName,
        payeeEmail: email,
        isPaid: Boolean(donation.isPaid ?? true),
        isGlobal,
        currencySymbol,
        totalAmountFormatted: Number(donation.totalAmount || 0).toLocaleString(),
        items,
      },
      settings,
    );
  }
}
