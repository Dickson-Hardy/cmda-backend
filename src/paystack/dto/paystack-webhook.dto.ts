import { IsObject, IsOptional, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

class PaystackWebhookData {
  @IsOptional()
  @IsString()
  reference?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  gateway_response?: string;

  @IsOptional()
  @IsString()
  gateway_response_code?: string;

  @IsOptional()
  @IsString()
  response_code?: string;

  @IsOptional()
  @IsString()
  channel?: string;
}

export class PaystackWebhookDto {
  @IsString()
  event: string;

  @ValidateNested()
  @Type(() => PaystackWebhookData)
  data: PaystackWebhookData;
}
