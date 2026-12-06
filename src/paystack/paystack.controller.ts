import {
  Controller,
  Post,
  Body,
  Headers,
  HttpException,
  HttpStatus,
  Optional,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Public } from '../auth/decorators/public.decorator';
import { DonationsService } from '../donations/donations.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { EventsService } from '../events/events.service';
import { OrdersService } from '../orders/orders.service';
import { PaymentIntentsService } from '../payment-intents/payment-intents.service';
import { NotificationDispatcherService } from '../notifications/notification-dispatcher.service';
import { NotificationType } from '../notifications/notification.constant';
import { PaystackWebhookDto } from './dto/paystack-webhook.dto';
import { formatPaystackGatewayMessage } from './paystack-response-codes';

@Controller('paystack')
export class PaystackController {
  private readonly secret: string;

  constructor(
    private configService: ConfigService,
    private donationsService: DonationsService,
    private subscriptionsService: SubscriptionsService,
    private eventsService: EventsService,
    private ordersService: OrdersService,
    @Optional() private paymentIntentsService?: PaymentIntentsService,
    @Optional() private notificationDispatcher?: NotificationDispatcherService,
  ) {
    this.secret = this.configService.get<string>('PAYSTACK_API_KEY') || '';
  }

  @Post('webhook')
  @Public()
  async handleWebhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Body() payload: PaystackWebhookDto,
    @Headers('x-paystack-signature') signature: string, // Extract signature
  ) {
    // Verify the HMAC against the raw request bytes. Re-serialising the parsed
    // body can change whitespace/number formats and break valid signatures.
    const rawBody = req.rawBody;
    if (!rawBody || !signature || !this.secret) {
      throw new HttpException('Invalid signature', HttpStatus.UNAUTHORIZED);
    }

    const hash = crypto.createHmac('sha512', this.secret).update(rawBody).digest('hex');
    const provided = Buffer.from(signature, 'hex');
    const expected = Buffer.from(hash, 'hex');
    const isValid =
      provided.length === expected.length && crypto.timingSafeEqual(provided, expected);

    if (!isValid) {
      throw new HttpException('Invalid signature', HttpStatus.UNAUTHORIZED);
    }

    try {
      if (payload.event === 'charge.success') {
        const [reference, desc] = [payload.data?.reference, payload.data?.metadata?.desc];
        if (desc === 'DONATION') {
          await this.donationsService.create(undefined, { reference, source: 'PAYSTACK' });
        }
        if (desc === 'SUBSCRIPTION') {
          await this.subscriptionsService.create(undefined, { reference, source: 'PAYSTACK' });
        }
        if (desc === 'EVENT') {
          await this.eventsService.confirmEventPayment({ reference, source: 'PAYSTACK' });
        }
        if (desc === 'ORDER') {
          // Extract user ID from metadata if available, otherwise use null
          const userId = payload.data?.metadata?.userId || null;
          await this.ordersService.create(userId, { reference, source: 'PAYSTACK' });
        }
      } else if (
        (payload.event === 'bank.transfer.rejected' || payload.event === 'charge.failed') &&
        this.paymentIntentsService
      ) {
        const reference = payload.data?.reference;
        const intentId = payload.data?.metadata?.intentId;
        const intent =
          (intentId ? await this.paymentIntentsService.findById(intentId) : null) ||
          (reference ? await this.paymentIntentsService.findByReference(reference) : null);

        if (intent) {
          const friendlyMessage =
            payload.event === 'bank.transfer.rejected'
              ? formatPaystackGatewayMessage({
                  ...payload.data,
                  gateway_response:
                    payload.data?.reason ||
                    payload.data?.gateway_response ||
                    'Bank transfer was rejected. Please verify the exact transfer amount and try again.',
                })
              : formatPaystackGatewayMessage(payload.data);

          await this.paymentIntentsService.markAsFailed(intent.id, {
            event: payload.event,
            gateway_response: payload.data?.gateway_response || payload.data?.reason,
            gateway_response_code:
              payload.data?.gateway_response_code || payload.data?.response_code,
            friendly_message: friendlyMessage,
            channel: payload.data?.channel,
          });

          const intentUserId = intent.user ? String(intent.user) : null;
          if (intentUserId && this.notificationDispatcher) {
            const isTransferRejected = payload.event === 'bank.transfer.rejected';
            void this.notificationDispatcher.notify({
              userId: intentUserId,
              type: NotificationType.PAYMENT,
              title: isTransferRejected ? 'Bank transfer rejected' : 'Payment not completed',
              body: friendlyMessage,
              idempotencyKey: `paystack:${payload.event}:${intent.id}`,
              preference: 'payments',
              data: {
                paymentId: reference || intent.providerReference || intent.id,
                intentId: intent.id,
                event: payload.event,
              },
            });
          }
        }
      }

      return { success: true };
    } catch (error) {
      // Keep deliberate HTTP errors (401/409/...) intact; only unexpected
      // failures become a 500 that asks Paystack to retry.
      if (error instanceof HttpException) {
        throw error;
      }
      throw new HttpException(
        error.message || 'Webhook handling failed',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
