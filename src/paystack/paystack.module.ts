import { forwardRef, Module } from '@nestjs/common';
import { PaystackService } from './paystack.service';
import { PaystackController } from './paystack.controller';
import { DonationsModule } from '../donations/donations.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { EventsModule } from '../events/events.module';
import { OrdersModule } from '../orders/orders.module';
import { PaymentIntentsModule } from '../payment-intents/payment-intents.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    forwardRef(() => DonationsModule),
    forwardRef(() => SubscriptionsModule),
    forwardRef(() => EventsModule),
    forwardRef(() => OrdersModule),
    forwardRef(() => PaymentIntentsModule),
    forwardRef(() => NotificationsModule),
  ],
  providers: [PaystackService],
  exports: [PaystackService],
  controllers: [PaystackController],
})
export class PaystackModule {}
