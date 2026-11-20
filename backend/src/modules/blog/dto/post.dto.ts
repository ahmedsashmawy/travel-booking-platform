import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PageQueryDto } from '../../../common/pagination/pagination';
import {
  MAX_COMMENT_LENGTH,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  POST_STATUSES,
  PostStatus,
} from '../../../database/schemas/post.schema';

/**
 * BLG-01/BLG-08: optional tags are a bounded array (ADR-0002) and images are
 * URLs the media service returned; the client never sends a blob in JSON.
 */
export class CreatePostDto {
  @ApiProperty({ example: 'Three days in Kyoto' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiProperty({ example: 'The temples open early, and the light is worth it.' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(20_000)
  body: string;

  @ApiPropertyOptional({
    example: ['japan', 'kyoto'],
    description: `At most ${MAX_TAGS} tags, each at most ${MAX_TAG_LENGTH} characters.`,
  })
  @Transform(trimEach)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TAGS)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_TAG_LENGTH, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ example: '66f1c0a1b2c3d4e5f6071830' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsMongoId()
  itineraryId?: string;

  @ApiPropertyOptional({ enum: POST_STATUSES, default: 'draft' })
  @IsOptional()
  @IsIn(POST_STATUSES)
  status?: PostStatus;
}

/** BLG-04/BLG-08: the author edits the same fields, including status and tags (or detaches itineraryId with null). */
export class UpdatePostDto extends PartialType(OmitType(CreatePostDto, ['itineraryId'] as const), {
  skipNullProperties: false,
}) {
  @ApiPropertyOptional({ example: '66f1c0a1b2c3d4e5f6071830', nullable: true })
  @IsOptional()
  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @IsMongoId()
  itineraryId?: string | null;
}

export class CreateCommentDto {
  @ApiProperty({ example: 'I would add the Philosopher’s Path at dawn.', maxLength: MAX_COMMENT_LENGTH })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_COMMENT_LENGTH)
  body: string;
}

/**
 * BLG-09's two optional filters. `q` is matched against the title, the tags and
 * the author's name; `tag` narrows to one tag (case-insensitive).
 */
export class PostListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ example: 'kyoto', maxLength: MAX_TAG_LENGTH })
  @Transform(trimString)
  @IsOptional()
  @IsString()
  @MaxLength(MAX_TAG_LENGTH)
  tag?: string;

  @ApiPropertyOptional({ example: 'kyoto', maxLength: 120 })
  @Transform(trimString)
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

function trimString({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function trimEach({ value }: TransformFnParams): unknown {
  return Array.isArray(value)
    ? value.map((entry) => (typeof entry === 'string' ? entry.trim() : entry))
    : value;
}

