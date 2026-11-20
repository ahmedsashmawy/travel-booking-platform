import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Response } from 'express';
import { Model, Types } from 'mongoose';
import { AuthContext } from '../../common/auth/auth.decorators';
import { AppError } from '../../common/errors/app-error';
import { buildMeta, PageQueryDto, pageQuery } from '../../common/pagination/pagination';
import { TimezoneService } from '../../common/timezone/timezone.service';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { parseObjectId } from '../../common/validation/object-id';
import {
  Cabin,
  CabinClass,
  Flight,
  FlightDocument,
  FlightStatus,
} from '../../database/schemas/flight-catalog.schema';
import { Airport } from '../../database/schemas/reference.schemas';
import { AirlinesService } from '../airlines/airlines.service';
import { NotificationWriter } from '../notifications/notification-writer.service';
import {
  CreateCabinDto,
  CreateFlightDto,
  UpdateCabinDto,
  UpdateFlightDto,
} from './dto/flight.dto';
import {
  assertChronology,
  assertDistinctAirports,
  durationMinutes,
} from './flight-validation';
import {
  FLIGHT_BOOKINGS,
  FlightBookingView,
  FlightBookingsPort,
} from './ports/flight-bookings.port';
import { FLIGHT_INVENTORY, FlightInventoryPort } from './ports/flight-inventory.port';
import { REFUND, RefundPort } from './ports/refund.port';

export interface CabinView {
  id: string;
  cabinClass: CabinClass;
  capacity: number;
  available: number;
  held: number;
  priceMinor: number;
  freeBags: number;
  maxBagKg: number;
}

export interface FlightView {
  id: string;
  airlineId: string;
  flightNumber: string;
  departureAirportId: string;
  arrivalAirportId: string;
  departureUtc: string;
  arrivalUtc: string;
  durationMin: number;
  status: FlightStatus;
  cabins: CabinView[];
}

/**
 * FLT-03/04/05/06/17/29/30. Every capacity move goes through FLIGHT_INVENTORY,
 * booking rows are read and flipped through FLIGHT_BOOKINGS, and refunds go
 * through REFUND, which P7 now binds to its Stripe-backed adapter.
 */
@Injectable()
export class FlightsService {
  private readonly logger = new Logger(FlightsService.name);

  constructor(
    @InjectModel(Flight.name) private readonly flights: Model<FlightDocument>,
    @InjectModel('Airport') private readonly airports: Model<Airport>,
    private readonly airlines: AirlinesService,
    private readonly timezone: TimezoneService,
    private readonly transactions: TransactionRunner,
    private readonly notifications: NotificationWriter,
    private readonly config: ConfigService,
    @Inject(FLIGHT_INVENTORY) private readonly inventory: FlightInventoryPort,
    @Inject(FLIGHT_BOOKINGS) private readonly bookings: FlightBookingsPort,
    @Inject(REFUND) private readonly refunds: RefundPort,
  ) {}

  async create(dto: CreateFlightDto, auth: AuthContext): Promise<FlightView> {
    const airlineId = await this.airlines.ownedAirlineId(auth);
    const airline = await this.airlines.getById(airlineId);
    if (!airline.baggagePolicy) {
      throw new AppError(
        'VALIDATION_FAILED',
        'Set the airline baggage policy before creating a flight.',
        [{ field: 'baggagePolicy', issue: 'required before flight creation' }],
      );
    }

    assertDistinctAirports(dto.departureAirportId, dto.arrivalAirportId);
    const departureAirport = await this.requireAirport(dto.departureAirportId);
    const arrivalAirport = await this.requireAirport(dto.arrivalAirportId);

    const departureUtc = this.timezone.fromLocalDateTime(dto.departureLocal, departureAirport.timeZone);
    const arrivalUtc = this.timezone.fromLocalDateTime(dto.arrivalLocal, arrivalAirport.timeZone);
    assertChronology(departureUtc, arrivalUtc);

    const departureDate = dto.departureLocal.slice(0, 10);
    await this.assertNoDuplicate(
      parseObjectId(airlineId, 'airlineId'),
      dto.flightNumber,
      departureDate,
      departureAirport.timeZone,
    );

    const flight = await this.flights.create({
      airlineId: parseObjectId(airlineId, 'airlineId'),
      flightNumber: dto.flightNumber,
      departureAirportId: dto.departureAirportId,
      arrivalAirportId: dto.arrivalAirportId,
      departureUtc,
      arrivalUtc,
      durationMin: durationMinutes(departureUtc, arrivalUtc),
      status: 'scheduled',
      cabins: [],
    });

    return toFlightView(flight);
  }

