import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const AUDIT_ACTIONS = [
  'account_suspended',
  'content_deleted',
  'provider_deactivated',
  'moderator_created',
  'admin_password_reset',
  'report_decided',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type AuditMetadata = Record<string, string | number | boolean | null>;

/**
 * audit_logs - docs/design/data-model.md section 27 and docs/design/modules.md 8.
 * Append-only. The six actions are fixed; metadata never carries a secret.
 */
@Schema({ collection: 'audit_logs' })
export class AuditLog {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  actorId: Types.ObjectId;

  @Prop({ required: true, enum: AUDIT_ACTIONS })
  action: AuditAction;

  @Prop({ required: true })
  targetType: string;

  @Prop({ required: true, type: Types.ObjectId })
  targetId: Types.ObjectId;

  @Prop({ required: true, type: Object })
  metadata: AuditMetadata;

  @Prop({ required: true, type: Date })
  createdAt: Date;
}

export type AuditLogDocument = HydratedDocument<AuditLog>;

export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);
AuditLogSchema.index({ createdAt: 1 });
AuditLogSchema.index({ actorId: 1, createdAt: -1 });
AuditLogSchema.index({ action: 1, createdAt: -1 });
AuditLogSchema.index({ targetType: 1, createdAt: -1 });