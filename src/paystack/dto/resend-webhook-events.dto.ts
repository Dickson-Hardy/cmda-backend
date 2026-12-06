import { ApiProperty } from '@nestjs/swagger';
import { ArrayNotEmpty, IsArray, IsString } from 'class-validator';

export class ResendWebhookEventsDto {
  @ApiProperty({ type: [String], description: 'List of Paystack webhook event IDs to resend' })
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  ids: string[];
}
