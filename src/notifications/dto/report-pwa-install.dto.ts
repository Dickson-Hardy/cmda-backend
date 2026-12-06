import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class ReportPwaInstallDto {
  @ApiProperty({ description: 'Stable client-generated device identifier' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  deviceId: string;

  @ApiPropertyOptional({ enum: ['ios', 'android', 'desktop', 'unknown'] })
  @IsOptional()
  @IsIn(['ios', 'android', 'desktop', 'unknown'])
  platform?: 'ios' | 'android' | 'desktop' | 'unknown';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  browser?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  displayMode?: string;

  @ApiPropertyOptional({ enum: ['appinstalled', 'standalone_launch', 'ios_standalone'] })
  @IsOptional()
  @IsIn(['appinstalled', 'standalone_launch', 'ios_standalone'])
  source?: 'appinstalled' | 'standalone_launch' | 'ios_standalone';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(320)
  userAgent?: string;
}
