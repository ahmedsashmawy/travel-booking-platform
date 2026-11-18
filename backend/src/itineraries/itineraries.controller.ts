import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Types } from 'mongoose';

import { CurrentUser, Public } from '../auth/auth.decorators';
import { AuthenticatedUser } from '../auth/authenticated-user';
import { ParseObjectIdPipe } from '../common/pipes/parse-object-id.pipe';
import {
  ActivityDto,
  AddDayDto,
  BudgetSummaryQueryDto,
  CreateBudgetDto,
  CreateItineraryDto,
  CreateTransportCostDto,
  DisplayQueryDto,
  ListItinerariesDto,
  PublicSearchDto,
  ReorderDaysDto,
  UpdateActivityDto,
  UpdateBudgetDto,
  UpdateDayDto,
  UpdateItineraryDto,
  UpdateTransportCostDto,
} from './dto/itinerary.dto';
import { ItinerariesService } from './itineraries.service';

const TAGS = 'itineraries';

/**
 * Itineraries (P8). Route order follows PLAN.md §8.9 and api-conventions §12:
 * `public/search` then `public/:id` then `:id`, and `days/reorder` before
 * `days/:dayId`. Nest matches in declaration order and `ParseObjectIdPipe`
 * would reject the literal `public` otherwise.
 *
 * The session guard is global (P1); `@Public()` opts a read out of it.
 */
@ApiTags(TAGS)
@ApiCookieAuth('access')
@Controller('itineraries')
export class ItinerariesController {
  constructor(private readonly itineraries: ItinerariesService) {}

  /* ------------------------------------------- public routes first (ITN-21) */

  @Get('public/search')
  @Public()
  @ApiOperation({
    summary: 'ITN-21 - Search public itineraries',
    description:
      'Public, not hidden, owner active. Keyword matches title, country or city; filters duration min/max and country or city. Page size 10.',
  })
  search(@Query() query: PublicSearchDto) {
    return this.itineraries.publicSearch(query);
  }

  @Get('public/:id')
  @Public()
  @ApiOperation({
    summary: 'ITN-21 - Read a public itinerary',
    description: 'Read-only; sets no cookie. A private or hidden itinerary is 404.',
  })
  publicDetail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query() query: DisplayQueryDto,
  ) {
    return this.itineraries.publicDetail(id, query);
  }

  /* ------------------------------------------------ ITN-01 / 03 / 20 */

  @Post()
  @ApiOperation({
    summary: 'ITN-01 - Create an itinerary',
    description: 'Private by default. `countries` must be codes from Countries.csv.',
  })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateItineraryDto) {
    return this.itineraries.create(user, dto);
  }

  @Get()
  @ApiOperation({ summary: 'ITN-03 - List my itineraries, most recently updated first' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListItinerariesDto) {
    return this.itineraries.list(user, query);
  }

  @Get(':id/budget-summary')
  @ApiOperation({
    summary: 'ITN-14 / ITN-18 - Budget summary',
    description:
      'Category totals, per-day totals and the grand total, converted at read time into the display currency (default: the caller’s preferredCurrency). Returns the rate date and marks the conversion unavailable rather than inventing a rate.',
  })
  budgetSummary(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query() query: BudgetSummaryQueryDto,
  ) {
    return this.itineraries.budgetSummary(user, id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'ITN-03 - Open one of my itineraries' })
  get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query() query: DisplayQueryDto,
  ) {
    return this.itineraries.get(user, id, query);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'ITN-01 / ITN-20 - Edit title, countries, start date or visibility' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateItineraryDto,
  ) {
    return this.itineraries.update(user, id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'ITN-01 - Delete an itinerary' })
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
  ) {
    return this.itineraries.remove(user, id);
  }

  @Post(':id/clone')
  @ApiOperation({
    summary: 'ITN-21 - Clone a public itinerary',
    description:
      'Copies every day, activity and budget into a new private itinerary, credits the author via sourceAuthorId and is independent of the original.',
  })
  clone(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
  ) {
    return this.itineraries.clone(user, id);
  }

  /* ---------------------------------------------- ITN-05 / 07 / 08 */

  @Post(':id/days')
  @ApiOperation({ summary: 'ITN-05 - Add a day (maximum 60)' })
  addDay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AddDayDto,
  ) {
    return this.itineraries.addDay(user, id, dto);
  }

  @Patch(':id/days/reorder')
  @ApiOperation({
    summary: 'ITN-08 - Move a day',
    description: 'Guarded by the itinerary `version`; a stale version is 409 VERSION_CONFLICT.',
  })
  reorder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReorderDaysDto,
  ) {
    return this.itineraries.reorderDays(user, id, dto);
  }

  @Patch(':id/days/:dayId')
  @ApiOperation({ summary: 'ITN-05 - Edit a day city and notes' })
  updateDay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('dayId') dayId: string,
    @Body() dto: UpdateDayDto,
  ) {
    return this.itineraries.updateDay(user, id, dayId, dto);
  }

  @Delete(':id/days/:dayId')
  @ApiOperation({ summary: 'ITN-07 - Delete a day and renumber the rest' })
  deleteDay(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('dayId') dayId: string,
  ) {
    return this.itineraries.deleteDay(user, id, dayId);
  }

  /* -------------------------------------------------- ITN-10 / 14 / 16 */

  @Post(':id/days/:dayId/activities')
  @ApiOperation({ summary: 'ITN-10 - Add an activity to a day' })
  addActivity(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('dayId') dayId: string,
    @Body() dto: ActivityDto,
  ) {
    return this.itineraries.addActivity(user, id, dayId, dto);
  }

  @Post(':id/days/:dayId/budgets')
  @ApiOperation({ summary: 'ITN-14 - Add a budget entry to a day' })
  addBudget(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('dayId') dayId: string,
    @Body() dto: CreateBudgetDto,
  ) {
    return this.itineraries.addBudget(user, id, dayId, dto);
  }

  @Post(':id/transport-costs')
  @ApiOperation({
    summary: 'ITN-16 - Add an intercity transport cost',
    description: 'Counted in the grand total only, never in a category or day subtotal.',
  })
  addTransportCost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: CreateTransportCostDto,
  ) {
    return this.itineraries.addTransportCost(user, id, dto);
  }
}

