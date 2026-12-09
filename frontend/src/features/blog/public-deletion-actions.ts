'use server';

import { revalidatePath } from 'next/cache';
import { serverApiFetch } from '@/lib/api/server';
import type { ApiErrorEnvelope, UserProfile } from '@/lib/api/types';
import type { PostDetail } from './detail-types';

const objectId = /^[0-9a-f]{24}$/i;

function notFound(message: string): ApiErrorEnvelope {
  return { statusCode: 404, error: 'NOT_FOUND', message, details: [] };
}

export async function deletePublishedPost(postId: string): Promise<ApiErrorEnvelope | null> {
  if (!objectId.test(postId)) return notFound('Post not found.');

  const session = await serverApiFetch<Pick<UserProfile, 'id'>>('/api/auth/me');
  if (session.error) return session.error;
  if (!session.data?.id) throw new Error('Unable to identify the post owner.');

  // Nest deletes only posts owned by the authenticated user.
  const deletion = await serverApiFetch(`/api/posts/${postId}`, { method: 'DELETE' });
  if (deletion.error) return deletion.error;

  revalidatePath(`/blog/${postId}`);
  revalidatePath(`/authors/${session.data.id}`);
  revalidatePath('/blog/mine');
  return null;
}

export async function deletePublishedComment(postId: string, commentId: string): Promise<ApiErrorEnvelope | null> {
  if (!objectId.test(postId) || !objectId.test(commentId)) return notFound('Comment not found.');

  // The comment DELETE response omits its parent. Verify membership before using the
  // supplied post ID for invalidation. Nest enforces comment ownership on DELETE.
  const post = await serverApiFetch<Pick<PostDetail, 'comments'>>(`/api/posts/${postId}`);
  if (post.error) return post.error;
  if (!post.data?.comments.some((item) => item.id === commentId)) return notFound('Comment not found.');

  const deletion = await serverApiFetch(`/api/comments/${commentId}`, { method: 'DELETE' });
  if (deletion.error) return deletion.error;

  revalidatePath(`/blog/${postId}`);
  return null;
}
