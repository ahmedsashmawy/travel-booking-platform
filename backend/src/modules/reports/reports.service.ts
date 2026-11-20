import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, FilterQuery, Model, Types } from 'mongoose';

import { AuthContext } from '../../common/auth/auth.decorators';
import { AppError } from '../../common/errors/app-error';
import { Paginated, paginate } from '../../common/pagination/pagination';
import { parseObjectId } from '../../common/validation/object-id';
import { TransactionRunner } from '../../common/transactions/transaction-runner.service';
import { AuditWriter } from '../audit/audit-writer.service';
import { Report } from './schemas/report.schema';
import {
  CONTENT_COLLECTIONS,
  CONTENT_LABELS,
  REPORT_DECISION_STATUS,
  REPORT_TARGET_TYPES,
  ReportTargetType,
} from './report.types';
import {
  ContentActionView,
  CreateReportDto,
  ReportReporterView,
  ReportTargetView,
  ReportView,
  ReportsQueryDto,
  ResolveReportDto,
} from './dto/reports.dto';

type ReportRow = Pick<
  Report,
  | '_id'
  | 'reporterId'
  | 'targetType'
  | 'targetId'
  | 'reason'
  | 'status'
  | 'resolvedBy'
  | 'resolvedAt'
  | 'createdAt'
>;

interface TargetRow {
  _id: Types.ObjectId;
  title?: string;
  body?: string;
  comment?: string;
  rating?: number;
}

interface ReporterRow {
  _id: Types.ObjectId;
  name?: string;
  email?: string;
}

interface RemovedContent {
  hotelId?: Types.ObjectId;
  postId?: Types.ObjectId;
}

interface RatingAggregate {
  _id: null;
  count: number;
  avg: number;
}

/**
 * Reports and moderation (P2, GEN-09 and GEN-10).
 * - Intake validates the target exists; the unique {reporterId,targetType,targetId} index
 *   is the "at most once per item" rule, and a race becomes the same 409 DUPLICATE.
 * - Hiding or deleting a review recalculates the parent hotel's rating aggregates;
 *   deleting a comment decrements the parent post's commentCount and score (PLAN.md 6).
 * - Every decision is conditional on status 'open' in one transaction with its audit row.
 */
@Injectable()
export class ReportsService {
  constructor(
    @InjectModel(Report.name) private readonly reports: Model<Report>,
    @InjectConnection() private readonly connection: Connection,
    private readonly transactions: TransactionRunner,
    private readonly audit: AuditWriter,
  ) {}

  async create(reporter: AuthContext, dto: CreateReportDto): Promise<ReportView> {
    const reporterId = parseObjectId(reporter.userId, 'userId');
    const targetId = parseObjectId(dto.targetId, 'targetId');
    const filter: Record<string, unknown> = { _id: targetId, isHidden: { $ne: true } };
    if (dto.targetType === 'post') filter.status = 'published';
    if (dto.targetType === 'itinerary') filter.visibility = 'public';
    const target = await this.connection
      .collection<{ _id: Types.ObjectId; authorId?: Types.ObjectId; userId?: Types.ObjectId }>(
        CONTENT_COLLECTIONS[dto.targetType],
      )
      .findOne(filter, { projection: { _id: 1, authorId: 1, userId: 1 } });
    if (!target) throw new AppError('NOT_FOUND', `${CONTENT_LABELS[dto.targetType]} not found.`);
    if (dto.targetType === 'post' || dto.targetType === 'itinerary') {
      const ownerId = dto.targetType === 'post' ? target.authorId : target.userId;
      const owner = ownerId
        ? await this.connection
            .collection<{ status?: string }>('users')
            .findOne({ _id: ownerId }, { projection: { status: 1 } })
        : null;
      if (owner?.status === 'deactivated') {
        throw new AppError('NOT_FOUND', `${CONTENT_LABELS[dto.targetType]} not found.`);
      }
    }

    const already = await this.reports.exists({
      reporterId,
      targetType: dto.targetType,
      targetId,
    });
    if (already) {
      throw new AppError('DUPLICATE', 'You have already reported this item.', [
        { field: 'targetId', issue: 'has already been reported by you' },
      ]);
    }

    let created: ReportRow;
    try {
      const [row] = await this.reports.create([
        {
          reporterId,
          targetType: dto.targetType,
          targetId,
          reason: dto.reason,
          status: 'open',
        },
      ]);
      created = row as ReportRow;
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new AppError('DUPLICATE', 'You have already reported this item.', [
          { field: 'targetId', issue: 'has already been reported by you' },
        ]);
      }
      throw error;
    }