  /** FLT-17 / GEN-06: public detail with each airport's local time and zone. */
  async detail(id: string) {
    const flight = await this.requireFlight(id);
    const [airline, departureAirport, arrivalAirport] = await Promise.all([
      this.airlines.getById(String(flight.airlineId)),
      this.requireAirport(flight.departureAirportId),
      this.requireAirport(flight.arrivalAirportId),
    ]);

    return {
      ...toFlightView(flight),
      airline: {
        id: airline.id,
        name: airline.name,
        code: airline.code,
        logoUrl: airline.logoUrl,
        isActive: airline.isActive,
      },
      departure: this.timezone.localPartsAt(flight.departureUtc, departureAirport.timeZone),
      arrival: this.timezone.localPartsAt(flight.arrivalUtc, arrivalAirport.timeZone),
      departureAirport: {
        id: departureAirport._id,
        name: departureAirport.name,
        cityId: departureAirport.cityId,
        countryCode: departureAirport.countryCode,
        timeZone: departureAirport.timeZone,
      },
      arrivalAirport: {
        id: arrivalAirport._id,
        name: arrivalAirport.name,
        cityId: arrivalAirport.cityId,
        countryCode: arrivalAirport.countryCode,
        timeZone: arrivalAirport.timeZone,
      },
      cancellationTiers: airline.cancellationTiers,
      baggagePolicy: airline.baggagePolicy,
    };
  }

  /** FLT-04: one cabin per class; the free allowance defaults to the airline policy. */
  async addCabin(flightId: string, dto: CreateCabinDto, auth: AuthContext): Promise<FlightView> {
    const flight = await this.requireOwnedScheduledFlight(flightId, auth);
    const airline = await this.airlines.getById(String(flight.airlineId));
    if (!airline.baggagePolicy) {
      throw new AppError(
        'VALIDATION_FAILED',
        'Set the airline baggage policy before adding cabins.',
        [{ field: 'baggagePolicy', issue: 'required before a cabin is created' }],
      );
    }

    const updated = await this.flights
      .findOneAndUpdate(
        {
          _id: flight._id,
          status: 'scheduled',
          'cabins.cabinClass': { $ne: dto.cabinClass },
        },
        {
          $push: {
            cabins: {
              cabinClass: dto.cabinClass,
              capacity: dto.capacity,
              available: dto.capacity,
              held: 0,
              priceMinor: dto.priceMinor,
              freeBags: dto.freeBags ?? airline.baggagePolicy.freeBags,
              maxBagKg: dto.maxBagKg ?? airline.baggagePolicy.maxBagKg,
            } as Cabin,
          },
        },
        { new: true },
      )
      .exec();
    if (!updated) {
      const current = await this.flights.findById(flight._id).exec();
      if (current?.cabins.some((cabin) => cabin.cabinClass === dto.cabinClass)) {
        throw new AppError('DUPLICATE', 'That cabin class is already defined on this flight.', [
          { field: 'cabinClass', issue: 'one cabin per class per flight' },
        ]);
      }
      throw new AppError('FLIGHT_NOT_BOOKABLE', 'Only Scheduled flights can be changed.');
    }
    return toFlightView(updated);
  }

