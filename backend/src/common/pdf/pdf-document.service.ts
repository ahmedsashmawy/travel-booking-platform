import { TimezoneService } from '../timezone/timezone.service';
import { PdfWriter } from './pdf-writer';

/**
 * `PdfDocument.eTicket(booking)` and `PdfDocument.itinerary(itinerary)` over one
 * renderer — `docs/design/modules.md` 7. FLT-23 is mandatory, ITN-28 is P5's
 * bonus and reuses this class; there is no second renderer.
 *
 * The inputs are structural, not the Mongoose documents, so this file depends on
 * neither the booking schema nor P8's itinerary schema, and P5 can build an
 * itinerary document without touching the flight lane.
 */

/**
 * P1's currency table, as the one thing this module will not re-implement: the
 * per-currency exponent lives in one place (`api-conventions.md` 2), and a fixed
 * ×100 here would break JPY. The caller passes the platform currency and the
 * formatter.
 */
export interface MinorUnitFormatter {
  format(minor: number, currency: string): string;
}

export interface TicketPassenger {
  name: string;
  passengerType: string;
  passportNo: string;
  seatNo?: string;
  extraBags: Array<{ weightKg: number }>;
  feeMinor: number;
}

export interface TicketSegment {
  flightNumber: string;
  airlineName: string;
  departureAirport: string;
  arrivalAirport: string;
  /** ISO-8601 UTC instants; the zone is carried beside each one. */
  departureUtc: string;
  arrivalUtc: string;
  departureTimeZone: string;
  arrivalTimeZone: string;
  cabinClass: string;
  priceMinor: number;
}

export interface TicketBooking {
  reference: string;
  status: string;
  type: string;
  totalMinor: number;
  passengers: TicketPassenger[];
  segments: TicketSegment[];
  cancellationTiers?: Array<{ daysBefore: number; refundPercent: number }>;
}

export interface ItineraryPdfDay {
  date: string;
  city: string;
  notes?: string;
  activities: Array<{ name: string; time?: string; description?: string }>;
}

export interface ItineraryPdfInput {
  title: string;
  ownerName?: string;
  startDate: string;
  days: ItineraryPdfDay[];
  totals?: Array<{ label: string; amount: string }>;
}

/**
 * Provided through a factory rather than `@Injectable()`: its two inputs are
 * P1's currency formatter and the platform currency, and staying decorator-free
 * is what lets the spec import it without a Nest container.
 */
export class PdfDocumentService {
  private readonly money: MinorUnitFormatter;
  private readonly platformCurrency: string;
  private readonly timezone: TimezoneService;

  constructor(
    money: MinorUnitFormatter,
    platformCurrency: string,
    timezone: TimezoneService = new TimezoneService(),
  ) {
    this.money = money;
    this.platformCurrency = platformCurrency;
    this.timezone = timezone;
  }

  /** FLT-23: the downloadable e-ticket, issued at confirmation. */
  async eTicket(booking: TicketBooking): Promise<Buffer> {
    const writer = new PdfWriter();
    writer.heading('E-ticket');
    writer.text(`Booking reference ${booking.reference}`);
    writer.text(`Status ${humanise(booking.status)} - ${humanise(booking.type)}`);
    writer.rule();

    writer.heading('Passengers');
    for (const passenger of booking.passengers) {
      // An infant holds no seat (FLT-12); an adult or child without one simply
      // has not picked a seat yet, so saying "infant" here would mislabel them.
      const seat = passenger.seatNo
        ? `, seat ${passenger.seatNo}`
        : passenger.passengerType === 'infant'
          ? ', no seat (infant)'
          : '';
      const bags = passenger.extraBags.length > 0 ? `, ${passenger.extraBags.length} extra bag(s)` : '';
      writer.text(
        `${passenger.name} - ${humanise(passenger.passengerType)}${seat}${bags} - ` +
          `passport ${passenger.passportNo} - ${this.money.format(passenger.feeMinor, this.platformCurrency)}`,
      );
    }

    writer.heading('Flights');
    for (const [index, segment] of booking.segments.entries()) {
      writer.text(`Segment ${index + 1}: ${segment.airlineName} ${segment.flightNumber}, ${humanise(segment.cabinClass)}`);
      writer.text(
        `${segment.departureAirport} ${this.formatLocalInstant(segment.departureUtc, segment.departureTimeZone)} -> ` +
          `${segment.arrivalAirport} ${this.formatLocalInstant(segment.arrivalUtc, segment.arrivalTimeZone)}`,
        { indent: 12 },
      );
      writer.text(`Fare ${this.money.format(segment.priceMinor, this.platformCurrency)}`, { indent: 12 });
    }

    writer.rule();
    writer.text(`Total paid ${this.money.format(booking.totalMinor, this.platformCurrency)}`, {
      size: 13,
      bold: true,
    });

    if (booking.cancellationTiers && booking.cancellationTiers.length > 0) {
      writer.heading('Cancellation terms');
      for (const tier of booking.cancellationTiers) {
        writer.text(`${tier.daysBefore} days or more before departure: ${tier.refundPercent}% refund`);
      }
    }

    writer.spacer(10);
    writer.text('Present this e-ticket at check-in. Times are local to each airport.', { size: 9 });
    return writer.toBuffer();
  }

  /** ITN-28, bonus: the itinerary download P5 builds on this renderer. */
  async itinerary(itinerary: ItineraryPdfInput): Promise<Buffer> {
    const writer = new PdfWriter();
    writer.heading(itinerary.title);
    if (itinerary.ownerName) {
      writer.text(`Planned by ${itinerary.ownerName}`);
    }
    writer.text(`Starts ${itinerary.startDate} - ${itinerary.days.length} day(s)`);
    writer.rule();

    for (const day of itinerary.days) {
      writer.heading(`${day.date} - ${day.city}`);
      if (day.notes) {
        writer.text(day.notes);
      }
      for (const activity of day.activities) {
        const time = activity.time ? `${activity.time} ` : '';
        const description = activity.description ? ` - ${activity.description}` : '';
        writer.text(`${time}${activity.name}${description}`, { indent: 12 });
      }
    }

    if (itinerary.totals && itinerary.totals.length > 0) {
      writer.rule();
      writer.heading('Budget');
      for (const total of itinerary.totals) {
        writer.text(`${total.label}: ${total.amount}`);
      }
    }

    return writer.toBuffer();
  }

  /** Formats a UTC instant into local wall-clock time at the airport's IANA zone (GEN-06). */
  private formatLocalInstant(isoUtc: string, timeZone: string): string {
    const parsed = new Date(isoUtc);
    if (Number.isNaN(parsed.getTime())) {
      return isoUtc;
    }
    try {
      const parts = this.timezone.localPartsAt(parsed, timeZone);
      return `${parts.local.replace('T', ' ')} ${parts.timeZone}`;
    } catch {
      return `${parsed.toISOString().slice(0, 10)} ${parsed.toISOString().slice(11, 16)}Z ${timeZone}`;
    }
  }
}

/** `pending_payment` reads as `Pending payment` on paper. */
function humanise(value: string): string {
  const words = value.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
