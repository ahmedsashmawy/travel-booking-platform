import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AuthContext } from '../../common/auth/auth.decorators';
import { AppError } from '../../common/errors/app-error';
import {
  Hotel,
  HotelDocument,
  Room,
  RoomDocument,
} from '../../database/schemas/hotel-catalog.schema';
import { Airport, City, Country } from '../../database/schemas/reference.schemas';
import { MediaService, StoredMedia } from '../media/media.service';
import type { UploadedMediaFile } from '../media/media.types';
import { isCalendarDate, nightCount } from './date-ranges';
import { HotelAccessService } from './hotel-access.service';
import { assertValidTiers, sortTiers } from './hotel-policy';
import { pickHotelTimeZone } from './hotel-time-zone';
import {
  HotelView,
  RoomView,
  compareRoomNumbers,
  toHotelView,
  toRoomView,
} from './hotel-views';
import { CreateHotelDto, HotelDetailQueryDto, SetHotelPoliciesDto, UpdateHotelDto } from './dto/hotel.dto';
import { ROOM_OCCUPANCY, RoomOccupancyPort } from './ports/room-occupancy.port';

/** A stay longer than this is not a booking, it is a typo; it also bounds the rooms query. */
export const MAX_STAY_NIGHTS = 92;

export interface HotelDetailView extends HotelView {
  /** Present only when `checkIn` and `checkOut` were given (HTL-02). */
  stay?: { checkIn: string; checkOut: string; nights: number };
  availableRooms?: RoomView[];
}

export interface HotelPoliciesView {
  checkInTime: string;
  checkOutTime: string;
  cancellationTiers: Array<{ daysBefore: number; refundPercent: number }>;
  policyVersion: number;
}

/**
 * The hotel profile and its policies (P5): HTL-01, HTL-02, HTL-09, HTL-10.
 *
 * `photos` is written only by the image routes (GEN-08) and only as a mirror of P2's
 * media rows (`MediaService.urlsFor`), so the magic-byte, 5 MB and five-image rules
 * live in exactly one place. `isActive` is the admin's (ACC-15).
 */
@Injectable()
export class HotelsService {
  constructor(
    @InjectModel(Hotel.name) private readonly hotels: Model<HotelDocument>,
    @InjectModel(Room.name) private readonly rooms: Model<RoomDocument>,
    @InjectModel('Country') private readonly countries: Model<Country>,
    @InjectModel('City') private readonly cities: Model<City>,
    @InjectModel('Airport') private readonly airports: Model<Airport>,
    private readonly access: HotelAccessService,
    @Inject(ROOM_OCCUPANCY) private readonly occupancy: RoomOccupancyPort,
    private readonly media: MediaService,
  ) {}

  /**
   * HTL-01: an admin creates the profile. Tiers start empty and the policy version at
   * 1; the check-in and check-out times are optional here and set by HTL-09. The city
   * must exist and belong to the country, and the zone is derived from the reference
   * airports, so no client can pick one.
   */
  async create(dto: CreateHotelDto): Promise<HotelView> {
    await this.assertLocation(dto.cityId, dto.countryCode);
    const hotel = await this.hotels.create({
      name: dto.name,
      address: dto.address,
      cityId: dto.cityId,
      countryCode: dto.countryCode,
      timeZone: await this.resolveTimeZone(dto.cityId, dto.countryCode),
      ...(dto.description ? { description: dto.description } : {}),
      starClass: dto.starClass,
      amenities: dedupe(dto.amenities ?? []),
      ...(dto.checkInTime ? { checkInTime: dto.checkInTime } : {}),
      ...(dto.checkOutTime ? { checkOutTime: dto.checkOutTime } : {}),
      photos: [],
      isActive: true,
      ratingAvg: 0,
      ratingCount: 0,
      cancellationTiers: [],
      policyVersion: 1,
    });
    return toHotelView(hotel);
  }

