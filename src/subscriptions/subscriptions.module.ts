import { forwardRef, Module } from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';
import { ReceiptService } from './receipt.service';
import { ReceiptHtmlService } from './receipt-html.service';
import { ReceiptPdfService } from './receipt-pdf.service';
import { SubscriptionsController } from './subscriptions.controller';
import { PaystackModule } from '../paystack/paystack.module';
import { MongooseModule } from '@nestjs/mongoose';
import { Subscription } from 'rxjs';
import { SubscriptionShema } from './subscription.schema';
import { User, UserSchema } from '../users/schema/users.schema';
import { EmailModule } from '../email/email.module';
import { PaypalModule } from '../paypal/paypal.module';
import { PaymentIntentsModule } from '../payment-intents/payment-intents.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ReceiptSettingsModule } from '../receipt-settings/receipt-settings.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Subscription.name, schema: SubscriptionShema },
      { name: User.name, schema: UserSchema },
    ]),
    forwardRef(() => PaystackModule),
    EmailModule,
    forwardRef(() => PaypalModule),
    forwardRef(() => PaymentIntentsModule),
    NotificationsModule,
    ReceiptSettingsModule,
  ],
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService, ReceiptService, ReceiptHtmlService, ReceiptPdfService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}
