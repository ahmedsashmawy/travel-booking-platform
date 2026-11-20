import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';

import { TransactionRunner } from '../../src/common/transactions/transaction-runner.service';
import { Env } from '../../src/config/env';
import { Media } from '../../src/modules/media/schemas/media.schema';
import {
  MAX_MEDIA_BYTES,
  MAX_MEDIA_PER_OWNER,
  detectImageKind,
  isMediaOwnerType,
} from '../../src/modules/media/media.types';
import { MediaService } from '../../src/modules/media/media.service';

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('Media rules (GEN-08)', () => {
  it('accepts only JPEG and PNG by magic bytes, never by extension', () => {
    expect(detectImageKind(jpeg)).toEqual({ mime: 'image/jpeg', extension: 'jpg' });
    expect(detectImageKind(png)).toEqual({ mime: 'image/png', extension: 'png' });
    expect(detectImageKind(Buffer.from('GIF89a'))).toBeNull();
    expect(detectImageKind(Buffer.from([0xff, 0xd8]))).toBeNull();
    expect(detectImageKind(undefined)).toBeNull();
  });

  it('fixes the four owner types and the per-owner caps', () => {
    expect(isMediaOwnerType('hotel')).toBe(true);
    expect(isMediaOwnerType('airline')).toBe(true);
    expect(isMediaOwnerType('user')).toBe(false);
    expect(MAX_MEDIA_PER_OWNER).toEqual({ post: 5, activity: 5, hotel: 5, airline: 1 });
    expect(MAX_MEDIA_BYTES).toBe(5 * 1024 * 1024);
  });

  describe('MediaService.store validation', () => {
    const config = { get: jest.fn() } as unknown as ConfigService<Env>;
    const model = {} as Model<Media>;
    const transactions = {
      run: jest.fn(async (fn: (session: unknown) => Promise<unknown>) => fn({})),
    } as unknown as TransactionRunner;
    const service = new MediaService(model, transactions, config);
    const ownerId = new Types.ObjectId();

    it('rejects a missing file with UPLOAD_REJECTED', async () => {
      await expect(service.store(undefined, 'post', ownerId)).rejects.toMatchObject({
        code: 'UPLOAD_REJECTED',
        statusCode: 400,
      });
    });

    it('rejects a non-JPEG/PNG buffer with UPLOAD_REJECTED', async () => {
      const file = { buffer: Buffer.from('not an image'), size: 12 };
      await expect(service.store(file, 'hotel', ownerId)).rejects.toMatchObject({
        code: 'UPLOAD_REJECTED',
        statusCode: 400,
      });
    });

    it('rejects a file over 5 MB before any disk write', async () => {
      const file = { buffer: Buffer.alloc(MAX_MEDIA_BYTES + 1, 0xff), size: MAX_MEDIA_BYTES + 1 };
      await expect(service.store(file, 'hotel', ownerId)).rejects.toMatchObject({
        code: 'UPLOAD_REJECTED',
        statusCode: 400,
      });
    });
  });
});
