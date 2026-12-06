import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  RECEIPT_PROFILE_KEYS,
  ReceiptLayoutTemplate,
  ReceiptProfileKey,
} from '../receipt-settings.schema';

const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

export class UpdateReceiptSettingsDto {
  @ApiPropertyOptional({ enum: ['classic', 'modern', 'minimal'] })
  @IsOptional()
  @IsIn(['classic', 'modern', 'minimal'])
  layoutTemplate?: ReceiptLayoutTemplate;

  @ApiPropertyOptional({ example: '#6f1d46' })
  @IsOptional()
  @IsString()
  @Matches(HEX_COLOR_REGEX, { message: 'primaryColor must be a valid hex color (e.g. #6f1d46)' })
  primaryColor?: string;

  @ApiPropertyOptional({ example: '#009246' })
  @IsOptional()
  @IsString()
  @Matches(HEX_COLOR_REGEX, { message: 'accentColor must be a valid hex color (e.g. #009246)' })
  accentColor?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  receiptTitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  thankYouHeading?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  footerNote?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  showLogo?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  showSignatureImage?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  signatoryName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  signatoryTitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  orgName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  orgShort?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  street?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  city?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  email2?: string;
}

export class CopyReceiptDesignDto {
  @IsIn(RECEIPT_PROFILE_KEYS)
  sourceProfile: ReceiptProfileKey;

  @IsArray()
  @IsIn(RECEIPT_PROFILE_KEYS, { each: true })
  targetProfiles: ReceiptProfileKey[];

  @IsOptional()
  @IsBoolean()
  includeSignature?: boolean;
}
