import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AuthContext } from '../../common/auth/auth.decorators';
import { AppError } from '../../common/errors/app-error';
import { isDuplicateKeyError } from '../../common/errors/mongo-errors';
import { parseObjectId } from '../../common/validation/object-id';
import {
  Airline,
  AirlineDocument,
  BaggagePolicy,
  CancellationTier,
} from '../../database/schemas/flight-catalog.schema';
import { User } from '../../database/schemas/user.schema';
import { MediaService, StoredMedia } from '../media/media.service';
import { UploadedMediaFile } from '../media/media.types';
import {
  CreateAirlineDto,
  ExtraBaggagePolicyDto,
  SetCancellationPolicyDto,
  UpdateAirlineDto,
} from './dto/airline.dto';

export interface AirlineView {
  id: string;
  name: string;
  code: string;
  logoUrl?: string;
  isActive: boolean;
  baggagePolicy?: BaggagePolicy;
  cancellationTiers: CancellationTier[];
  policyVersion: number;
}

/** FLT-01 profile plus what the stored file turned out to be (P2 decides that). */
export interface AirlineLogoView extends AirlineView {
  logo: Pick<StoredMedia, 'mime' | 'sizeBytes' | 'createdAt'>;
}

/**
 * FLT-09: the tier with the highest `daysBefore` that still fits the days
 * remaining wins; below every threshold the refund is 0%.
 */
export function refundPercentFor(tiers: CancellationTier[], daysRemaining: number): number {
  let chosen: CancellationTier | undefined;
  for (const tier of tiers) {
    if (tier.daysBefore > daysRemaining) continue;
    if (!chosen || tier.daysBefore > chosen.daysBefore) chosen = tier;
  }
  return chosen ? chosen.refundPercent : 0;
}

@Injectable()
export class AirlinesService {
  constructor(
    @InjectModel(Airline.name) private readonly airlines: Model<AirlineDocument>,
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly media: MediaService,
  ) {}

  /** FLT-01: admin-only creation; tiers start empty and the policy version at 1. */
  async create(dto: CreateAirlineDto): Promise<AirlineView> {
    const code = dto.code.toUpperCase();
    if (await this.airlines.exists({ code })) {
      throw duplicateCode();
    }

    try {
      const airline = await this.airlines.create({
        name: dto.name,
        code,
        logoUrl: dto.logoUrl,
        isActive: dto.isActive ?? true,
        ...(dto.baggagePolicy ? { baggagePolicy: { ...dto.baggagePolicy } } : {}),
        cancellationTiers: [],
        policyVersion: 1,
      });
      return this.toView(airline);
    } catch (error) {
      if (isDuplicateKeyError(error)) throw duplicateCode();
      throw error;
    }
  }

  async getById(id: string): Promise<AirlineView> {
    return this.toView(await this.requireAirline(id));
  }

  /** FLT-01: the owning moderator edits the profile. */
  async update(id: string, dto: UpdateAirlineDto, auth: AuthContext): Promise<AirlineView> {
    const airline = await this.requireAirline(id);
    await this.assertOwner(airline, auth);

    if (dto.code !== undefined) {
      const code = dto.code.toUpperCase();
      if (await this.airlines.exists({ code, _id: { $ne: airline._id } })) {
        throw duplicateCode();
      }
      airline.code = code;
    }
    if (dto.name !== undefined) airline.name = dto.name;
    if (dto.logoUrl !== undefined) airline.logoUrl = dto.logoUrl;

    try {
      await airline.save();
    } catch (error) {
      if (isDuplicateKeyError(error)) throw duplicateCode();
      throw error;
    }
    return this.toView(airline);
  }

  /** FLT-04 / FLT-08: the extra-bag price is strictly positive on this route. */
  async setBaggagePolicy(
    id: string,
    dto: ExtraBaggagePolicyDto,
    auth: AuthContext,
  ): Promise<AirlineView> {
    const airline = await this.requireAirline(id);
    await this.assertOwner(airline, auth);

    airline.baggagePolicy = { ...dto };
    airline.policyVersion += 1;
    await airline.save();
    return this.toView(airline);
  }