  /**
   * HTL-02: the public details page. With both `checkIn` and `checkOut` it also lists
   * the rooms free for every night of the stay, asking the room inventory rather than
   * deriving occupancy here. A deactivated hotel still shows (existing Confirmed
   * bookings link to it) but offers no rooms: it cannot be booked.
   */
  async getById(id: string, query: HotelDetailQueryDto = {}): Promise<HotelDetailView> {
    const hotel = await this.access.requireHotel(id);
    const view: HotelDetailView = toHotelView(hotel);

    const { checkIn, checkOut } = query;
    if (checkIn === undefined && checkOut === undefined) return view;
    if (checkIn === undefined || checkOut === undefined) {
      throw new AppError('VALIDATION_FAILED', 'Give both checkIn and checkOut, or neither.', [
        { field: checkIn === undefined ? 'checkIn' : 'checkOut', issue: 'is required when the other date is given' },
      ]);
    }
    assertStay(checkIn, checkOut);

    const roomIds = hotel.isActive
      ? await this.occupancy.availableRoomIds(hotel._id, checkIn, checkOut)
      : [];
    const rooms = roomIds.length
      ? await this.rooms.find({ _id: { $in: roomIds } }).exec()
      : [];

    return {
      ...view,
      stay: { checkIn, checkOut, nights: nightCount(checkIn, checkOut) },
      availableRooms: rooms
        .sort((a, b) => compareRoomNumbers(a.roomNumber, b.roomNumber))
        .map(toRoomView),
    };
  }

  /** HTL-01: the owning moderator edits the profile. A new city or country re-derives the zone. */
  async update(id: string, dto: UpdateHotelDto, auth: AuthContext): Promise<HotelView> {
    const hotel = await this.access.requireOwnedHotel(id, auth);
    if (Object.keys(dto).length === 0) {
      throw new AppError('VALIDATION_FAILED', 'Nothing to update.', [
        { field: 'body', issue: 'must contain at least one editable field' },
      ]);
    }

    const cityId = dto.cityId ?? hotel.cityId;
    const countryCode = dto.countryCode ?? hotel.countryCode;
    if (dto.cityId !== undefined || dto.countryCode !== undefined) {
      await this.assertLocation(cityId, countryCode);
      hotel.cityId = cityId;
      hotel.countryCode = countryCode;
      hotel.timeZone = await this.resolveTimeZone(cityId, countryCode);
    }
    if (dto.name !== undefined) hotel.name = dto.name;
    if (dto.address !== undefined) hotel.address = dto.address;
    if (dto.description !== undefined) hotel.description = dto.description;
    if (dto.starClass !== undefined) hotel.starClass = dto.starClass;
    if (dto.amenities !== undefined) hotel.amenities = dedupe(dto.amenities);

    await hotel.save();
    return toHotelView(hotel);
  }

  /**
   * HTL-09 + HTL-10: the standard check-in and check-out times and the cancellation
   * tiers in one replacement write. Thresholds are unique (400 otherwise) and every
   * write bumps `policyVersion`, which the booking lane snapshots at policy acceptance
   * so a later edit never changes an existing booking's refund terms (PAY-02).
   */
  async setPolicies(id: string, dto: SetHotelPoliciesDto, auth: AuthContext): Promise<HotelPoliciesView> {
    const hotel = await this.access.requireOwnedHotel(id, auth);
    assertValidTiers(dto.cancellationTiers);

    hotel.checkInTime = dto.checkInTime;
    hotel.checkOutTime = dto.checkOutTime;
    hotel.cancellationTiers = sortTiers(dto.cancellationTiers).map((tier) => ({
      daysBefore: tier.daysBefore,
      refundPercent: tier.refundPercent,
    }));
    hotel.policyVersion += 1;
    await hotel.save();

    return {
      checkInTime: hotel.checkInTime,
      checkOutTime: hotel.checkOutTime,
      cancellationTiers: hotel.cancellationTiers.map((tier) => ({
        daysBefore: tier.daysBefore,
        refundPercent: tier.refundPercent,
      })),
      policyVersion: hotel.policyVersion,
    };
  }

