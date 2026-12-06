import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from '../../_global/dto/pagination-query.dto';

export class AdminNotificationHistoryQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Filter notifications by type' })
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional({ description: 'Filter notifications created on or after this date' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: 'Filter notifications created on or before this date' })
  @IsOptional()
  @IsDateString()
  endDate?: string;
}
