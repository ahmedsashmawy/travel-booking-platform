import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * posts, comments and likes — docs/design/data-model.md 21-23.
 * P7 owns all three; P2 reads and hides them for moderation (GEN-10).
 */
export const POST_STATUSES = ['draft', 'published'] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

/** ADR-0002: a bounded array, so a tag can never be an unbounded subdocument. */
export const MAX_TAGS = 5;
export const MAX_TAG_LENGTH = 30;
export const MAX_IMAGES = 5;
export const MAX_COMMENT_LENGTH = 500;

@Schema({ collection: 'posts', versionKey: false, timestamps: true })
export class Post {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  authorId: Types.ObjectId;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ required: true })
  body: string;

  @Prop({ required: true, type: [String], default: [] })
  tags: string[];

  @Prop({ type: [String], default: [] })
  images: string[];

  @Prop({ type: Types.ObjectId })
  itineraryId?: Types.ObjectId;

  @Prop({ required: true, enum: POST_STATUSES, default: 'draft' })
  status: PostStatus;

  @Prop({ required: true, type: Number, min: 0, default: 0 })
  likeCount: number;

  @Prop({ required: true, type: Number, min: 0, default: 0 })
  commentCount: number;

  /** likeCount + commentCount, stored because a sum cannot be indexed (BLG-09). */
  @Prop({ required: true, type: Number, min: 0, default: 0 })
  score: number;

  @Prop({ required: true, default: false })
  isHidden: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type PostDocument = HydratedDocument<Post>;

export const PostSchema = SchemaFactory.createForClass(Post);
PostSchema.index({ status: 1, score: -1, createdAt: -1 });
PostSchema.index({ authorId: 1, createdAt: -1 });
PostSchema.index({ tags: 1 });
PostSchema.index({ itineraryId: 1 });

@Schema({ collection: 'comments', versionKey: false, timestamps: true })
export class Comment {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Post' })
  postId: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  authorId: Types.ObjectId;

  @Prop({ required: true })
  body: string;

  @Prop({ required: true, default: false })
  isHidden: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type CommentDocument = HydratedDocument<Comment>;

export const CommentSchema = SchemaFactory.createForClass(Comment);
CommentSchema.index({ postId: 1, createdAt: 1 });
CommentSchema.index({ authorId: 1 });

@Schema({ collection: 'likes', versionKey: false })
export class Like {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Post' })
  postId: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId: Types.ObjectId;
}

export type LikeDocument = HydratedDocument<Like>;

export const LikeSchema = SchemaFactory.createForClass(Like);
/** One like per user per post; the duplicate key is the refusal (BLG-06). */
LikeSchema.index({ postId: 1, userId: 1 }, { unique: true });