  /**
   * GEN-08 / HTL-01: the owning moderator attaches a photo. Validation, the 5 MB cap,
   * the five-per-hotel cap and the file are all P2's `MediaService`; this lane only
   * checks ownership (404 before 403, so nothing is written for someone else's hotel)
   * and mirrors the media rows onto `photos`, which the public details page shows.
   */
  async addImage(
    id: string,
    file: UploadedMediaFile | undefined,
    auth: AuthContext,
  ): Promise<{ image: StoredMedia; photos: string[] }> {
    const hotel = await this.access.requireOwnedHotel(id, auth);
    const image = await this.media.store(file, 'hotel', hotel._id);
    const photos = await this.mirrorPhotos(hotel);
    return { image, photos };
  }

  /** GEN-08: the media row and its file go together; another hotel's image id is 404. */
  async removeImage(
    id: string,
    imageId: string,
    auth: AuthContext,
  ): Promise<{ deleted: true; photos: string[] }> {
    const hotel = await this.access.requireOwnedHotel(id, auth);
    await this.media.remove('hotel', hotel._id, imageId);
    const photos = await this.mirrorPhotos(hotel);
    return { deleted: true, photos };
  }

  /** The media rows are the source of truth; `photos` is the same list, in upload order. */
  private async mirrorPhotos(hotel: HotelDocument): Promise<string[]> {
    const photos = await this.media.urlsFor('hotel', hotel._id);
    await this.hotels.updateOne({ _id: hotel._id }, { $set: { photos } }).exec();
    return photos;
  }

  /** The city must exist and sit in the stated country (GEN-12 reference data). */
  private async assertLocation(cityId: string, countryCode: string): Promise<void> {
    const [country, city] = await Promise.all([
      this.countries.findById(countryCode).lean().exec(),
      this.cities.findById(cityId).lean().exec(),
    ]);
    const problems: Array<{ field: string; issue: string }> = [];
    if (!country) problems.push({ field: 'countryCode', issue: 'is not a known country' });
    if (!city) problems.push({ field: 'cityId', issue: 'is not a known city' });
    else if (country && city.countryCode !== countryCode) {
      problems.push({ field: 'cityId', issue: `is not in ${countryCode}` });
    }
    if (problems.length > 0) {
      throw new AppError('VALIDATION_FAILED', 'The hotel location is not valid.', problems);
    }
  }

  private async resolveTimeZone(cityId: string, countryCode: string): Promise<string> {
    const [cityAirports, countryAirports] = await Promise.all([
      this.airports.find({ cityId }).select('_id timeZone').lean().exec(),
      this.airports.find({ countryCode }).select('_id timeZone').lean().exec(),
    ]);
    return pickHotelTimeZone(cityAirports, countryAirports);
  }
}

/** Both dates real, check-out after check-in, and a sane length. */
export function assertStay(checkIn: string, checkOut: string): void {
  const problems: Array<{ field: string; issue: string }> = [];
  if (!isCalendarDate(checkIn)) problems.push({ field: 'checkIn', issue: 'must be a real date, YYYY-MM-DD' });
  if (!isCalendarDate(checkOut)) problems.push({ field: 'checkOut', issue: 'must be a real date, YYYY-MM-DD' });
  if (problems.length === 0) {
    if (checkOut <= checkIn) problems.push({ field: 'checkOut', issue: 'must be after checkIn' });
    else if (nightCount(checkIn, checkOut) > MAX_STAY_NIGHTS) {
      problems.push({ field: 'checkOut', issue: `must be at most ${MAX_STAY_NIGHTS} nights after checkIn` });
    }
  }
  if (problems.length > 0) {
    throw new AppError('VALIDATION_FAILED', 'The stay dates are not valid.', problems);
  }
}

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}
