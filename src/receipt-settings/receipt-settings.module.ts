import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { ReceiptSettingsController } from './receipt-settings.controller';
import { ReceiptSettings, ReceiptSettingsSchema } from './receipt-settings.schema';
import { ReceiptSettingsService } from './receipt-settings.service';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: ReceiptSettings.name, schema: ReceiptSettingsSchema }]),
    CloudinaryModule,
  ],
  controllers: [ReceiptSettingsController],
  providers: [ReceiptSettingsService],
  exports: [ReceiptSettingsService],
})
export class ReceiptSettingsModule {}
