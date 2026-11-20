import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { FilterQuery, Model } from 'mongoose';

/** Page size is fixed at 10 on every list; a client-supplied limit is ignored (GEN-05). */
export const PAGE_SIZE = 10;
/** Upper bound on `?page=` so `skip` cannot overflow a 32-bit integer. */
export const MAX_PAGE = 1_000_000;

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface Paginated<T> {
  data: T[];
  meta: PageMeta;
}

export interface PageWindow {
  page: number;
  limit: number;
  skip: number;
}

/** The shared query DTO. `limit` is deliberately absent: whitelist drops it. */
export class PageQueryDto {
  @ApiPropertyOptional({
    example: 1,
    minimum: 1,
    maximum: MAX_PAGE,
    description: 'Starts at 1. Page size is fixed at 10.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  page?: number = 1;
}

export function normalisePage(page?: number | null): number {
  if (page === undefined || page === null || !Number.isFinite(page)) return 1;
  return Math.min(MAX_PAGE, Math.max(1, Math.floor(page)));
}

/** Converts `?page=N` into `{ page, limit, skip }` for aggregation pipelines. */
export function pageQuery(query?: { page?: number | null }): PageWindow {
  const page = normalisePage(query?.page);
  return { page, limit: PAGE_SIZE, skip: (page - 1) * PAGE_SIZE };
}

export function buildMeta(total: number, page: number): PageMeta {
  return {
    page,
    limit: PAGE_SIZE,
    total,
    totalPages: Math.ceil(total / PAGE_SIZE),
  };
}

/** Wraps aggregation rows and total count in the shared `{ data, meta }` envelope. */
export function buildPage<T>(data: T[], total: number, page: number): Paginated<T> {
  return {
    data,
    meta: buildMeta(total, normalisePage(page)),
  };
}

/**
 * The one paged read every list uses. Returns the shared `{ data, meta }` shape;
 * an empty result is `data: []` with `meta`, never a 404.
 */
export async function paginate<T>(
  model: Model<T>,
  filter: FilterQuery<T>,
  page: number | undefined,
  sort: Record<string, 1 | -1> = { createdAt: -1 },
  projection?: string | Record<string, 0 | 1>,
): Promise<Paginated<T>> {
  const window = pageQuery({ page });
  const finder = model.find(filter, projection).sort(sort).skip(window.skip).limit(window.limit);
  const [total, data] = await Promise.all([
    model.countDocuments(filter),
    finder.lean<T[]>().exec(),
  ]);

  return { data, meta: buildMeta(total, window.page) };
}

/** Page an in-memory list (the currency list is derived, not a collection). */
export function paginateArray<T>(items: T[], page: number | undefined): Paginated<T> {
  const window = pageQuery({ page });
  return {
    data: items.slice(window.skip, window.skip + window.limit),
    meta: buildMeta(items.length, window.page),
  };
}
