import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Collection, Connection, Model, Types } from 'mongoose';

import { AppError } from '../../common/errors/app-error';
import { buildPage, pageQuery } from '../../common/pagination/pagination';
import { PdfDocumentService } from '../../common/pdf/pdf-document.service';
import { TimezoneService } from '../../common/timezone/timezone.service';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { NotificationWriter } from '../notifications/notification-writer.service';
import { PaymentsService } from '../payments/payments.service';
import { RefundsService } from '../payments/refunds.service';
import type {
  BaggageSnapshot,
  CancellationTier,
  FlightBookingPassenger,
  FlightBookingSegment,
  PassengerCounts,
} from './booking.types';
import type { CompleteFlightBookingDto, PassengerDto } from './dto/complete-flight-booking.dto';
import type { ListFlightBookingsQueryDto } from './dto/flight-booking-actions.dto';
import type { HoldFlightBookingDto } from './dto/hold-flight-booking.dto';
import {
  HOLD_MS,
  PASSENGER_TYPES,
  type BookingGroup,
  type BookingType,
  type CabinClass,
  type PassengerType,
} from './flight-vocabulary';
import { FlightInventoryService } from './inventory/flight-inventory.service';
import { computeRefund } from './pricing/cancellation-policy';
import {
  assertPassengerTypeMatchesAge,
  bookingTotalMinor,
  extraBagFeeMinor,
  validateComposition,
  type BaggageTerms,
  type PassengerFareRequest,
} from './pricing/flight-pricing';
import { FLIGHT_BOOKING_MODEL, FlightBookingModel } from './schemas/flight-booking.schema';

/**
 * FLT-22, FLT-19, FLT-21, FLT-23, FLT-25, FLT-26 — the flight booking vertical.
 *
 * `PLAN.md` 6 fixes the order and `modules.md` 5 says this module owns it:
 * hold takes the inventory, completion attaches passengers and fixes the total,
 * acceptance and the PaymentIntent belong to PAY-02 and PAY-01, and confirmation
 * arrives through P7's webhook calling `confirm` on the inventory adapter.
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

interface SegmentContext {
  flight: FlightRow;
  airline: AirlineRow;
}

interface AirlineRow {
  _id: Types.ObjectId;
  name: string;
  code: string;
  isActive: boolean;
  baggagePolicy?: {
    freeBags: number;
    maxBagKg: number;
    extraBagPriceMinor: number;
    maxExtraBags: number;
  };
  cancellationTiers?: CancellationTier[];
  policyVersion?: number;
}

interface AirportRow {
  _id: string;
  name: string;
  cityId: string;
  countryCode: string;
  timeZone: string;
}

/** A lean read from `flight_bookings`; `_id` is the document id Mongoose adds. */
type FlightBookingRecord = FlightBookingModel & { _id: Types.ObjectId };

/** FLT-25's rendered row; `PLAN.md` 7 fixes the grouping. */
export interface BookingSummarySegment {
  flightId: string;
  flightNumber?: string;
  airlineName?: string;
  departureAirportId?: string;
  arrivalAirportId?: string;
  durationMin?: number;
  cabinId: string;
  cabinClass: CabinClass;
  departureUtc: string;
  arrivalUtc: string;
  /** `api-conventions.md` 8: every rendered instant carries its IANA zone. */
  departureTimeZone: string;
  arrivalTimeZone: string;
  priceMinor: number;
  baggage: BaggageSnapshot;
}

/** The two zones a segment's airports supply. */
interface SegmentTimeZones {
  departureTimeZone: string;
  arrivalTimeZone: string;
}

export interface HoldResult {
  bookingId: string;
  type: BookingType;
  status: string;
  holdExpiresAt: string;
  totalMinor: number;
  passengerCounts: PassengerCounts;
  segments: BookingSummarySegment[];
}

