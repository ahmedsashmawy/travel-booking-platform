import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { Model, Types } from 'mongoose';

import { AppError } from '../../common/errors/app-error';
import { parseObjectId } from '../../common/validation/object-id';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { Env } from '../../config/env';
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_PER_OWNER,
  MediaOwnerType,
  UploadedMediaFile,
  detectImageKind,
  isMediaOwnerType,
} from './media.types';
import { Media } from './schemas/media.schema';

export interface StoredMedia {
  _id: string;
  ownerType: MediaOwnerType;
  ownerId: string;
  url: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
}

/**
 * MediaService (P2, GEN-08). Its whole job: magic-byte validation, the 5 MB cap, the
 * per-owner count cap, storage under UPLOAD_DIR and the served URL. P3/P5/P7/P8 call
 * this and add no validation of their own, so there is one validator and one behaviour.
 */
@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    @InjectModel(Media.name) private readonly media: Model<Media>,
    private readonly transactions: TransactionRunner,
    private readonly config: ConfigService<Env>,
  ) {}

  async store(
    file: UploadedMediaFile | undefined,
    ownerType: MediaOwnerType,
    ownerId: Types.ObjectId | string,
  ): Promise<StoredMedia> {
    if (!isMediaOwnerType(ownerType)) throw new TypeError(`Unknown media owner "${ownerType}"`);
    const owner = parseObjectId(ownerId, 'ownerId');

    if (!file?.buffer || file.buffer.length === 0) {
      throw new AppError('UPLOAD_REJECTED', 'No file was uploaded.', [
        { field: 'file', issue: 'is required' },
      ]);
    }
    const maxMb = this.config.get<number>('MAX_UPLOAD_MB');
    const maxBytes = typeof maxMb === 'number' && maxMb > 0 ? maxMb * 1024 * 1024 : MAX_MEDIA_BYTES;
    const sizeBytes = file.size || file.buffer.length;
    if (sizeBytes > maxBytes || file.buffer.length > maxBytes) {
      throw new AppError('UPLOAD_REJECTED', `Images must be ${Math.round(maxBytes / (1024 * 1024))} MB or smaller.`, [
        { field: 'file', issue: `must be ${Math.round(maxBytes / (1024 * 1024))} MB or smaller`, limitBytes: maxBytes },
      ]);
    }
    const kind = detectImageKind(file.buffer);
    if (!kind) {
      throw new AppError('UPLOAD_REJECTED', 'Only JPEG and PNG images are accepted.', [
        { field: 'file', issue: 'must be JPEG or PNG', accepted: 'image/jpeg, image/png' },
      ]);
    }

    const name = `${Date.now()}-${randomBytes(6).toString('hex')}.${kind.extension}`;
    const directory = join(this.uploadRoot(), ownerType, owner.toString());
    const absolutePath = join(directory, name);
    const baseUrl = (this.config.get<string>('APP_BASE_URL') ?? 'http://localhost:3000').replace(/\/+$/, '');
    const url = `${baseUrl}/uploads/${ownerType}/${owner.toString()}/${name}`;

    await mkdir(directory, { recursive: true });
    await writeFile(absolutePath, file.buffer);

    try {
      const created = await this.transactions.run(async (session) => {
        const cap = MAX_MEDIA_PER_OWNER[ownerType];
        const used = await this.media.countDocuments({ ownerType, ownerId: owner }, { session });
        if (used >= cap) {
          throw new AppError(
            'UPLOAD_REJECTED',
            ownerType === 'airline'
              ? 'An airline can have only one logo.'
              : `A ${ownerType} can have at most ${cap} images.`,
            [{ field: 'file', issue: `at most ${cap} per ${ownerType}`, limit: cap, used }],
          );
        }
        const [row] = await this.media.create(
          [{ ownerType, ownerId: owner, url, mime: kind.mime, sizeBytes: file.buffer.length }],
          { session },
        );
        return row;
      });
      return toStoredMedia(created);
    } catch (error) {
      await unlink(absolutePath).catch(() => undefined);
      throw error;
    }
  }

  /** DELETE handlers: the row and the file go together; someone else's id is a 404. */
  async remove(
    ownerType: MediaOwnerType,
    ownerId: Types.ObjectId | string,
    mediaId: Types.ObjectId | string,
  ): Promise<void> {
    if (!isMediaOwnerType(ownerType)) throw new TypeError(`Unknown media owner "${ownerType}"`);
    const owner = parseObjectId(ownerId, 'ownerId');
    const id = parseObjectId(mediaId, 'mediaId');

    const row = await this.media
      .findOneAndDelete({ _id: id, ownerType, ownerId: owner })
      .lean()
      .exec();
    if (!row) throw new AppError('NOT_FOUND', 'Image not found.');

    await this.removeFile(ownerType, owner, row.url);
  }

  /**
   * Blog images are addressed by URL, not media id. A URL with no row is not an
   * error: seeded or pre-media rows still have to stay removable from a post.
   */
  async removeByUrl(
    ownerType: MediaOwnerType,
    ownerId: Types.ObjectId | string,
    url: string,
  ): Promise<void> {
    if (!isMediaOwnerType(ownerType)) throw new TypeError(`Unknown media owner "${ownerType}"`);
    const owner = parseObjectId(ownerId, 'ownerId');

    const row = await this.media
      .findOneAndDelete({ ownerType, ownerId: owner, url })
      .lean()
      .exec();
    if (!row) return;

    await this.removeFile(ownerType, owner, row.url);
  }

  /** The owner's images in upload order; empty is an empty array, never a 404. */
  async urlsFor(ownerType: MediaOwnerType, ownerId: Types.ObjectId | string): Promise<string[]> {
    if (!isMediaOwnerType(ownerType)) throw new TypeError(`Unknown media owner "${ownerType}"`);
    const rows = await this.media
      .find({ ownerType, ownerId: parseObjectId(ownerId, 'ownerId') })
      .sort({ createdAt: 1 })
      .select('url')
      .lean()
      .exec();
    return rows.map((row) => row.url);
  }

  async countFor(ownerType: MediaOwnerType, ownerId: Types.ObjectId | string): Promise<number> {
    if (!isMediaOwnerType(ownerType)) throw new TypeError(`Unknown media owner "${ownerType}"`);
    return this.media.countDocuments({
      ownerType,
      ownerId: parseObjectId(ownerId, 'ownerId'),
    });
  }

  private async removeFile(
    ownerType: MediaOwnerType,
    owner: Types.ObjectId,
    url: string,
  ): Promise<void> {
    const name = basename(new URL(url).pathname);
    const absolutePath = join(this.uploadRoot(), ownerType, owner.toString(), name);
    await unlink(absolutePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        this.logger.warn(`Media row for ${owner.toString()} deleted but its file stayed: ${error.message}`);
      }
    });
  }

  private uploadRoot(): string {
    return resolve(process.cwd(), this.config.get<string>('UPLOAD_DIR') ?? './uploads');
  }
}

function toStoredMedia(row: Media): StoredMedia {
  return {
    _id: row._id.toString(),
    ownerType: row.ownerType,
    ownerId: row.ownerId.toString(),
    url: row.url,
    mime: row.mime,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
  };
}
