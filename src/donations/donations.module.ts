import { forwardRef, Module } from '@nestjs/common';
import { DonationsService } from './donations.service';
import { DonationsController } from './donations.controller';
import { DonationReceiptService } from './receipt.service';
import { DonationReceiptHtmlService } from './donation-receipt-html.service';
import { DonationReceiptPdfService } from './donation-receipt-pdf.service';
import { MongooseModule } from '@nestjs/mongoose';
import { Donation, DonationShema } from './donation.schema';
import { User, UserSchema } from '../users/schema/users.schema';
import { PaystackModule } from '../paystack/paystack.module';
import { EmailModule } from '../email/email.module';
import { PaypalModule } from '../paypal/paypal.module';
import { PaymentIntentsModule } from '../payment-intents/payment-intents.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ReceiptSettingsModule } from '../receipt-settings/receipt-settings.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Donation.name, schema: DonationShema },
      { name: User.name, schema: UserSchema },
    ]),
    forwardRef(() => PaystackModule),
    EmailModule,
    forwardRef(() => PaypalModule),
    forwardRef(() => PaymentIntentsModule),
    NotificationsModule,
    ReceiptSettingsModule,
  ],
  controllers: [DonationsController],
  providers: [
    DonationsService,
    DonationReceiptService,
    DonationReceiptHtmlService,
    DonationReceiptPdfService,
  ],
  exports: [DonationsService, DonationReceiptService],
})
export class DonationsModule {}