/** ITN-10 — activity child routes; the resource lives under the itinerary. */
@ApiTags(TAGS)
@ApiCookieAuth('access')
@Controller('activities')
export class ActivitiesController {
  constructor(private readonly itineraries: ItinerariesService) {}

  @Patch(':id')
  @ApiOperation({ summary: 'ITN-10 - Edit an activity' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateActivityDto,
  ) {
    return this.itineraries.updateActivity(user, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'ITN-10 - Delete an activity' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.itineraries.deleteActivity(user, id);
  }
}

/** ITN-14 — budget child routes. */
@ApiTags(TAGS)
@ApiCookieAuth('access')
@Controller('budgets')
export class BudgetsController {
  constructor(private readonly itineraries: ItinerariesService) {}

  @Patch(':id')
  @ApiOperation({ summary: 'ITN-14 - Edit a budget entry' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateBudgetDto,
  ) {
    return this.itineraries.updateBudget(user, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'ITN-14 - Delete a budget entry' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.itineraries.deleteBudget(user, id);
  }
}

/** ITN-16 — transport-cost child routes. */
@ApiTags(TAGS)
@ApiCookieAuth('access')
@Controller('transport-costs')
export class TransportCostsController {
  constructor(private readonly itineraries: ItinerariesService) {}

  @Patch(':id')
  @ApiOperation({ summary: 'ITN-16 - Edit a transport cost' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateTransportCostDto,
  ) {
    return this.itineraries.updateTransportCost(user, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'ITN-16 - Delete a transport cost' })
  remove(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.itineraries.deleteTransportCost(user, id);
  }
}

/**
 * ITN-18 — the cached daily rates. P8 owns the route; P1 owns the cache it reads.
 * Public and cookie-free, like the other reference lists.
 */
@ApiTags('reference')
@Controller('reference')
export class ExchangeRatesController {
  constructor(private readonly itineraries: ItinerariesService) {}

  @Get('exchange-rates')
  @Public()
  @ApiOperation({
    summary: 'ITN-18 - Latest cached exchange rates',
    description:
      'The one daily cache (exchange_rates) with its rate date and staleness. 404 when nothing is cached yet. Booking prices are never converted (PAY-04).',
  })
  exchangeRates() {
    return this.itineraries.exchangeRates();
  }
}