  /**
   * FLT-05: capacity and price/baggage edits commit together in one transaction.
   */
  async updateCabin(
    flightId: string,
    cabinId: string,
    dto: UpdateCabinDto,
    auth: AuthContext,
  ): Promise<FlightView> {
    const flight = await this.requireOwnedScheduledFlight(flightId, auth);
    const flightObjectId = new Types.ObjectId(String(flight._id));
    const cabinObjectId = parseObjectId(cabinId, 'cabinId');
    const cabin = flight.cabins.find((row) => row._id.equals(cabinObjectId));
    if (!cabin) throw new AppError('NOT_FOUND', 'Cabin not found.');

    await this.transactions.run(async (session) => {
      const fieldUpdates: Record<string, number> = {};
      if (dto.priceMinor !== undefined) fieldUpdates['cabins.$.priceMinor'] = dto.priceMinor;
      if (dto.freeBags !== undefined) fieldUpdates['cabins.$.freeBags'] = dto.freeBags;
      if (dto.maxBagKg !== undefined) fieldUpdates['cabins.$.maxBagKg'] = dto.maxBagKg;
      if (Object.keys(fieldUpdates).length > 0) {
        const res = await this.flights
          .updateOne(
            { _id: flightObjectId, status: 'scheduled', 'cabins._id': cabinObjectId },
            { $set: fieldUpdates },
            { session },
          )
          .exec();
        if (res.matchedCount !== 1) {
          throw new AppError('FLIGHT_NOT_BOOKABLE', 'Only Scheduled flights can be changed.');
        }
      }

      if (dto.capacity !== undefined && dto.capacity !== cabin.capacity) {
        await this.inventory.changeCapacity(flightObjectId, cabinObjectId, dto.capacity, session);
      }
    });

    return toFlightView(await this.requireFlight(flightId));
  }

  /** FLT-05: times, number and (before any booking) airports of a Scheduled flight. */
  async update(flightId: string, dto: UpdateFlightDto, auth: AuthContext): Promise<FlightView> {
    const flight = await this.requireOwnedScheduledFlight(flightId, auth);
    const flightObjectId = new Types.ObjectId(String(flight._id));

    const nextDepartureAirportId = dto.departureAirportId ?? flight.departureAirportId;
    const nextArrivalAirportId = dto.arrivalAirportId ?? flight.arrivalAirportId;
    const airportsChange =
      nextDepartureAirportId !== flight.departureAirportId ||
      nextArrivalAirportId !== flight.arrivalAirportId;

    if (airportsChange) {
      assertDistinctAirports(nextDepartureAirportId, nextArrivalAirportId);
    }

    const departureAirport = await this.requireAirport(nextDepartureAirportId);
    const arrivalAirport = await this.requireAirport(nextArrivalAirportId);

    const departureUtc =
      dto.departureLocal !== undefined
        ? this.timezone.fromLocalDateTime(dto.departureLocal, departureAirport.timeZone)
        : flight.departureUtc;
    const arrivalUtc =
      dto.arrivalLocal !== undefined
        ? this.timezone.fromLocalDateTime(dto.arrivalLocal, arrivalAirport.timeZone)
        : flight.arrivalUtc;

    if (dto.departureLocal !== undefined) {
      assertChronology(departureUtc, arrivalUtc);
    } else if (dto.arrivalLocal !== undefined && arrivalUtc.getTime() <= departureUtc.getTime()) {
      throw new AppError('VALIDATION_FAILED', 'Arrival must be after departure (compared in UTC).', [
        { field: 'arrivalLocal', issue: 'arrival must be after departure in UTC' },
      ]);
    }

    const nextFlightNumber = dto.flightNumber !== undefined ? dto.flightNumber : flight.flightNumber;
    const duplicateKeyChange =
      nextFlightNumber !== flight.flightNumber ||
      dto.departureLocal !== undefined ||
      nextDepartureAirportId !== flight.departureAirportId;
    if (duplicateKeyChange) {
      const localDate = this.timezone.dateInZone(departureUtc, departureAirport.timeZone);
      await this.assertNoDuplicate(
        flight.airlineId,
        nextFlightNumber,
        localDate,
        departureAirport.timeZone,
        flightObjectId,
      );
    }

    const timeChanged =
      departureUtc.getTime() !== flight.departureUtc.getTime() ||
      arrivalUtc.getTime() !== flight.arrivalUtc.getTime();

    const saved = await this.transactions.run(async (session) => {
      if (airportsChange && (await this.bookings.countForFlight(flightObjectId, session)) > 0) {
        throw new AppError(
          'VALIDATION_FAILED',
          'Airports cannot be changed once the flight has any booking.',
          [{ field: 'airports', issue: 'frozen by an existing booking' }],
        );
      }
      const next = await this.flights
        .findOneAndUpdate(
          { _id: flightObjectId, status: 'scheduled' },
          {
            $set: {
              departureAirportId: nextDepartureAirportId,
              arrivalAirportId: nextArrivalAirportId,
              departureUtc,
              arrivalUtc,
              durationMin: durationMinutes(departureUtc, arrivalUtc),
              flightNumber: nextFlightNumber,
            },
          },
          { new: true, session },
        )
        .exec();
      if (!next) {
        throw new AppError('FLIGHT_NOT_BOOKABLE', 'Only Scheduled flights can be changed.');
      }
      if (timeChanged) {
        await this.bookings.syncSchedule(flightObjectId, departureUtc, arrivalUtc, session);
      }
      return next;
    });

    if (timeChanged) {
      await this.notifyScheduleChange(flightObjectId, departureUtc);
    }

    return toFlightView(saved);
  }