  /** FLT-09: thresholds are unique and each is 0-100%. */
  async setCancellationPolicy(
    id: string,
    dto: SetCancellationPolicyDto,
    auth: AuthContext,
  ): Promise<AirlineView> {
    const airline = await this.requireAirline(id);
    await this.assertOwner(airline, auth);
    assertUniqueThresholds(dto.cancellationTiers);

    airline.cancellationTiers = dto.cancellationTiers.map((tier) => ({
      daysBefore: tier.daysBefore,
      refundPercent: tier.refundPercent,
    }));
    airline.policyVersion += 1;
    await airline.save();
    return this.toView(airline);
  }

  /**
   * FLT-01, GEN-08: the bytes and their rules (JPEG/PNG, 5 MB, one logo per
   * airline) belong to P2's MediaService; this lane only records the URL it
   * returns on the profile. If the profile write fails, the stored row goes
   * with it rather than leaving an orphan nobody can reach.
   */
  async setLogo(
    id: string,
    file: UploadedMediaFile | undefined,
    auth: AuthContext,
  ): Promise<AirlineLogoView> {
    const airline = await this.requireAirline(id);
    await this.assertOwner(airline, auth);

    const stored = await this.media.store(file, 'airline', airline._id);
    try {
      airline.logoUrl = stored.url;
      await airline.save();
    } catch (error) {
      await this.media.remove('airline', airline._id, stored._id).catch(() => undefined);
      throw error;
    }

    return {
      ...this.toView(airline),
      logo: {
        mime: stored.mime,
        sizeBytes: stored.sizeBytes,
        createdAt: stored.createdAt,
      },
    };
  }

  /** FLT-01 / GEN-08: removes the current logo so the moderator can upload a replacement. */
  async removeLogo(id: string, auth: AuthContext): Promise<{ deleted: true }> {
    const airline = await this.requireAirline(id);
    await this.assertOwner(airline, auth);

    const existingUrl = airline.logoUrl;
    if (existingUrl) {
      await this.media.removeByUrl('airline', airline._id, existingUrl);
      airline.logoUrl = undefined;
      await airline.save();
    }
    return { deleted: true };
  }

  /**
   * The session claims carry the role but not the provider binding, so the
   * owner is read from the user row on the write path.
   */
  async ownedAirlineId(auth: AuthContext): Promise<string> {
    if (auth.role !== 'moderator') {
      throw new AppError('FORBIDDEN', 'Only an airline moderator may do this.');
    }
    const user = await this.users.findById(auth.userId).lean().exec();
    if (!user || user.providerType !== 'airline' || !user.providerId) {
      throw new AppError('FORBIDDEN', 'This account is not bound to an airline.');
    }
    return String(user.providerId);
  }

  private async assertOwner(airline: AirlineDocument, auth: AuthContext): Promise<void> {
    const owned = await this.ownedAirlineId(auth);
    if (owned !== String(airline._id)) {
      throw new AppError('FORBIDDEN', 'You may only edit your own airline.');
    }
  }

  private async requireAirline(id: string): Promise<AirlineDocument> {
    const airline = await this.airlines.findById(parseObjectId(id, 'airlineId')).exec();
    if (!airline) throw new AppError('NOT_FOUND', 'Airline not found.');
    return airline;
  }

  private toView(airline: AirlineDocument): AirlineView {
    return {
      id: String(airline._id),
      name: airline.name,
      code: airline.code,
      logoUrl: airline.logoUrl,
      isActive: airline.isActive,
      baggagePolicy: airline.baggagePolicy,
      cancellationTiers: airline.cancellationTiers.map((tier) => ({
        daysBefore: tier.daysBefore,
        refundPercent: tier.refundPercent,
      })),
      policyVersion: airline.policyVersion,
    };
  }
}

function duplicateCode(): AppError {
  return new AppError('DUPLICATE', 'That airline code is already in use.', [
    { field: 'code', issue: 'must be unique' },
  ]);
}

function assertUniqueThresholds(tiers: Array<{ daysBefore: number }>): void {
  const seen = new Set<number>();
  for (const tier of tiers) {
    if (seen.has(tier.daysBefore)) {
      throw new AppError('VALIDATION_FAILED', 'Cancellation thresholds must be unique.', [
        { field: 'cancellationTiers', issue: `daysBefore ${tier.daysBefore} is duplicated` },
      ]);
    }
    seen.add(tier.daysBefore);
  }
}
