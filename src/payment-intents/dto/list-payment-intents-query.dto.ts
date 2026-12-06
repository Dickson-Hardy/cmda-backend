import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { PaginationQueryDto } from '../../_global/dto/pagination-query.dto';

export class ListPaymentIntentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Filter by payment context (SUBSCRIPTION, DONATION, EVENT, ORDER)' })
  @IsOptional()
  @IsString()
  context?: string;

  @ApiPropertyOptional({ description: 'Filter by payment status (SUCCESSFUL, PENDING, PROCESSING, FAILED)' })
  @IsOptional()
  @IsString()
  status?: string;
}
