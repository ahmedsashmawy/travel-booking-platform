import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';

import { AppError } from '../../common/errors/app-error';
import { buildMeta, PAGE_SIZE } from '../../common/pagination/pagination';
import { TimezoneService } from '../../common/timezone/timezone.service';
import type { CabinClass } from './flight-vocabulary';
import type { SearchFlightsQueryDto } from './dto/search-flights.dto';

/**
 * FLT-11, FLT-12, FLT-15 — `GET /api/flights/search`, public and cookie-free.
 *
 * Reading `flights`, `airlines` and `airports` through the connection keeps P3
 * the only owner of those schemas: search borrows the shapes `data-model.md` 7
 * fixes and registers nothing.
 *
 * `api-conventions.md` 5: a round-trip search answers with `returnData` and
 * `returnMeta` beside `data` and `meta`, and accepts either `passengers` or
 * `adults`/`children`/`infants`. Infants pay 10% of the fare and occupy no seat,
 * so the seat filter counts `adults + children` only.
 */

interface FlightCabinRow {
  _id: Types.ObjectId;
  cabinClass: CabinClass;
  capacity: number;
  available: number;
  held: number;
  priceMinor: number;
  freeBags: number;
  maxBagKg: number;
}

interface FlightRow {
  _id: Types.ObjectId;
  airlineId: Types.ObjectId;
  flightNumber: string;
  departureAirportId: string;
  arrivalAirportId: string;
  departureUtc: Date;
  arrivalUtc: Date;
  durationMin: number;
  status: string;
  cabins: FlightCabinRow[];
}

interface AirportRow {
  _id: string;
  name: string;
  cityId: string;
  countryCode: string;
  timeZone: string;
}

interface AirlineRow {
  _id: Types.ObjectId;
  name: string;
  code: string;
  isActive: boolean;
}

interface AggregatedFlightRow extends FlightRow {
  /** The cheapest cabin that passed the filter, used for the price sort. */
  cheapestPriceMinor: number;
}

interface AggregationFacet {
  data: AggregatedFlightRow[];
  meta: Array<{ total: number }>;
}

export interface SearchCabin {
  cabinId: string;
  cabinClass: CabinClass;
  priceMinor: number;
  available: number;
  freeBags: number;
  maxBagKg: number;
}

export interface SearchFlight {
  flightId: string;
  airlineId: string;
  airlineName: string;
  flightNumber: string;
  departureAirportId: string;
  arrivalAirportId: string;
  departureUtc: string;
  arrivalUtc: string;
  durationMin: number;
  timeZone: string;
  arrivalTimeZone: string;
  cabins: SearchCabin[];
}

export interface SearchLegPage {
  data: SearchFlight[];
  meta: ReturnType<typeof buildMeta>;
}

