import { HotelDocument, RoomDocument } from '../../database/schemas/hotel-catalog.schema';
import { sortRanges } from './date-ranges';

export interface HotelView {
  id: string;
  name: string;
  address: string;
  cityId: string;
  countryCode: string;
  timeZone: string;
  description?: string;
  photos: string[];
  starClass: number;
  amenities: string[];
  checkInTime?: string;
  checkOutTime?: string;
  isActive: boolean;
  ratingAvg: number;
  ratingCount: number;
  cancellationTiers: Array<{ daysBefore: number; refundPercent: number }>;
  policyVersion: number;
}

export interface RoomView {
  id: string;
  hotelId: string;
  roomNumber: string;
  type: string;
  beds: number;
  maxOccupancy: number;
  pricePerNightMinor: number;
  isActive: boolean;
  availability: Array<{ from: string; to: string }>;
  blocked: Array<{ from: string; to: string; reason?: string }>;
  /** True once the first hold was taken: the room can then only be deactivated, never deleted (HTL-06). */
  everReserved: boolean;
}

export function toHotelView(hotel: HotelDocument): HotelView {
  return {
    id: String(hotel._id),
    name: hotel.name,
    address: hotel.address,
    cityId: hotel.cityId,
    countryCode: hotel.countryCode,
    timeZone: hotel.timeZone,
    ...(hotel.description ? { description: hotel.description } : {}),
    photos: [...hotel.photos],
    starClass: hotel.starClass,
    amenities: [...hotel.amenities],
    ...(hotel.checkInTime ? { checkInTime: hotel.checkInTime } : {}),
    ...(hotel.checkOutTime ? { checkOutTime: hotel.checkOutTime } : {}),
    isActive: hotel.isActive,
    ratingAvg: hotel.ratingAvg,
    ratingCount: hotel.ratingCount,
    cancellationTiers: hotel.cancellationTiers.map((tier) => ({
      daysBefore: tier.daysBefore,
      refundPercent: tier.refundPercent,
    })),
    policyVersion: hotel.policyVersion,
  };
}

export function toRoomView(room: RoomDocument): RoomView {
  return {
    id: String(room._id),
    hotelId: String(room.hotelId),
    roomNumber: room.roomNumber,
    type: room.type,
    beds: room.beds,
    maxOccupancy: room.maxOccupancy,
    pricePerNightMinor: room.pricePerNightMinor,
    isActive: room.isActive,
    availability: sortRanges(room.availability).map((range) => ({ from: range.from, to: range.to })),
    blocked: sortRanges(room.blocked).map((range) => ({
      from: range.from,
      to: range.to,
      ...(range.reason ? { reason: range.reason } : {}),
    })),
    everReserved: room.everReserved,
  };
}

/** Numeric-aware ordering so room "2" comes before room "10". */
export function compareRoomNumbers(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}
