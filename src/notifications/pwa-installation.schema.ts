import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { Document } from 'mongoose';
import { User } from '../users/schema/users.schema';

export type PwaPlatform = 'ios' | 'android' | 'desktop' | 'unknown';
export type PwaInstallSource = 'appinstalled' | 'standalone_launch' | 'ios_standalone';

@Schema({ timestamps: true, versionKey: false })
export class PwaInstallation extends Document {
  @Prop({ required: true, unique: true, index: true })
  deviceId: string;

  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: User.name, index: true, default: null })
  userId?: mongoose.Types.ObjectId | null;

  @Prop({ enum: ['ios', 'android', 'desktop', 'unknown'], default: 'unknown', index: true })
  platform: PwaPlatform;

  @Prop({ default: 'Other' })
  browser: string;

  @Prop({ default: 'standalone' })
  displayMode: string;

  @Prop({ enum: ['appinstalled', 'standalone_launch', 'ios_standalone'], default: 'standalone_launch' })
  source: PwaInstallSource;

  @Prop({ default: '' })
  userAgent: string;

  @Prop({ default: () => new Date(), index: true })
  installedAt: Date;

  @Prop({ default: () => new Date(), index: true })
  lastSeenAt: Date;

  @Prop({ default: 1 })
  launchCount: number;
}

export const PwaInstallationSchema = SchemaFactory.createForClass(PwaInstallation);
PwaInstallationSchema.index({ platform: 1, lastSeenAt: -1 });
