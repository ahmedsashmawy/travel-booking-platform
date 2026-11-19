import { hash } from '@node-rs/argon2';
import { Types } from 'mongoose';
import { AIRPORTS } from './flight-fixtures';
import { Agent, Harness, createAdmin, newAgent } from './harness';

/**
 * Fixtures for the P5 e2e specs. P6's booking writer is not merged, so the rows it owns
 * (`room_nights`, `hotel_bookings`) are inserted raw here; the catalog still reaches
 * them only through its `ROOM_OCCUPANCY` port.
 */

export const DAY_MS = 86_400_000;

/** A calendar date `offset` days from today (UTC), as `YYYY-MM-DD`. */
export function day(offset: number): string {
  return new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
}

/** Reference rows beyond the harness defaults: a city with no airport, and a country with none at all. */
export async function seedHotelReference(harness: Harness): Promise<void> {
  await harness.connection.collection('airports').insertMany(AIRPORTS as never[]);
  await harness.connection.collection('cities').insertMany([
    { _id: 'alexandria', name: 'Alexandria', countryCode: 'EG' },
    { _id: 'tokyo', name: 'Tokyo', countryCode: 'JP' },
  ] as never[]);
}

export function hotelBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Nile View Hotel',
    address: '12 Corniche El Nil, Garden City',
    cityId: 'cairo',
    countryCode: 'EG',
    starClass: 4,
    ...overrides,
  };
}

export function roomBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    roomNumber: '101',
    type: 'Deluxe river view',
    beds: 2,
    maxOccupancy: 3,
    pricePerNightMinor: 120_000,
    ...overrides,
  };
}

/** A hotel moderator is a user row bound to a hotel by `providerType` and `providerId` (ADR-0003). */
export async function createHotelModerator(harness: Harness, hotelId: string): Promise<Agent> {
  const email = `p5-mod-${new Types.ObjectId().toHexString()}@travel.local`;
  const now = new Date();

  await harness.connection.collection('users').insertOne({
    name: 'Hotel Moderator',
    email,
    passwordHash: await hash('ModPass1'),
    preferredCurrency: 'USD',
    role: 'moderator',
    providerType: 'hotel',
    providerId: new Types.ObjectId(hotelId),
    status: 'active',
    mustChangePassword: false,
    consentAcceptedAt: now,
    emailVerifiedAt: now,
    failedLoginAttempts: 0,
    createdAt: now,
    updatedAt: now,
  });

  const agent = newAgent(harness);
  await agent.post('/api/auth/login').send({ email, password: 'ModPass1' }).expect(200);
  return agent;
}

export interface SeededHotel {
  admin: Agent;
  hotelId: string;
  moderator: Agent;
}

/** An admin, a Cairo hotel created through the API, and its moderator. */
export async function seedHotel(
  harness: Harness,
  overrides: Record<string, unknown> = {},
  admin?: Agent,
): Promise<SeededHotel> {
  const adminAgent = admin ?? (await createAdmin(harness, `admin-${new Types.ObjectId().toHexString()}@travel.local`));
  const created = await adminAgent.post('/api/hotels').send(hotelBody(overrides)).expect(201);
  const hotelId = created.body.id as string;
  return { admin: adminAgent, hotelId, moderator: await createHotelModerator(harness, hotelId) };
}

/** A room with one availability window, created through the API. */
export async function seedRoom(
  moderator: Agent,
  hotelId: string,
  overrides: Record<string, unknown> = {},
  window: { from: string; to: string } | null = { from: day(-30), to: day(365) },
): Promise<string> {
  const created = await moderator.post(`/api/hotels/${hotelId}/rooms`).send(roomBody(overrides)).expect(201);
  const roomId = created.body.id as string;
  if (window) {
    await moderator.post(`/api/hotels/${hotelId}/rooms/${roomId}/availability`).send(window).expect(201);
  }
  return roomId;
}

export interface NightSpec {
  roomId: string;
  hotelId: string;
  dates: string[];
  state: 'booked' | 'held';
  /** A held row lapses at this instant; defaults to 10 minutes ahead, i.e. a live hold. */
  expiresAt?: Date;
  reference?: string;
}

/** What P6's reserve/confirm would leave behind: a hotel_bookings row plus one room_nights row per night. */
export async function insertNights(harness: Harness, spec: NightSpec): Promise<string> {
  const bookingId = new Types.ObjectId();
  const roomId = new Types.ObjectId(spec.roomId);
  const hotelId = new Types.ObjectId(spec.hotelId);

  await harness.connection.collection('hotel_bookings').insertOne({
    _id: bookingId,
    hotelId,
    status: spec.state === 'booked' ? 'confirmed' : 'pending_payment',
    ...(spec.reference ? { reference: spec.reference } : {}),
    rooms: [{ roomId }],
    checkIn: spec.dates[0],
    checkOut: spec.dates[spec.dates.length - 1],
  } as never);

  await harness.connection.collection('room_nights').insertMany(
    spec.dates.map((date) => ({
      roomId,
      hotelId,
      date,
      bookingId,
      state: spec.state,
      ...(spec.state === 'held'
        ? { expiresAt: spec.expiresAt ?? new Date(Date.now() + 10 * 60_000) }
        : {}),
    })) as never[],
  );
  return String(bookingId);
}

/** Consecutive dates starting `from` offset days from today. */
export function dates(fromOffset: number, count: number): string[] {
  return Array.from({ length: count }, (_, i) => day(fromOffset + i));
}