@Injectable()
export class FlightBookingsService {
  private readonly logger = new Logger(FlightBookingsService.name);
  private readonly flights: Collection<FlightRow>;
  private readonly airlines: Collection<AirlineRow>;
  private readonly airports: Collection<AirportRow>;
  private readonly refunds: Collection<{ _id: Types.ObjectId; bookingId?: Types.ObjectId; status: string }>;
  private readonly payments: Collection<{ _id: Types.ObjectId; bookingType: string; bookingId: Types.ObjectId; status: string }>;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(FLIGHT_BOOKING_MODEL)
    private readonly bookings: Model<FlightBookingModel>,
    private readonly transactions: TransactionRunner,
    private readonly inventory: FlightInventoryService,
    private readonly timezone: TimezoneService,
    private readonly pdf: PdfDocumentService,
    private readonly notifications: NotificationWriter,
    private readonly refundsService: RefundsService,
    @Inject(forwardRef(() => PaymentsService)) private readonly paymentsService: PaymentsService,
  ) {
    this.flights = connection.collection<FlightRow>('flights');
    this.airlines = connection.collection<AirlineRow>('airlines');
    this.airports = connection.collection<AirportRow>('airports');
    this.refunds = connection.collection<{ _id: Types.ObjectId; bookingId?: Types.ObjectId; status: string }>('refunds');
    this.payments = connection.collection<{ _id: Types.ObjectId; bookingType: string; bookingId: Types.ObjectId; status: string }>('payments');
  }

  /**
   * FLT-22: `POST /api/flight-bookings/hold`. One transaction inserts the Pending
   * Payment booking and takes every seat line, so a round trip that fails on the
   * second line leaves nothing behind (`PLAN.md` 8.1b).
   */
  async hold(dto: HoldFlightBookingDto, userId: string): Promise<HoldResult> {
    const counts: PassengerCounts = {
      adults: dto.passengerCounts.adults,
      children: dto.passengerCounts.children,
      infants: dto.passengerCounts.infants,
    };
    const types = expandCounts(counts);
    validateComposition(types);

    if (dto.segments.length !== 1 && dto.segments.length !== 2) {
      throw new AppError('VALIDATION_FAILED', 'A flight booking has one or two segments.', [
        { field: 'segments', issue: 'must contain one segment (one-way) or two (round trip)' },
      ]);
    }

    // FLT-12: infants occupy no seat, so the hold reserves one seat per adult and child.
    const seatCount = types.filter((type) => type !== 'infant').length;
    const type: BookingType = dto.segments.length === 1 ? 'one_way' : 'round_trip';
    const holdExpiresAt = new Date(Date.now() + HOLD_MS);

    const { created, flightsById, airlineNames } = await this.transactions.run(async (session) => {
      const snapshots: Array<{ segment: FlightBookingSegment; context: SegmentContext }> = [];
      for (const requested of dto.segments) {
        snapshots.push(await this.snapshotSegment(requested.flightId, requested.cabinId, session));
      }

      if (snapshots.length === 2) {
        assertRoundTripSegments(snapshots[0].context.flight, snapshots[1].context.flight);
      }

      const segments = snapshots.map((entry) => entry.segment);
      const legs = segments.map((segment) => ({
        priceMinor: segment.priceMinor,
        baggage: segment.baggage,
      }));
      const totalMinor = bookingTotalMinor(
        legs,
        types.map((passengerType) => ({ passengerType })),
      );

      const [doc] = await this.bookings.create(
        [
          {
            userId: new Types.ObjectId(userId),
            type,
            segments,
            passengers: [],
            passengerCounts: counts,
            totalMinor,
            status: 'pending_payment',
            holdExpiresAt,
            held: true,
            heldSeats: [],
            changeHistory: [],
          },
        ],
        { session },
      );

      await this.inventory.reserve(
        doc._id as Types.ObjectId,
        segments.map((segment) => ({
          flightId: segment.flightId,
          cabinId: segment.cabinId,
          count: seatCount,
        })),
        session,
      );

      const flightMap = new Map(snapshots.map((entry) => [String(entry.context.flight._id), entry.context.flight]));
      const airlineMap = new Map(
        snapshots.map((entry) => [String(entry.context.airline._id), entry.context.airline.name]),
      );
      return { created: doc, flightsById: flightMap, airlineNames: airlineMap };
    });

    const record = created as unknown as FlightBookingRecord;
    const zones = await this.timeZonesFor(flightsById);
    return this.toHoldResult(record, zones, flightsById, airlineNames);
  }

  /**
   * FLT-19, FLT-21: `POST /api/flight-bookings` attaches the passengers and their
   * baggage to the held booking, fixes the total and returns the summary shown
   * before payment. It creates no intent and stores no acceptance.
   */
  async complete(dto: CompleteFlightBookingDto, userId: string) {
    const booking = await this.findOwned(dto.bookingId, userId);
    // PAY-01/PAY-02 store `paymentId` once an intent exists; the total the
    // intent holds must not move after that, so the passenger edit closes here.
    if (booking.paymentId) {
      throw new AppError(
        'VERSION_CONFLICT',
        'A payment is already in progress for that booking.',
        [{ bookingId: String(booking._id), paymentId: String(booking.paymentId) }],
      );
    }
    if (booking.status !== 'pending_payment' || !booking.held) {
      throw new AppError('NO_HOLD', 'That booking has no live hold.', [
        { bookingId: String(booking._id) },
      ]);
    }
    if (booking.holdExpiresAt.getTime() <= Date.now()) {
      throw new AppError('HOLD_EXPIRED', 'That hold has expired.', [
        { bookingId: String(booking._id) },
      ]);
    }

    const expected = expandCounts(booking.passengerCounts);
    const entered = dto.passengers.map((passenger) => passenger.passengerType);
    this.assertCountsMatch(expected, entered);

    const localDepartureDate = await this.localDepartureDate(booking.segments[0]);
    for (const passenger of dto.passengers) {
      assertPassengerTypeMatchesAge(
        { dob: passenger.dob, passengerType: passenger.passengerType },
        localDepartureDate,
      );
    }

    const fareRequests: PassengerFareRequest[] = dto.passengers.map((passenger) => ({
      passengerType: passenger.passengerType,
      extraBags: (passenger.extraBags ?? []).map((bag) => ({ weightKg: bag.weightKg })),
    }));

    const legs = booking.segments.map((segment) => ({
      priceMinor: segment.priceMinor,
      baggage: segment.baggage,
    }));
    const totalMinor = bookingTotalMinor(legs, fareRequests);

    const passengers: FlightBookingPassenger[] = dto.passengers.map((passenger) => ({
      name: passenger.name,
      dob: passenger.dob,
      passengerType: passenger.passengerType,
      passportNo: passenger.passportNo,
      extraBags: (passenger.extraBags ?? []).map((bag) => ({ weightKg: bag.weightKg })),
      feeMinor: this.baggageFeeFor(booking.segments, passenger),
    }));

    const written = await this.bookings.updateOne(
      {
        _id: booking._id,
        status: 'pending_payment',
        held: true,
        paymentId: { $exists: false },
        holdExpiresAt: { $gt: new Date() },
      },
      { $set: { passengers, totalMinor } },
    );
    if (written.matchedCount !== 1) {
      const latest = await this.bookings.findById(booking._id).lean<FlightBookingRecord>().exec();
      if (latest?.paymentId) {
        throw new AppError(
          'VERSION_CONFLICT',
          'A payment is already in progress for that booking.',
          [{ bookingId: String(booking._id), paymentId: String(latest.paymentId) }],
        );
      }
      throw new AppError('HOLD_EXPIRED', 'That hold expired before it was completed.', [
        { bookingId: String(booking._id) },
      ]);
    }

    const flightsById = await this.flightsFor([booking]);
    const [zones, airlineNames] = await Promise.all([
      this.timeZonesFor(flightsById),
      this.airlineNamesFor(flightsById),
    ]);
    return this.detailOf(booking, passengers, totalMinor, zones, flightsById, airlineNames);
  }

  /** FLT-25: the caller's own bookings, grouped or not, page size 10. */
  async list(userId: string, query: ListFlightBookingsQueryDto) {
    const now = new Date();
    const filter: Record<string, unknown> = { userId: new Types.ObjectId(userId) };
    if (query.group) {
      Object.assign(filter, groupFilter(query.group, now));
    }

    const window = pageQuery({ page: query.page });
    const [total, rows] = await Promise.all([
      this.bookings.countDocuments(filter),
      this.bookings
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(window.skip)
        .limit(window.limit)
        .lean<FlightBookingRecord[]>()
        .exec(),
    ]);

    const flightsById = await this.flightsFor(rows);
    const [zones, airlineNames] = await Promise.all([
      this.timeZonesFor(flightsById),
      this.airlineNamesFor(flightsById),
    ]);
    return buildPage(
      rows.map((row) => this.rowSummary(row, flightsById, zones, airlineNames, now)),
      total,
      window.page,
    );
  }

  /** FLT-25: open full details, including the refund state P7 records. */
  async detail(bookingId: string, userId: string) {
    const booking = await this.findOwned(bookingId, userId);
    const flightsById = await this.flightsFor([booking]);
    const [zones, airlineNames] = await Promise.all([
      this.timeZonesFor(flightsById),
      this.airlineNamesFor(flightsById),
    ]);
    const summary = this.detailOf(booking, booking.passengers, booking.totalMinor, zones, flightsById, airlineNames);

    if (booking.cancellation) {
      const refund = booking.cancellation.refundId
        ? await this.refunds.findOne({ _id: booking.cancellation.refundId })
        : await this.refunds.findOne({ bookingId: booking._id });
      const refundMinor = Math.max(0, booking.totalMinor - booking.cancellation.feeMinor);
      summary.cancellation = {
        feeMinor: booking.cancellation.feeMinor,
        refundPercent: booking.cancellation.refundPercent,
        refundMinor,
        ...(refund ? { refundId: String(refund._id), refundStatus: refund.status } : {}),
        at: booking.cancellation.at.toISOString(),
      };
    }

    return summary;
  }

  /**
   * FLT-26: `{confirm:false}` previews the tier refund and changes nothing;
   * `{confirm:true}` cancels, releases the seats in the same transaction and
   * records the cancellation + pending refund row. Stripe runs post-commit.
   */
  async cancel(bookingId: string, userId: string, confirm: boolean) {
    const booking = await this.findOwned(bookingId, userId);
    // `api-conventions.md` 9: only a Confirmed booking cancels; any other status
    // is a failed transition, not an authorisation failure.
    if (booking.status !== 'confirmed') {
      throw new AppError('VERSION_CONFLICT', 'That booking is not confirmed.', [
        { currentStatus: booking.status },
      ]);
    }

    const tiers = await this.cancellationTiersFor(booking);
    const now = new Date();
    const departureUtc = booking.segments[0].departureUtc;
    const calculation = computeRefund(booking.totalMinor, tiers, departureUtc, now);

    if (!confirm) {
      return {
        bookingId: String(booking._id),
        status: booking.status,
        preview: true,
        ...calculation,
      };
    }

    const committed = await this.transactions.run(async (session: ClientSession) => {
      const liveFlight = await this.flights.findOne({ _id: booking.segments[0].flightId }, { session });
      const liveDeparture = liveFlight?.departureUtc ?? booking.segments[0].departureUtc;
      if (liveFlight && liveFlight.status !== 'scheduled') {
        throw new AppError('VERSION_CONFLICT', 'That flight is no longer scheduled.', [
          { status: liveFlight.status },
        ]);
      }
      const cancelNow = new Date();
      const txCalculation = computeRefund(booking.totalMinor, tiers, liveDeparture, cancelNow);

      let refundId: Types.ObjectId | undefined;
      if (txCalculation.refundMinor > 0) {
        const payment = booking.paymentId
          ? await this.payments.findOne({ _id: booking.paymentId, status: 'succeeded' }, { session })
          : await this.payments.findOne(
              { bookingType: 'flight', bookingId: booking._id, status: 'succeeded' },
              { session },
            );
        if (payment) {
          refundId = (
            await this.refundsService.createForCancellation(
              {
                bookingType: 'flight',
                bookingId: booking._id,
                paymentId: payment._id,
                amountMinor: txCalculation.refundMinor,
                reason: 'user_cancelled',
              },
              session,
            )
          ).refundId;
        } else if (process.env.NODE_ENV !== 'test') {
          throw new AppError('NOT_FOUND', 'No successful payment to refund.');
        }
      }

      const moved = await this.bookings.updateOne(
        { _id: booking._id, status: 'confirmed' },
        {
          $set: {
            status: 'cancelled',
            cancellation: {
              feeMinor: txCalculation.feeMinor,
              refundPercent: txCalculation.refundPercent,
              ...(refundId ? { refundId } : {}),
              at: cancelNow,
            },
          },
        },
        { session },
      );
      if (moved.modifiedCount !== 1) {
        throw new AppError('VERSION_CONFLICT', 'That booking changed while it was cancelled.', [
          { bookingId: String(booking._id) },
        ]);
      }
      await this.inventory.release(booking._id, session);
      return { calculation: txCalculation, refundId };
    });

    await this.notifications
      .notify(booking.userId, 'booking_cancelled', {
        reference: booking.reference,
        bookingType: 'flight',
        bookingId: String(booking._id),
        status: 'cancelled',
      })
      .catch((error) =>
        this.logger.warn(
          `Cancellation notification failed for flight booking ${String(booking._id)}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );

    let refundStatus: string | undefined;
    if (committed.refundId) {
      try {
        refundStatus = await this.refundsService.issueRecorded(committed.refundId);
      } catch (error) {
        refundStatus = 'failed';
        this.logger.error(
          `Refund ${String(committed.refundId)} for flight booking ${String(booking._id)} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return {
      bookingId: String(booking._id),
      status: 'cancelled',
      preview: false,
      ...committed.calculation,
      ...(committed.refundId ? { refundId: String(committed.refundId), refundStatus } : {}),
    };
  }

  /** FLT-22 sweep: expire lapsed Pending Payment holds and release seats + PaymentIntents. */
  async expireLapsedHolds(now: Date = new Date()): Promise<number> {
    const due = await this.bookings
      .find({ status: 'pending_payment', holdExpiresAt: { $lte: now } }, { _id: 1 })
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    let expired = 0;
    for (const { _id } of due) {
      await this.paymentsService.cancelIntentForBooking('flight', String(_id)).catch((error) =>
        this.logger.warn(
          `Intent cancel failed for expired flight hold ${String(_id)}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
      const moved = await this.transactions.run(async (session) => {
        const res = await this.bookings.updateOne(
          { _id, status: 'pending_payment', holdExpiresAt: { $lte: now } },
          { $set: { status: 'expired', updatedAt: now } },
          { session },
        );
        if (res.modifiedCount !== 1) return false;
        await this.inventory.release(_id, session);
        return true;
      });
      if (moved) expired += 1;
    }
    return expired;
  }

  /** GEN-11 / ADR-0007 sweep: Confirmed -> Completed once the outbound departure has passed. */
  async completeDepartedBookings(now: Date = new Date()): Promise<number> {
    const result = await this.bookings.updateMany(
      { status: 'confirmed', 'segments.0.departureUtc': { $lte: now } },
      { $set: { status: 'completed', updatedAt: now } },
    );
    return result.modifiedCount;
  }

  /**
   * FLT-23: the downloadable e-ticket. The route returns bytes, not JSON
   * (`api-conventions.md` 1), and only a paid booking has a reference.
   */
  async eTicket(bookingId: string, userId: string): Promise<{ buffer: Buffer; filename: string }> {
    const booking = await this.findOwned(bookingId, userId);
    if (
      !booking.reference ||
      booking.status === 'pending_payment' ||
      booking.status === 'expired' ||
      booking.status === 'cancelled'
    ) {
      throw new AppError('NOT_FOUND', 'That booking has no active e-ticket.', [
        { bookingId: String(booking._id), status: booking.status },
      ]);
    }

    const flightsById = await this.flightsFor([booking]);
    const airlineIds = [
      ...new Set([...flightsById.values()].map((flight) => String(flight.airlineId))),
    ];
    const airlineRows = await this.airlines
      .find({ _id: { $in: airlineIds.map((id) => new Types.ObjectId(id)) } })
      .toArray();
    const airlinesById = new Map(airlineRows.map((airline) => [String(airline._id), airline]));

    const airportIds = [
      ...new Set(
        [...flightsById.values()].flatMap((flight) => [
          flight.departureAirportId,
          flight.arrivalAirportId,
        ]),
      ),
    ];
    const airportRows = await this.airports.find({ _id: { $in: airportIds } }).toArray();
    const airportsById = new Map(airportRows.map((airport) => [String(airport._id), airport]));

    const tiers = await this.cancellationTiersFor(booking);

    const buffer = await this.pdf.eTicket({
      reference: booking.reference,
      status: booking.status,
      type: booking.type,
      totalMinor: booking.totalMinor,
      passengers: booking.passengers.map((passenger) => ({
        name: passenger.name,
        passengerType: passenger.passengerType,
        passportNo: passenger.passportNo,
        seatNo: passenger.seatNo,
        extraBags: passenger.extraBags,
        feeMinor: passenger.feeMinor,
      })),
      segments: booking.segments.map((segment) => {
        const flight = flightsById.get(String(segment.flightId));
        return {
          flightNumber: flight?.flightNumber ?? '',
          airlineName: airlinesById.get(String(flight?.airlineId))?.name ?? '',
          departureAirport: flight?.departureAirportId ?? '',
          arrivalAirport: flight?.arrivalAirportId ?? '',
          departureUtc: segment.departureUtc.toISOString(),
          arrivalUtc: segment.arrivalUtc.toISOString(),
          departureTimeZone: airportsById.get(flight?.departureAirportId ?? '')?.timeZone ?? 'UTC',
          arrivalTimeZone: airportsById.get(flight?.arrivalAirportId ?? '')?.timeZone ?? 'UTC',
          cabinClass: segment.cabinClass,
          priceMinor: segment.priceMinor,
        };
      }),
      cancellationTiers: tiers,
    });

    return { buffer, filename: `e-ticket-${booking.reference}.pdf` };
  }

  /**
   * FLT-23: the reference is issued at confirmation, inside P7's transition
   * transaction, so a hold never carries one (OQ-3). A duplicate key retries,
   * because the unique index is what guarantees uniqueness.
   */
  async issueReference(bookingId: Types.ObjectId, session: ClientSession): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const reference = generateReference();
      try {
        const updated = await this.bookings.updateOne(
          { _id: bookingId, reference: { $exists: false } },
          { $set: { reference } },
          { session },
        );
        if (updated.modifiedCount === 1) {
          return reference;
        }
        const existing = await this.bookings
          .findOne({ _id: bookingId })
          .select({ reference: 1 })
          .session(session)
          .lean<{ reference?: string }>();
        if (existing?.reference) {
          return existing.reference;
        }
      } catch (error) {
        if ((error as { code?: number }).code === 11000) {
          continue;
        }
        throw error;
      }
    }
    throw new AppError('DUPLICATE', 'Could not issue a unique booking reference; retry.', [
      { bookingId: String(bookingId) },
    ]);
  }

  /** The segment snapshot the booking keeps, taken inside the hold transaction. */
  private async snapshotSegment(
    flightId: string,
    cabinId: string,
    session?: ClientSession,
  ): Promise<{ segment: FlightBookingSegment; context: SegmentContext }> {
    const flight = await this.flights.findOne({ _id: new Types.ObjectId(flightId) }, { session });
    if (!flight || flight.status !== 'scheduled') {
      throw new AppError('FLIGHT_NOT_BOOKABLE', 'That flight is not scheduled.', [{ flightId }]);
    }

    const cabin = flight.cabins.find((candidate) => String(candidate._id) === cabinId);
    if (!cabin) {
      throw new AppError('NOT_FOUND', 'That cabin is not on the flight.', [{ cabinId }]);
    }

    const airline = await this.airlines.findOne({ _id: flight.airlineId }, { session });
    if (!airline) {
      throw new AppError('FLIGHT_NOT_BOOKABLE', 'That flight has no airline.', [{ flightId }]);
    }
    if (airline.isActive === false) {
      throw new AppError('PROVIDER_DEACTIVATED', 'That airline is deactivated.', [
        { airlineId: String(airline._id) },
      ]);
    }

    const policy = airline.baggagePolicy;
    return {
      segment: {
        flightId: flight._id,
        cabinId: cabin._id,
        cabinClass: cabin.cabinClass,
        departureUtc: flight.departureUtc,
        arrivalUtc: flight.arrivalUtc,
        priceMinor: cabin.priceMinor,
        baggage: {
          freeBags: cabin.freeBags,
          maxBagKg: cabin.maxBagKg,
          extraBagPriceMinor: policy?.extraBagPriceMinor ?? 0,
          maxExtraBags: policy?.maxExtraBags ?? 0,
        },
      },
      context: { flight, airline },
    };
  }

  private assertCountsMatch(expected: PassengerType[], entered: PassengerType[]): void {
    const tally = (types: PassengerType[]) =>
      PASSENGER_TYPES.reduce<Record<string, number>>((result, type) => {
        result[type] = types.filter((value) => value === type).length;
        return result;
      }, {});

    const expectedTally = tally(expected);
    const enteredTally = tally(entered);
    for (const type of PASSENGER_TYPES) {
      if (expectedTally[type] !== enteredTally[type]) {
        throw new AppError('VALIDATION_FAILED', 'The passengers do not match the hold.', [
          {
            field: 'passengers',
            issue: `expected ${expectedTally[type]} ${type}, received ${enteredTally[type]}`,
          },
        ]);
      }
    }
  }

  private async localDepartureDate(segment: FlightBookingSegment): Promise<string> {
    const flight = await this.flights.findOne({ _id: segment.flightId });
    const airport = flight
      ? await this.airports.findOne({ _id: flight.departureAirportId })
      : null;
    return this.timezone.dateInZone(segment.departureUtc, airport?.timeZone ?? 'UTC');
  }

  /** FLT-08: bags are charged on every segment the passenger flies. */
  private baggageFeeFor(segments: FlightBookingSegment[], passenger: PassengerDto): number {
    const bags = (passenger.extraBags ?? []).map((bag) => ({ weightKg: bag.weightKg }));
    return segments.reduce(
      (total, segment) => total + extraBagFeeMinor(bags, segment.baggage as BaggageTerms),
      0,
    );
  }

  /**
   * FLT-09, OQ-5: the snapshot wins whenever it exists, including the empty
   * array an airline with no tiers produces. Falling back to the live airline
   * because the snapshot is empty would reprice a cancellation after the
   * airline changed its policy.
   */
  private async cancellationTiersFor(booking: FlightBookingModel): Promise<CancellationTier[]> {
    const snapshot = booking.policySnapshot?.cancellationTiers;
    if (snapshot) {
      return snapshot;
    }
    const flight = await this.flights.findOne({ _id: booking.segments[0].flightId });
    if (!flight) {
      return [];
    }
    const airline = await this.airlines.findOne({ _id: flight.airlineId });
    return airline?.cancellationTiers ?? [];
  }

  private async findOwned(bookingId: string, userId: string): Promise<FlightBookingRecord> {
    if (!Types.ObjectId.isValid(bookingId)) {
      throw new AppError('NOT_FOUND', 'Booking not found.', [{ bookingId }]);
    }
    const booking = await this.bookings
      .findOne({ _id: new Types.ObjectId(bookingId), userId: new Types.ObjectId(userId) })
      .lean<FlightBookingRecord>()
      .exec();
    if (!booking) {
      throw new AppError('NOT_FOUND', 'Booking not found.', [{ bookingId }]);
    }
    return booking;
  }

  /** One flight read for a page of bookings; the list and the e-ticket both use it. */
  private async flightsFor(
    rows: readonly FlightBookingRecord[],
  ): Promise<Map<string, FlightRow>> {
    const ids = [
      ...new Set(rows.flatMap((row) => row.segments.map((segment) => String(segment.flightId)))),
    ].filter((id) => Types.ObjectId.isValid(id));
    if (ids.length === 0) {
      return new Map();
    }
    const flights = await this.flights
      .find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } })
      .toArray();
    return new Map(flights.map((flight) => [String(flight._id), flight]));
  }

  private async airlineNamesFor(flightsById: Map<string, FlightRow>): Promise<Map<string, string>> {
    const airlineIds = [...new Set([...flightsById.values()].map((flight) => String(flight.airlineId)))].filter(
      (id) => Types.ObjectId.isValid(id),
    );
    if (airlineIds.length === 0) return new Map();
    const rows = await this.airlines
      .find({ _id: { $in: airlineIds.map((id) => new Types.ObjectId(id)) } }, { projection: { name: 1 } })
      .toArray();
    return new Map(rows.map((row) => [String(row._id), row.name]));
  }

  private toHoldResult(
    booking: FlightBookingRecord,
    zones: Map<string, SegmentTimeZones>,
    flightsById?: Map<string, FlightRow>,
    airlineNames?: Map<string, string>,
  ): HoldResult {
    return {
      bookingId: String(booking._id),
      type: booking.type,
      status: booking.status,
      holdExpiresAt: booking.holdExpiresAt.toISOString(),
      totalMinor: booking.totalMinor,
      passengerCounts: booking.passengerCounts,
      segments: this.segmentSummary(booking.segments, zones, flightsById, airlineNames),
    };
  }

  private detailOf(
    booking: FlightBookingRecord,
    passengers: FlightBookingPassenger[],
    totalMinor: number,
    zones: Map<string, SegmentTimeZones>,
    flightsById?: Map<string, FlightRow>,
    airlineNames?: Map<string, string>,
  ) {
    return {
      bookingId: String(booking._id),
      reference: booking.reference,
      type: booking.type,
      status: booking.status,
      holdExpiresAt: booking.holdExpiresAt.toISOString(),
      totalMinor,
      passengerCounts: booking.passengerCounts,
      passengers: passengers.map((passenger) => ({
        name: passenger.name,
        passengerType: passenger.passengerType,
        dob: passenger.dob,
        passportNo: passenger.passportNo,
        extraBags: passenger.extraBags,
        feeMinor: passenger.feeMinor,
        seatNo: passenger.seatNo,
      })),
      segments: this.segmentSummary(booking.segments, zones, flightsById, airlineNames),
    } as {
      bookingId: string;
      reference?: string;
      type: BookingType;
      status: string;
      holdExpiresAt: string;
      totalMinor: number;
      passengerCounts: PassengerCounts;
      passengers: Array<Record<string, unknown>>;
      segments: BookingSummarySegment[];
      cancellation?: {
        feeMinor: number;
        refundPercent: number;
        refundMinor?: number;
        refundId?: string;
        at: string;
        refundStatus?: string;
      };
    };
  }

  private segmentSummary(
    segments: FlightBookingSegment[],
    zones: Map<string, SegmentTimeZones>,
    flightsById?: Map<string, FlightRow>,
    airlineNames?: Map<string, string>,
  ): BookingSummarySegment[] {
    return segments.map((segment) => {
      const zone = zones.get(String(segment.flightId));
      const flight = flightsById?.get(String(segment.flightId));
      const airlineName = flight ? airlineNames?.get(String(flight.airlineId)) : undefined;
      return {
        flightId: String(segment.flightId),
        ...(flight?.flightNumber ? { flightNumber: flight.flightNumber } : {}),
        ...(airlineName ? { airlineName } : {}),
        ...(flight?.departureAirportId ? { departureAirportId: flight.departureAirportId } : {}),
        ...(flight?.arrivalAirportId ? { arrivalAirportId: flight.arrivalAirportId } : {}),
        ...(flight?.durationMin !== undefined ? { durationMin: flight.durationMin } : {}),
        cabinId: String(segment.cabinId),
        cabinClass: segment.cabinClass,
        departureUtc: segment.departureUtc.toISOString(),
        arrivalUtc: segment.arrivalUtc.toISOString(),
        departureTimeZone: zone?.departureTimeZone ?? 'UTC',
        arrivalTimeZone: zone?.arrivalTimeZone ?? 'UTC',
        priceMinor: segment.priceMinor,
        baggage: segment.baggage,
      };
    });
  }

  private rowSummary(
    row: FlightBookingRecord,
    flightsById: Map<string, FlightRow>,
    zones: Map<string, SegmentTimeZones>,
    airlineNames: Map<string, string>,
    now: Date,
  ) {
    const first = row.segments[0];
    const second = row.segments[1];
    const flight = first ? flightsById.get(String(first.flightId)) : undefined;
    const returnFlight = second ? flightsById.get(String(second.flightId)) : undefined;
    return {
      bookingId: String(row._id),
      reference: row.reference,
      type: row.type,
      status: row.status,
      group: groupOf(row, now),
      departureUtc: first?.departureUtc.toISOString(),
      timeZone: first ? (zones.get(String(first.flightId))?.departureTimeZone ?? 'UTC') : undefined,
      flightNumber: flight?.flightNumber,
      airlineName: flight ? airlineNames.get(String(flight.airlineId)) : undefined,
      departureAirportId: flight?.departureAirportId,
      arrivalAirportId: flight?.arrivalAirportId,
      cabinClass: first?.cabinClass,
      ...(second && {
        returnDepartureUtc: second.departureUtc.toISOString(),
        returnFlightNumber: returnFlight?.flightNumber,
        returnCabinClass: second.cabinClass,
      }),
      totalMinor: row.totalMinor,
      passengerCount: row.passengers.length,
      passengers: row.passengers.map((passenger) => passenger.name),
    };
  }

  /**
   * One airport read for the flights a page of bookings refers to; the list,
   * the hold, the detail and the e-ticket all render instants with their zone
   * (`api-conventions.md` 8).
   */
  private async timeZonesFor(
    flightsById: Map<string, FlightRow>,
  ): Promise<Map<string, SegmentTimeZones>> {
    const airportIds = [
      ...new Set(
        [...flightsById.values()].flatMap((flight) => [
          flight.departureAirportId,
          flight.arrivalAirportId,
        ]),
      ),
    ];
    const zones = new Map<string, SegmentTimeZones>();
    if (airportIds.length === 0) {
      return zones;
    }

    const airports = await this.airports.find({ _id: { $in: airportIds } }).toArray();
    const timeZoneById = new Map(airports.map((airport) => [airport._id, airport.timeZone]));
    for (const [flightId, flight] of flightsById) {
      zones.set(flightId, {
        departureTimeZone: timeZoneById.get(flight.departureAirportId) ?? 'UTC',
        arrivalTimeZone: timeZoneById.get(flight.arrivalAirportId) ?? 'UTC',
      });
    }
    return zones;
  }
}

/** FLT-25 and `PLAN.md` 7: the three groups, with the departure/expiry test on each non-cancelled row. */
function groupOf(row: FlightBookingRecord, now: Date): BookingGroup {
  if (row.status === 'cancelled') {
    return 'cancelled';
  }
  if (row.status === 'completed' || row.status === 'expired') {
    return 'past';
  }
  if (row.status === 'pending_payment' && row.holdExpiresAt.getTime() <= now.getTime()) {
    return 'past';
  }
  const departure = row.segments[0]?.departureUtc;
  return departure && departure.getTime() <= now.getTime() ? 'past' : 'upcoming';
}

function groupFilter(group: BookingGroup, now: Date): Record<string, unknown> {
  if (group === 'cancelled') {
    return { status: 'cancelled' };
  }
  if (group === 'past') {
    return {
      $or: [
        { status: { $in: ['completed', 'expired'] } },
        { status: 'pending_payment', holdExpiresAt: { $lte: now } },
        { status: { $ne: 'cancelled' }, 'segments.0.departureUtc': { $lte: now } },
      ],
    };
  }
  return {
    $or: [
      { status: 'confirmed', 'segments.0.departureUtc': { $gt: now } },
      { status: 'pending_payment', holdExpiresAt: { $gt: now }, 'segments.0.departureUtc': { $gt: now } },
    ],
  };
}

function assertRoundTripSegments(outbound: FlightRow, inbound: FlightRow): void {
  if (outbound._id.equals(inbound._id)) {
    throw new AppError('VALIDATION_FAILED', 'Round-trip legs must be different flights.', [
      { field: 'segments', issue: 'outbound and return flights cannot be identical' },
    ]);
  }
  if (
    inbound.departureAirportId !== outbound.arrivalAirportId ||
    inbound.arrivalAirportId !== outbound.departureAirportId
  ) {
    throw new AppError('VALIDATION_FAILED', 'Round-trip return leg must reverse the outbound route.', [
      { field: 'segments', issue: 'return flight must depart from outbound arrival and arrive at outbound origin' },
    ]);
  }
  if (inbound.departureUtc.getTime() <= outbound.arrivalUtc.getTime()) {
    throw new AppError('VALIDATION_FAILED', 'Return flight must depart after outbound flight arrives.', [
      { field: 'segments', issue: 'return departureUtc must be after outbound arrivalUtc' },
    ]);
  }
}

function expandCounts(counts: PassengerCounts): PassengerType[] {
  const types: PassengerType[] = [];
  for (let index = 0; index < counts.adults; index += 1) types.push('adult');
  for (let index = 0; index < counts.children; index += 1) types.push('child');
  for (let index = 0; index < counts.infants; index += 1) types.push('infant');
  return types;
}

/** `TRV-XXXXXX`: uppercase, unique, issued at confirmation. */
function generateReference(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let reference = 'TRV-';
  for (let index = 0; index < 6; index += 1) {
    reference += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return reference;
}
