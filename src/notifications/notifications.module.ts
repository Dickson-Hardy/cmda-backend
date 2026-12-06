import { Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { NotificationsGateway } from './notifications.gateway';
import { MongooseModule } from '@nestjs/mongoose';
import { Notification, NotificationSchema } from './notification.schema';
import { Message, MessageSchema } from '../chats/schema/message.schema';
import { NotificationsController } from './notifications.controller';
import { PushToken, PushTokenSchema } from './push-token.schema';
import { PushTokenService } from './push-token.service';
import { User, UserSchema } from '../users/schema/users.schema';
import { AdminNotification, AdminNotificationSchema } from './admin-notification.schema';
import { AdminNotificationService } from './admin-notification.service';
import { NotificationDispatcherService } from './notification-dispatcher.service';
import { NotificationOutbox, NotificationOutboxSchema } from './notification-outbox.schema';
import { PushDelivery, PushDeliverySchema } from './push-delivery.schema';
import { WebPushSubscription, WebPushSubscriptionSchema } from './web-push-subscription.schema';
import { WebPushService } from './web-push.service';
import { PwaInstallation, PwaInstallationSchema } from './pwa-installation.schema';
import { PwaInstallService } from './pwa-install.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Notification.name, schema: NotificationSchema },
      { name: Message.name, schema: MessageSchema },
      { name: PushToken.name, schema: PushTokenSchema },
      { name: User.name, schema: UserSchema },
      { name: AdminNotification.name, schema: AdminNotificationSchema },
      { name: NotificationOutbox.name, schema: NotificationOutboxSchema },
      { name: PushDelivery.name, schema: PushDeliverySchema },
      { name: WebPushSubscription.name, schema: WebPushSubscriptionSchema },
      { name: PwaInstallation.name, schema: PwaInstallationSchema },
    ]),
  ],
  controllers: [NotificationsController],
  providers: [
    NotificationsGateway,
    NotificationsService,
    PushTokenService,
    WebPushService,
    PwaInstallService,
    AdminNotificationService,
    NotificationDispatcherService,
  ],
  exports: [
    NotificationsGateway,
    NotificationsService,
    PushTokenService,
    WebPushService,
    PwaInstallService,
    AdminNotificationService,
    NotificationDispatcherService,
  ],
})
export class NotificationsModule {}
