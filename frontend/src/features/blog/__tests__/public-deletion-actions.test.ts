import { revalidatePath } from 'next/cache';
import { beforeEach, expect, it, vi } from 'vitest';
import { serverApiFetch } from '@/lib/api/server';
import { deletePublishedComment, deletePublishedPost } from '../public-deletion-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api/server', () => ({ serverApiFetch: vi.fn() }));

const request = vi.mocked(serverApiFetch);
const id = '64fbba1f1d8ed9a0d39ed421';
const commentId = '64fbba1f1d8ed9a0d39ed422';
const user = { ok: true, data: { id: 'author-id' }, status: 200, error: null };
const notFound = { statusCode: 404, error: 'NOT_FOUND', message: 'Post not found.', details: [] };

beforeEach(() => {
  vi.resetAllMocks();
});

it('purges the cached post and public author page after the owner deletes the post', async () => {
  request.mockResolvedValueOnce(user).mockResolvedValueOnce({
    ok: true, data: { success: true }, status: 200, error: null,
  });
  await expect(deletePublishedPost(id)).resolves.toBeNull();
  expect(request).toHaveBeenNthCalledWith(1, '/api/auth/me');
  expect(request).toHaveBeenNthCalledWith(2, `/api/posts/${id}`, { method: 'DELETE' });
  expect(revalidatePath).toHaveBeenCalledWith(`/blog/${id}`);
  expect(revalidatePath).toHaveBeenCalledWith('/authors/author-id');
  expect(revalidatePath).toHaveBeenCalledWith('/blog/mine');
});

it('propagates an ownership failure without invalidating unrelated content', async () => {
  request.mockResolvedValueOnce(user).mockResolvedValueOnce({
    ok: false, data: null, status: 404, error: notFound,
  });
  await expect(deletePublishedPost(id)).resolves.toEqual(notFound);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('rejects invalid post identifiers before looking up a session or modifying data', async () => {
  await expect(deletePublishedPost('../mine')).resolves.toMatchObject({ statusCode: 404 });
  expect(request).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('purges the right post when the backend confirms a member comment was removed', async () => {
  request.mockResolvedValueOnce({
    ok: true, data: { comments: [{ id: commentId }] }, status: 200, error: null,
  }).mockResolvedValueOnce({
    ok: true, data: { success: true }, status: 200, error: null,
  });
  await expect(deletePublishedComment(id, commentId)).resolves.toBeNull();
  expect(request).toHaveBeenNthCalledWith(1, `/api/posts/${id}`);
  expect(request).toHaveBeenNthCalledWith(2, `/api/comments/${commentId}`, { method: 'DELETE' });
  expect(revalidatePath).toHaveBeenCalledExactlyOnceWith(`/blog/${id}`);
});

it('does not remove a comment or invalidate when the supplied post is unrelated', async () => {
  request.mockResolvedValueOnce({
    ok: true, data: { comments: [] }, status: 200, error: null,
  });
  await expect(deletePublishedComment(id, commentId)).resolves.toMatchObject({ statusCode: 404 });
  expect(request).toHaveBeenCalledTimes(1);
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps the cached post on a rejected comment deletion', async () => {
  request.mockResolvedValueOnce({
    ok: true, data: { comments: [{ id: commentId }] }, status: 200, error: null,
  }).mockResolvedValueOnce({
    ok: false, data: null, status: 404, error: notFound,
  });
  await expect(deletePublishedComment(id, commentId)).resolves.toEqual(notFound);
  expect(revalidatePath).not.toHaveBeenCalled();
});