  /** FLT-06: preview with confirm=false, perform with confirm=true. */
  async cancel(flightId: string, confirm: boolean, auth: AuthContext) {
    const flight = await this.requireOwnedScheduledFlight(flightId, auth);
    const flightObjectId = new Types.ObjectId(String(flight._id));

    if (!confirm) {
      const confirmed = await this.bookings.listForFlight(flightObjectId, ['confirmed']);
      const holds = (await this.bookings.listForFlight(flightObjectId, ['pending_payment'])).filter(
        (booking) => booking.held,
      );
      return {
        confirm: false,
        confirmedCount: confirmed.length,
        holdCount: holds.length,
        totalRefundMinor: confirmed.reduce((total, booking) => total + booking.totalMinor, 0),
        affected: [
          ...confirmed.map((booking) => ({
            bookingId: booking.id,
            reference: booking.reference,
            action: 'cancel_and_refund',
            refundMinor: booking.totalMinor,
          })),
          ...holds.map((booking) => ({
            bookingId: booking.id,
            reference: booking.reference,
            action: 'release_hold',
            refundMinor: 0,
          })),
        ],
      };
    }

    const currency = (this.config.get<string>('PLATFORM_CURRENCY') ?? 'USD').toUpperCase();

    // Status and inventory commit first; the Stripe calls run after commit
    // because external calls must not sit inside the session.
    const { cancelled, releasedHolds } = await this.transactions.run(async (session) => {
      const flipped = await this.flights.updateOne(
        { _id: flightObjectId, status: 'scheduled' },
        { $set: { status: 'cancelled' } },
        { session },
      );
      if (flipped.modifiedCount !== 1) {
        throw new AppError('FLIGHT_NOT_BOOKABLE', 'Only Scheduled flights can be cancelled.');
      }

      const txConfirmed = await this.bookings.listForFlight(flightObjectId, ['confirmed'], session);
      const txHolds = (
        await this.bookings.listForFlight(flightObjectId, ['pending_payment'], session)
      ).filter((booking) => booking.held);

      const marked: FlightBookingView[] = [];
      for (const booking of txConfirmed) {
        const bookingObjectId = new Types.ObjectId(booking.id);
        if (await this.bookings.markCancelled(bookingObjectId, session)) {
          await this.inventory.release(bookingObjectId, session);
          marked.push(booking);
        }
      }

      for (const booking of txHolds) {
        const bookingObjectId = new Types.ObjectId(booking.id);
        await this.inventory.release(bookingObjectId, session);
        await this.bookings.expireHold(bookingObjectId, session);
      }

      return { cancelled: marked, releasedHolds: txHolds };
    });

    for (const holdBooking of releasedHolds) {
      await this.refunds.cancelPaymentIntent?.(new Types.ObjectId(holdBooking.id)).catch((error) =>
        this.logger.warn(
          `Flight ${flightId} cancelled: PaymentIntent cancel failed for hold ${holdBooking.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    }

    const refunds: Array<{ bookingId: string; id: string; stripeRefundId: string }> = [];
    for (const booking of cancelled) {
      const bookingObjectId = new Types.ObjectId(booking.id);
      try {
        const refund = await this.refunds.issue({
          bookingId: bookingObjectId,
          bookingType: 'flight',
          amountMinor: booking.totalMinor,
          currency,
          reason: 'flight_cancelled',
        });
        await this.bookings.attachCancellationRefund(
          bookingObjectId,
          new Types.ObjectId(refund.id),
        );
        refunds.push({ bookingId: booking.id, ...refund });
      } catch (error) {
        // The cancellation stands; P7's reconcile can pick the refund up. Never
        // fail the whole route after its transaction has already committed.
        this.logger.error(
          `Flight ${flightId} cancelled but the refund for booking ${booking.id} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    const refunded = new Set(refunds.map((refund) => refund.bookingId));
    for (const booking of cancelled) {
      await this.notifications
        .notify(booking.userId, 'booking_cancelled', {
          reference: booking.reference,
          bookingType: 'flight',
          bookingId: booking.id,
        })
        .catch(() => undefined);
      if (refunded.has(booking.id)) {
        await this.notifications
          .notify(booking.userId, 'refund_issued', {
            reference: booking.reference,
            bookingType: 'flight',
            bookingId: booking.id,
            amountMinor: booking.totalMinor,
          })
          .catch(() => undefined);
      }
    }

    return {
      status: 'cancelled',
      cancelledCount: cancelled.length,
      releasedHolds: releasedHolds.length,
      refunds,
    };
  }

  /** FLT-29: Confirmed, Completed and Cancelled bookings plus derived seatsRemaining. */
  async bookingsForFlight(flightId: string, query: PageQueryDto, auth: AuthContext) {
    const flight = await this.requireOwnedFlight(flightId, auth);
    const flightObjectId = new Types.ObjectId(String(flight._id));
    const rows = await this.bookings.listForFlight(flightObjectId, ['confirmed', 'completed', 'cancelled']);

    const window = pageQuery({ page: query.page });
    const pageRows = rows.slice(window.skip, window.skip + window.limit);

    return {
      data: pageRows.map((booking) => ({
        id: booking.id,
        reference: booking.reference,
        status: booking.status,
        cabinClass: booking.cabinClass,
        passengers: booking.passengers.map((passenger) => ({
          name: passenger.name,
          seatNo: passenger.seatNo,
        })),
        seats: booking.passengers.map((passenger) => passenger.seatNo).filter(Boolean),
      })),
      meta: {
        ...buildMeta(rows.length, window.page),
        seatsRemaining: flight.cabins.map((cabin) => ({
          cabinId: String(cabin._id),
          cabinClass: cabin.cabinClass,
          capacity: cabin.capacity,
          available: cabin.available,
          held: cabin.held,
          booked: cabin.capacity - cabin.available - cabin.held,
        })),
      },
    };
  }

  /** FLT-29: raw CSV with Content-Disposition, deliberately outside the JSON envelope. */
  async exportPassengers(flightId: string, auth: AuthContext, response: Response): Promise<void> {
    const flight = await this.requireOwnedFlight(flightId, auth);
    const flightObjectId = new Types.ObjectId(String(flight._id));
    const rows = await this.bookings.listForFlight(flightObjectId, ['confirmed', 'completed', 'cancelled']);

    const lines = ['reference,name,cabin,seat,status'];
    for (const booking of rows) {
      for (const passenger of booking.passengers) {
        lines.push(
          [
            csv(booking.reference ?? ''),
            csv(passenger.name),
            csv(booking.cabinClass),
            csv(passenger.seatNo ?? ''),
            csv(booking.status),
          ].join(','),
        );
      }
    }

    const safeFlightNo = flight.flightNumber.replace(/[^A-Za-z0-9_-]/g, '_');
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="flight-${safeFlightNo}-passengers.csv"`,
    );
    response.send(lines.join('\r\n'));
  }

  private async notifyScheduleChange(flightId: Types.ObjectId, departureUtc: Date): Promise<void> {
    const confirmed = await this.bookings.listForFlight(flightId, ['confirmed']);
    for (const booking of confirmed) {
      await this.notifications
        .notify(booking.userId, 'schedule_changed', {
          reference: booking.reference,
          bookingType: 'flight',
          bookingId: booking.id,
          effectiveDate: departureUtc.toISOString(),
        })
        .catch(() => undefined);
    }
  }

  private async assertNoDuplicate(
    airlineId: Types.ObjectId,
    flightNumber: string,
    localDate: string,
    zone: string,
    excludeFlightId?: Types.ObjectId,
  ): Promise<void> {
    const { start, end } = this.timezone.toUtcRange(localDate, zone);
    const clash = await this.flights.exists({
      airlineId,
      flightNumber,
      departureUtc: { $gte: start, $lt: end },
      ...(excludeFlightId ? { _id: { $ne: excludeFlightId } } : {}),
    });
    if (clash) {
      throw new AppError('DUPLICATE', 'That flight number already exists on this departure date.', [
        { field: 'flightNumber', issue: 'unique per airline per departure date' },
      ]);
    }
  }

  private async requireAirport(code: string): Promise<Airport> {
    const airport = await this.airports.findById(code).lean<Airport>().exec();
    if (!airport) {
      throw new AppError('VALIDATION_FAILED', 'Unknown airport.', [
        { field: 'airportId', issue: `${code} is not in the airport list` },
      ]);
    }
    return airport;
  }

  private async requireFlight(id: string): Promise<FlightDocument> {
    const flight = await this.flights.findById(parseObjectId(id, 'flightId')).exec();
    if (!flight) throw new AppError('NOT_FOUND', 'Flight not found.');
    return flight;
  }

  private async requireOwnedFlight(id: string, auth: AuthContext): Promise<FlightDocument> {
    const flight = await this.requireFlight(id);
    const ownedAirlineId = await this.airlines.ownedAirlineId(auth);
    if (ownedAirlineId !== String(flight.airlineId)) {
      throw new AppError('FORBIDDEN', 'You may only manage your own flights.');
    }
    return flight;
  }

  private async requireOwnedScheduledFlight(id: string, auth: AuthContext): Promise<FlightDocument> {
    const flight = await this.requireOwnedFlight(id, auth);
    if (flight.status !== 'scheduled' || flight.departureUtc.getTime() <= Date.now()) {
      throw new AppError('FLIGHT_NOT_BOOKABLE', 'Only Scheduled flights can be changed.', [
        {
          field: 'status',
          issue:
            flight.status !== 'scheduled'
              ? `flight is ${flight.status}`
              : 'flight has already departed',
        },
      ]);
    }
    return flight;
  }
}

export function toFlightView(flight: FlightDocument): FlightView {
  return {
    id: String(flight._id),
    airlineId: String(flight.airlineId),
    flightNumber: flight.flightNumber,
    departureAirportId: flight.departureAirportId,
    arrivalAirportId: flight.arrivalAirportId,
    departureUtc: flight.departureUtc.toISOString(),
    arrivalUtc: flight.arrivalUtc.toISOString(),
    durationMin: flight.durationMin,
    status: flight.status,
    cabins: flight.cabins.map((cabin) => ({
      id: String(cabin._id),
      cabinClass: cabin.cabinClass,
      capacity: cabin.capacity,
      available: cabin.available,
      held: cabin.held,
      priceMinor: cabin.priceMinor,
      freeBags: cabin.freeBags,
      maxBagKg: cabin.maxBagKg,
    })),
  };
}

function csv(value: string | number): string {
  const raw = String(value);
  const safe = /^[\s]*[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}
