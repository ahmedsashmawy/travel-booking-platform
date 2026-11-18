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

import { AuthContext, CurrentAuth, Public } from '../common/auth/auth.decorators';
import { ParseObjectIdPipe } from '../common/validation/parse-object-id.pipe';
import {
  ActivityDto,
  AddDayDto,
  BudgetSummaryQueryDto,
  CreateBudgetDto,
  CreateItineraryDto,
  CreateTransportCostDto,
  DisplayQueryDto,
  ItineraryFlightsQueryDto,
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
    @Param('id', ParseObjectIdPipe) id: string,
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
  create(@CurrentAuth() user: AuthContext, @Body() dto: CreateItineraryDto) {
    return this.itineraries.create(user, dto);
  }

  @Get()
  @ApiOperation({ summary: 'ITN-03 - List my itineraries, most recently updated first' })
  list(@CurrentAuth() user: AuthContext, @Query() query: ListItinerariesDto) {
    return this.itineraries.list(user, query);
  }

  @Get(':id/budget-summary')
  @ApiOperation({
    summary: 'ITN-14 / ITN-18 - Budget summary',
    description:
      'Category totals, per-day totals and the grand total, converted at read time into the display currency (default: the caller’s preferredCurrency). Returns the rate date and marks the conversion unavailable rather than inventing a rate.',
  })
  budgetSummary(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() query: BudgetSummaryQueryDto,
  ) {
    return this.itineraries.budgetSummary(user, id, query);
  }

  @Get(':id/flights')
  @ApiOperation({
    summary: 'ITN-26 - Flight options for the itinerary',
    description:
      'From the chosen origin airport to every airport in the city of day 1. Outbound defaults to startDate, return to the last day; `direction=one_way` drops the return legs. Page size 10 over the union of the destination airports, ordered by departure time.',
  })
  flights(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() query: ItineraryFlightsQueryDto,
  ) {
    return this.itineraries.flights(user, id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'ITN-03 - Open one of my itineraries' })
  get(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Query() query: DisplayQueryDto,
  ) {
    return this.itineraries.get(user, id, query);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'ITN-01 / ITN-20 - Edit title, countries, start date or visibility' })
  update(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: UpdateItineraryDto,
  ) {
    return this.itineraries.update(user, id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({ summary: 'ITN-01 - Delete an itinerary' })
  remove(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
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
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
  ) {
    return this.itineraries.clone(user, id);
  }

  /* ---------------------------------------------- ITN-05 / 07 / 08 */

  @Post(':id/days')
  @ApiOperation({ summary: 'ITN-05 - Add a day (maximum 60)' })
  addDay(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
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
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: ReorderDaysDto,
  ) {
    return this.itineraries.reorderDays(user, id, dto);
  }

  @Patch(':id/days/:dayId')
  @ApiOperation({ summary: 'ITN-05 - Edit a day city and notes' })
  updateDay(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('dayId') dayId: string,
    @Body() dto: UpdateDayDto,
  ) {
    return this.itineraries.updateDay(user, id, dayId, dto);
  }

  @Delete(':id/days/:dayId')
  @ApiOperation({ summary: 'ITN-07 - Delete a day and renumber the rest' })
  deleteDay(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('dayId') dayId: string,
  ) {
    return this.itineraries.deleteDay(user, id, dayId);
  }

  /* -------------------------------------------------- ITN-10 / 14 / 16 */

  @Post(':id/days/:dayId/activities')
  @ApiOperation({ summary: 'ITN-10 - Add an activity to a day' })
  addActivity(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('dayId') dayId: string,
    @Body() dto: ActivityDto,
  ) {
    return this.itineraries.addActivity(user, id, dayId, dto);
  }

  @Post(':id/days/:dayId/budgets')
  @ApiOperation({ summary: 'ITN-14 - Add a budget entry to a day' })
  addBudget(
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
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
    @CurrentAuth() user: AuthContext,
    @Param('id', ParseObjectIdPipe) id: string,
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
    @CurrentAuth() user: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateActivityDto,
  ) {
    return this.itineraries.updateActivity(user, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'ITN-10 - Delete an activity' })
  remove(@CurrentAuth() user: AuthContext, @Param('id') id: string) {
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
    @CurrentAuth() user: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateBudgetDto,
  ) {
    return this.itineraries.updateBudget(user, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'ITN-14 - Delete a budget entry' })
  remove(@CurrentAuth() user: AuthContext, @Param('id') id: string) {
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
    @CurrentAuth() user: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateTransportCostDto,
  ) {
    return this.itineraries.updateTransportCost(user, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'ITN-16 - Delete a transport cost' })
  remove(@CurrentAuth() user: AuthContext, @Param('id') id: string) {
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
