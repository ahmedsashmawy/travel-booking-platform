import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';

import { buildDateRangeFilter } from '../../common/dates/date-range';
import { AnalyticsQueryDto, AnalyticsView, ProviderAnalyticsView } from './dto/admin.dto';

interface GroupRow {
  _id: Types.ObjectId | null;
  bookings: number;
  revenueMinor: number;
}

interface ProviderNameRow {
  _id: Types.ObjectId;
  name?: string;
}

/** BON-01: bookings and revenue per provider over a selected period. */
@Injectable()
export class AdminAnalyticsService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async summary(query: AnalyticsQueryDto): Promise<AnalyticsView> {
    const match = this.matchStage(query);

    const [flightGroups, hotelGroups] = await Promise.all([
      this.connection
        .collection('flight_bookings')
        .aggregate<GroupRow>([
          { $match: match },
          { $addFields: { firstFlightId: { $arrayElemAt: ['$segments.flightId', 0] } } },
          {
            $lookup: {
              from: 'flights',
              localField: 'firstFlightId',
              foreignField: '_id',
              as: 'flight',
            },
          },
          { $set: { providerId: { $arrayElemAt: ['$flight.airlineId', 0] } } },
          { $match: { providerId: { $ne: null } } },
          {
            $group: {
              _id: '$providerId',
              bookings: { $sum: 1 },
              revenueMinor: { $sum: { $cond: [REVENUE_CONDITION, '$totalMinor', 0] } },
            },
          },
        ])
        .toArray(),
      this.connection
        .collection('hotel_bookings')
        .aggregate<GroupRow>([
          { $match: match },
          { $match: { hotelId: { $ne: null } } },
          {
            $group: {
              _id: '$hotelId',
              bookings: { $sum: 1 },
              revenueMinor: { $sum: { $cond: [REVENUE_CONDITION, '$totalMinor', 0] } },
            },
          },
        ])
        .toArray(),
    ]);

    const [airlineNames, hotelNames] = await Promise.all([
      this.names('airlines', flightGroups.map((row) => row._id)),
      this.names('hotels', hotelGroups.map((row) => row._id)),
    ]);

    const providers: ProviderAnalyticsView[] = [
      ...toProviderRows('airline', flightGroups, airlineNames),
      ...toProviderRows('hotel', hotelGroups, hotelNames),
    ].sort(
      (a, b) =>
        b.revenueMinor - a.revenueMinor ||
        b.bookings - a.bookings ||
        a.providerName.localeCompare(b.providerName),
    );

    const flightBookings = sum(flightGroups, (row) => row.bookings);
    const hotelBookings = sum(hotelGroups, (row) => row.bookings);

    return {
      from: query.from ?? null,
      to: query.to ?? null,
      totals: {
        bookings: flightBookings + hotelBookings,
        revenueMinor:
          sum(flightGroups, (row) => row.revenueMinor) + sum(hotelGroups, (row) => row.revenueMinor),
        flightBookings,
        hotelBookings,
      },
      providers,
    };
  }

  private matchStage(query: AnalyticsQueryDto): Record<string, unknown> {
    const match: Record<string, unknown> = { status: { $in: ['confirmed', 'completed'] } };
    const createdAt = buildDateRangeFilter(query.from, query.to);
    if (createdAt) match.createdAt = createdAt;
    return match;
  }

  private async names(
    collection: string,
    ids: Array<Types.ObjectId | null>,
  ): Promise<Map<string, string>> {
    const present = ids.filter((id): id is Types.ObjectId => !!id);
    if (present.length === 0) return new Map();
    const rows = (await this.connection
      .collection(collection)
      .find({ _id: { $in: present } })
      .project({ name: 1 })
      .toArray()) as ProviderNameRow[];
    return new Map(rows.map((row) => [row._id.toString(), String(row.name ?? '')]));
  }
}

const REVENUE_CONDITION = { $in: ['$status', ['confirmed', 'completed']] };

function toProviderRows(
  providerType: 'airline' | 'hotel',
  groups: GroupRow[],
  names: Map<string, string>,
): ProviderAnalyticsView[] {
  return groups
    .filter((row): row is GroupRow & { _id: Types.ObjectId } => !!row._id)
    .map((row) => ({
      providerType,
      providerId: row._id.toString(),
      providerName: names.get(row._id.toString()) ?? '',
      bookings: row.bookings,
      revenueMinor: row.revenueMinor,
    }));
}

function sum(rows: GroupRow[], pick: (row: GroupRow) => number): number {
  return rows.reduce((total, row) => total + pick(row), 0);
}