    const [view] = await this.toViews([created]);
    return view;
  }

  async list(query: ReportsQueryDto): Promise<Paginated<ReportView>> {
    const filter: FilterQuery<Report> = { status: query.status ?? 'open' };
    if (query.targetType) filter.targetType = query.targetType;

    const page = await paginate<Report>(this.reports, filter, query.page, { createdAt: -1 });
    return { data: await this.toViews(page.data as unknown as ReportRow[]), meta: page.meta };
  }

  async resolve(admin: AuthContext, id: Types.ObjectId, dto: ResolveReportDto): Promise<ReportView> {
    const nextStatus = REPORT_DECISION_STATUS[dto.action];
    const actorId = parseObjectId(admin.userId, 'userId');

    const row = await this.transactions.run(async (session) => {
      const current = (await this.reports.findById(id).session(session).lean().exec()) as ReportRow | null;
      if (!current) throw new AppError('NOT_FOUND', 'Report not found.');
      if (current.status === nextStatus) return current;
      if (current.status !== 'open') {
        throw new AppError('VERSION_CONFLICT', 'The report has already been resolved.', [
          { currentStatus: current.status },
        ]);
      }

      if (dto.action === 'hide') {
        await this.setHidden(current.targetType, current.targetId, session);
      } else if (dto.action === 'delete') {
        const removed = await this.removeContent(current.targetType, current.targetId, session);
        await this.closeSiblingReports(current.targetType, current.targetId, id, actorId, session);
        if (removed) {
          await this.audit.record(
            actorId,
            'content_deleted',
            current.targetType,
            current.targetId,
            { contentType: current.targetType, via: 'report' },
            { session },
          );
        }
      }

      const updated = (await this.reports
        .findOneAndUpdate(
          { _id: id, status: 'open' },
          { $set: { status: nextStatus, resolvedBy: actorId, resolvedAt: new Date() } },
          { new: true, session },
        )
        .lean()
        .exec()) as ReportRow | null;
      if (!updated) {
        throw new AppError('VERSION_CONFLICT', 'The report changed while you were acting on it.', [
          { currentStatus: 'open' },
        ]);
      }

      await this.audit.record(
        actorId,
        'report_decided',
        'report',
        id,
        { decision: nextStatus, contentType: current.targetType },
        { session },
      );
      return updated;
    });

    const [view] = await this.toViews([row]);
    return view;
  }

  async hideContent(type: ReportTargetType, id: Types.ObjectId): Promise<ContentActionView> {
    await this.transactions.run(async (session) => {
      await this.setHidden(type, id, session);
    });
    return { _id: id.toString(), type, isHidden: true };
  }

  async deleteContent(
    admin: AuthContext,
    type: ReportTargetType,
    id: Types.ObjectId,
  ): Promise<ContentActionView> {
    const actorId = parseObjectId(admin.userId, 'userId');
    await this.transactions.run(async (session) => {
      const removed = await this.removeContent(type, id, session);
      if (!removed) throw new AppError('NOT_FOUND', `${CONTENT_LABELS[type]} not found.`);
      await this.closeSiblingReports(type, id, undefined, actorId, session);
      await this.audit.record(actorId, 'content_deleted', type, id, { contentType: type }, { session });
    });
    return { _id: id.toString(), type, deleted: true };
  }

  /** Hide the item and recompute aggregates for the content types that have them. */
  private async setHidden(
    type: ReportTargetType,
    id: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    const collection = this.connection.collection(CONTENT_COLLECTIONS[type]);
    let hotelId: Types.ObjectId | undefined;
    let postId: Types.ObjectId | undefined;
    if (type === 'review') {
      const review = await collection.findOne<{ hotelId?: Types.ObjectId }>(
        { _id: id },
        { projection: { hotelId: 1 }, session },
      );
      hotelId = review?.hotelId;
    } else if (type === 'comment') {
      const comment = await collection.findOne<{ postId?: Types.ObjectId }>(
        { _id: id },
        { projection: { postId: 1 }, session },
      );
      postId = comment?.postId;
    }
    const result = await collection.updateOne({ _id: id }, { $set: { isHidden: true } }, { session });
    if (result.matchedCount === 0) throw new AppError('NOT_FOUND', `${CONTENT_LABELS[type]} not found.`);
    if (type === 'review' && hotelId) await this.recalculateHotelRating(hotelId, session);
    if (type === 'comment' && postId) await this.recalculatePostCounters(postId, session);
  }

  /** Delete the item, then cascade children or apply the parent-counter side effect. */
  private async removeContent(
    type: ReportTargetType,
    id: Types.ObjectId,
    session?: ClientSession,
  ): Promise<RemovedContent | null> {
    const removed = await this.connection
      .collection(CONTENT_COLLECTIONS[type])
      .findOneAndDelete({ _id: id }, { session });
    if (!removed) return null;

    const doc = removed as RemovedContent;
    if (type === 'post') {
      await Promise.all([
        this.connection.collection('comments').deleteMany({ postId: id }, { session }),
        this.connection.collection('likes').deleteMany({ postId: id }, { session }),
      ]);
    } else if (type === 'review' && doc.hotelId) {
      await this.recalculateHotelRating(doc.hotelId, session);
    } else if (type === 'comment' && doc.postId) {
      await this.recalculatePostCounters(doc.postId, session);
    }
    return doc;
  }

  private async closeSiblingReports(
    targetType: ReportTargetType,
    targetId: Types.ObjectId,
    excludeReportId: Types.ObjectId | undefined,
    actorId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    await this.reports.updateMany(
      {
        targetType,
        targetId,
        status: 'open',
        ...(excludeReportId ? { _id: { $ne: excludeReportId } } : {}),
      },
      { $set: { status: 'removed', resolvedBy: actorId, resolvedAt: new Date() } },
      { session },
    );
  }

  /** PLAN.md 6: ratingAvg / ratingCount exclude hidden and deleted reviews. */
  private async recalculateHotelRating(
    hotelId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    const [stats] = await this.connection
      .collection('reviews')
      .aggregate<RatingAggregate>(
        [
          { $match: { hotelId, isHidden: { $ne: true } } },
          { $group: { _id: null, count: { $sum: 1 }, avg: { $avg: '$rating' } } },
        ],
        { session },
      )
      .toArray();
    const ratingAvg = stats?.avg ? Math.round(stats.avg * 100) / 100 : 0;
    await this.connection
      .collection('hotels')
      .updateOne(
        { _id: hotelId },
        { $set: { ratingCount: stats?.count ?? 0, ratingAvg } },
        { session },
      );
  }

  /** Recomputes commentCount from visible comments and updates the stored post score. */
  private async recalculatePostCounters(
    postId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    const post = await this.connection
      .collection('posts')
      .findOne<{ likeCount?: number }>(
        { _id: postId },
        { projection: { likeCount: 1 }, session },
      );
    if (!post) return;
    const commentCount = await this.connection
      .collection('comments')
      .countDocuments({ postId, isHidden: { $ne: true } }, { session });
    const likeCount = post.likeCount ?? 0;
    await this.connection
      .collection('posts')
      .updateOne(
        { _id: postId },
        { $set: { commentCount, score: likeCount + commentCount } },
        { session },
      );
  }

  private async toViews(rows: ReportRow[]): Promise<ReportView[]> {
    if (rows.length === 0) return [];

    const reporterIds = uniqueIds(rows.map((row) => row.reporterId));
    const reporterRows = (await this.connection
      .collection('users')
      .find({ _id: { $in: reporterIds } })
      .project({ name: 1, email: 1 })
      .toArray()) as ReporterRow[];
    const reporters = new Map(reporterRows.map((row) => [row._id.toString(), row]));

    const targets = new Map<string, ReportTargetView>();
    for (const type of REPORT_TARGET_TYPES) {
      const ids = uniqueIds(rows.filter((row) => row.targetType === type).map((row) => row.targetId));
      if (ids.length === 0) continue;
      const docs = await this.connection
        .collection(CONTENT_COLLECTIONS[type])
        .find({ _id: { $in: ids } })
        .project({ title: 1, body: 1, comment: 1, rating: 1 })
        .toArray();
      for (const doc of docs as TargetRow[]) {
        const preview = previewOf(type, doc);
        targets.set(`${type}:${doc._id.toString()}`, {
          _id: doc._id.toString(),
          type,
          exists: true,
          ...(preview ? { preview } : {}),
        });
      }
    }
    for (const row of rows) {
      const key = `${row.targetType}:${row.targetId.toString()}`;
      if (!targets.has(key)) {
        targets.set(key, { _id: row.targetId.toString(), type: row.targetType, exists: false });
      }
    }

    return rows.map((row) => {
      const reporter = reporters.get(row.reporterId.toString());
      return {
        _id: row._id.toString(),
        reporter: {
          _id: row.reporterId.toString(),
          name: reporter?.name ?? '',
          email: reporter?.email ?? '',
        } as ReportReporterView,
        targetType: row.targetType,
        targetId: row.targetId.toString(),
        target: targets.get(`${row.targetType}:${row.targetId.toString()}`)!,
        reason: row.reason,
        status: row.status,
        ...(row.resolvedBy ? { resolvedBy: row.resolvedBy.toString() } : {}),
        ...(row.resolvedAt ? { resolvedAt: row.resolvedAt.toISOString() } : {}),
        createdAt: row.createdAt.toISOString(),
      } satisfies ReportView;
    });
  }
}

function uniqueIds(ids: Types.ObjectId[]): Types.ObjectId[] {
  return [...new Map(ids.map((id) => [id.toString(), id])).values()];
}

function previewOf(type: ReportTargetType, doc: TargetRow): string | undefined {
  const raw =
    type === 'comment'
      ? doc.body
      : type === 'review'
        ? (doc.comment ?? (doc.rating === undefined ? undefined : `${doc.rating}/5`))
        : doc.title;
  if (raw === undefined || raw === null) return undefined;
  const text = String(raw).replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}
