import {
  IsBoolean,
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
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

export class GetContainerLogDto {
  // a key from the container log sources
  @IsString()
  @MaxLength(200)
  source: string;

  @IsOptional()
  @IsBoolean()
  @Transform(({ value }) => value === true || value === 'true')
  errorsOnly?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;
}
