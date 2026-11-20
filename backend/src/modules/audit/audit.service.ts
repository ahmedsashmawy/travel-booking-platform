import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';

import { buildDateRangeFilter } from '../../common/dates/date-range';
import { Paginated, paginate } from '../../common/pagination/pagination';
import { AuditLog } from '../../database/schemas/audit-log.schema';
import { AuditLogQueryDto } from './dto/audit.dto';
import { AuditLogRow, AuditLogView, toAuditLogView } from './audit.view';

/** GEN-07 read surface over P1's AuditWriter and audit_logs schema. Append-only. */
@Injectable()
export class AuditService {
  constructor(@InjectModel(AuditLog.name) private readonly logs: Model<AuditLog>) {}

  async list(query: AuditLogQueryDto): Promise<Paginated<AuditLogView>> {
    const filter: FilterQuery<AuditLog> = {};
    // Schemas declare `type: Types.ObjectId`; filter with ObjectId instances, never
    // raw hex strings, or the equality check silently matches nothing.
    if (query.actorId) filter.actorId = new Types.ObjectId(query.actorId);
    if (query.action) filter.action = query.action;
    if (query.targetType) filter.targetType = query.targetType;

    const createdAt = buildDateRangeFilter(query.from, query.to);
    if (createdAt) filter.createdAt = createdAt;

    const page = await paginate<AuditLog>(this.logs, filter, query.page, { createdAt: -1 });
    return {
      data: (page.data as unknown as AuditLogRow[]).map(toAuditLogView),
      meta: page.meta,
    };
  }
}