@Injectable()
export class FlightSearchService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly timezone: TimezoneService,
  ) {}

  async search(query: SearchFlightsQueryDto) {
    if (query.minPriceMinor !== undefined && query.maxPriceMinor !== undefined) {
      if (query.minPriceMinor > query.maxPriceMinor) {
        throw new AppError('VALIDATION_FAILED', 'The minimum price is above the maximum.', [
          { field: 'minPriceMinor', issue: 'must be less than or equal to maxPriceMinor' },
        ]);
      }
    }
    if (query.departureAirportId === query.arrivalAirportId) {
      throw new AppError('VALIDATION_FAILED', 'Departure and arrival must differ.', [
        { field: 'arrivalAirportId', issue: 'must differ from departureAirportId' },
      ]);
    }

    const seatsRequired = this.seatsRequired(query);
    const outboundDate = this.parseDate(query.departureDate, 'departureDate');
    const returnDate = query.returnDate ? this.parseDate(query.returnDate, 'returnDate') : undefined;
    if (returnDate && returnDate.getTime() < outboundDate.getTime()) {
      throw new AppError('VALIDATION_FAILED', 'The return date is before departure.', [
        { field: 'returnDate', issue: 'must not be before departureDate' },
      ]);
    }

    const airports = this.connection.collection<AirportRow>('airports');
    const departureAirport = await airports.findOne({ _id: query.departureAirportId });
    if (!departureAirport) {
      throw new AppError('NOT_FOUND', 'Departure airport not found.', [
        { field: 'departureAirportId', issue: 'no such airport' },
      ]);
    }
    const arrivalAirport = await airports.findOne({ _id: query.arrivalAirportId });
    if (!arrivalAirport) {
      throw new AppError('NOT_FOUND', 'Arrival airport not found.', [
        { field: 'arrivalAirportId', issue: 'no such airport' },
      ]);
    }

    const outbound = await this.searchLeg({
      departureAirportId: query.departureAirportId,
      arrivalAirportId: query.arrivalAirportId,
      localDate: query.departureDate,
      timeZone: departureAirport.timeZone,
      arrivalTimeZone: arrivalAirport.timeZone,
      seatsRequired,
      query,
      page: query.page ?? 1,
    });

    if (!returnDate) {
      return outbound;
    }

    // FLT-12 (a): the return leg is the reverse route, read in the arrival
    // airport's zone, and answered beside the outbound page.
    const inbound = await this.searchLeg({
      departureAirportId: query.arrivalAirportId,
      arrivalAirportId: query.departureAirportId,
      localDate: query.returnDate as string,
      timeZone: arrivalAirport.timeZone,
      arrivalTimeZone: departureAirport.timeZone,
      seatsRequired,
      query,
      page: 1,
    });

    return { ...outbound, returnData: inbound.data, returnMeta: inbound.meta };
  }

  /**
   * `api-conventions.md` 5: one form or the other. The three counts are the
   * richer form; `passengers` is the shorthand. A request with neither, or with
   * no seat-taking passenger, cannot be searched.
   */
  private seatsRequired(query: SearchFlightsQueryDto): number {
    const typed =
      query.adults !== undefined || query.children !== undefined || query.infants !== undefined;

    const seats =
      query.passengers !== undefined
        ? query.passengers
        : typed
          ? (query.adults ?? 0) + (query.children ?? 0)
          : 0;

    if (typed && (query.infants ?? 0) > 0 && (query.adults ?? 0) < 1) {
      throw new AppError('VALIDATION_FAILED', 'An infant must travel with an adult.', [
        { field: 'adults', issue: 'must be at least 1 when infants > 0' },
      ]);
    }
    if (!Number.isInteger(seats) || seats < 1) {
      throw new AppError('VALIDATION_FAILED', 'A search needs at least one seat-taking passenger.', [
        { field: 'passengers', issue: 'must be at least 1, or adults + children must be at least 1' },
      ]);
    }
    return seats;
  }

  private async searchLeg(input: {
    departureAirportId: string;
    arrivalAirportId: string;
    localDate: string;
    timeZone: string;
    arrivalTimeZone: string;
    seatsRequired: number;
    query: SearchFlightsQueryDto;
    page: number;
  }): Promise<SearchLegPage> {
    const range = this.timezone.toUtcRange(input.localDate, input.timeZone);

    // FLT-11: only scheduled flights of active airlines.
    const activeAirlines = await this.connection
      .collection<AirlineRow>('airlines')
      .find({ isActive: true }, { projection: { name: 1, code: 1, isActive: 1 } })
      .toArray();
    if (activeAirlines.length === 0) {
      return { data: [], meta: buildMeta(0, this.normalisePage(input.page)) };
    }

    const cabinMatch: Record<string, unknown> = {
      'cabins.available': { $gte: input.seatsRequired },
    };
    if (input.query.cabinClass) {
      cabinMatch['cabins.cabinClass'] = input.query.cabinClass;
    }
    if (input.query.minPriceMinor !== undefined) {
      cabinMatch['cabins.priceMinor'] = { $gte: input.query.minPriceMinor };
    }
    if (input.query.maxPriceMinor !== undefined) {
      cabinMatch['cabins.priceMinor'] = {
        ...(cabinMatch['cabins.priceMinor'] as object),
        $lte: input.query.maxPriceMinor,
      };
    }

    const sortKey =
      input.query.sort === 'duration'
        ? 'durationMin'
        : input.query.sort === 'departure'
          ? 'departureUtc'
          : 'cheapestPriceMinor';

    const page = this.normalisePage(input.page);
    const skip = (page - 1) * PAGE_SIZE;

    const flights = this.connection.collection<FlightRow>('flights');
    const facets = await flights
      .aggregate<AggregationFacet>([
        {
          $match: {
            departureAirportId: input.departureAirportId,
            arrivalAirportId: input.arrivalAirportId,
            status: 'scheduled',
            departureUtc: { $gte: range.start, $lt: range.end },
            airlineId: { $in: activeAirlines.map((airline) => airline._id) },
          },
        },
        { $unwind: '$cabins' },
        { $match: cabinMatch },
        {
          $group: {
            _id: '$_id',
            airlineId: { $first: '$airlineId' },
            flightNumber: { $first: '$flightNumber' },
            departureAirportId: { $first: '$departureAirportId' },
            arrivalAirportId: { $first: '$arrivalAirportId' },
            departureUtc: { $first: '$departureUtc' },
            arrivalUtc: { $first: '$arrivalUtc' },
            durationMin: { $first: '$durationMin' },
            cabins: { $push: '$cabins' },
            cheapestPriceMinor: { $min: '$cabins.priceMinor' },
          },
        },
        { $sort: { [sortKey]: 1, departureUtc: 1 } },
        {
          $facet: {
            data: [{ $skip: skip }, { $limit: PAGE_SIZE }],
            meta: [{ $count: 'total' }],
          },
        },
      ])
      .toArray();

    const facet = facets[0] ?? { data: [], meta: [] };
    const total = facet.meta[0]?.total ?? 0;
    const airlinesById = new Map(
      activeAirlines.map((airline) => [String(airline._id), airline]),
    );

    return {
      data: facet.data.map((row) =>
        this.toSearchFlight(row, input.timeZone, input.arrivalTimeZone, airlinesById),
      ),
      meta: buildMeta(total, page),
    };
  }

  private toSearchFlight(
    row: AggregatedFlightRow,
    timeZone: string,
    arrivalTimeZone: string,
    airlines: Map<string, AirlineRow>,
  ): SearchFlight {
    const cabins = row.cabins
      .slice()
      .sort((left, right) => left.priceMinor - right.priceMinor)
      .map((cabin) => ({
        cabinId: String(cabin._id),
        cabinClass: cabin.cabinClass,
        priceMinor: cabin.priceMinor,
        available: cabin.available,
        freeBags: cabin.freeBags,
        maxBagKg: cabin.maxBagKg,
      }));

    return {
      flightId: String(row._id),
      airlineId: String(row.airlineId),
      airlineName: airlines.get(String(row.airlineId))?.name ?? '',
      flightNumber: row.flightNumber,
      departureAirportId: row.departureAirportId,
      arrivalAirportId: row.arrivalAirportId,
      departureUtc: row.departureUtc.toISOString(),
      arrivalUtc: row.arrivalUtc.toISOString(),
      durationMin: row.durationMin,
      timeZone,
      arrivalTimeZone,
      cabins,
    };
  }

  private normalisePage(page: number | undefined): number {
    return Math.min(1_000_000, Math.max(1, Math.floor(page ?? 1)));
  }

  private parseDate(value: string, field: string): Date {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    // `new Date('2026-02-31')` rolls into March; the round trip rejects it.
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      throw new AppError('VALIDATION_FAILED', 'Expected a calendar date.', [
        { field, issue: 'must be YYYY-MM-DD' },
      ]);
    }
    return parsed;
  }
}

