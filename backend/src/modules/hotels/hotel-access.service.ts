import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AuthContext } from '../../common/auth/auth.decorators';
import { AppError } from '../../common/errors/app-error';
import { parseObjectId } from '../../common/validation/object-id';
import { Hotel, HotelDocument } from '../../database/schemas/hotel-catalog.schema';
import { User } from '../../database/schemas/user.schema';

/**
 * Who may write to a hotel (ADR-0003, PLAN.md 6, ACC-11): POST /api/hotels is the
 * admin's, every other write is the one moderator bound to that hotel. The session
 * claims carry the role but not the provider binding, so the binding is read from the
 * user row on the write path, exactly as P3 does for airlines.
 *
 * Order matters: an unknown hotel is 404 before ownership is judged, so a moderator
 * cannot probe which ids exist, and a moderator of another hotel is 403.
 */
@Injectable()
export class HotelAccessService {
  constructor(
    @InjectModel(Hotel.name) private readonly hotels: Model<HotelDocument>,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  async requireHotel(id: string): Promise<HotelDocument> {
    const hotel = await this.hotels.findById(parseObjectId(id, 'hotelId')).exec();
    if (!hotel) throw new AppError('NOT_FOUND', 'Hotel not found.');
    return hotel;
  }

  async requireOwnedHotel(id: string, auth: AuthContext): Promise<HotelDocument> {
    const hotel = await this.requireHotel(id);
    await this.assertOwner(hotel, auth);
    return hotel;
  }

  async assertOwner(hotel: HotelDocument, auth: AuthContext): Promise<void> {
    if (auth.role !== 'moderator') {
      throw new AppError('FORBIDDEN', 'Only a hotel moderator may do this.');
    }
    const user = await this.users.findById(auth.userId).lean().exec();
    if (!user || user.providerType !== 'hotel' || !user.providerId) {
      throw new AppError('FORBIDDEN', 'This account is not bound to a hotel.');
    }
    if (String(user.providerId) !== String(hotel._id)) {
      throw new AppError('FORBIDDEN', 'You may only manage your own hotel.');
    }
  }
}
