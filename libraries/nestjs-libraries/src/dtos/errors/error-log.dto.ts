import {
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';

export class GetErrorLogDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Transform(({ value }) => parseInt(value, 10))
  page?: number = 0;

  // channel (integration) id
  @IsOptional()
  @IsString()
  integrationId?: string;

  @IsOptional()
  @IsString()
  platform?: string;

  // defaults to 30 days ago when omitted
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}
