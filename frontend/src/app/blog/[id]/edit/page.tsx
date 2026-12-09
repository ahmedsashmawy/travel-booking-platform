import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireBlogAuthor } from '@/features/blog/author-session';
import type { EditablePost } from '@/features/blog/authoring-types';
import { PostComposer } from '@/features/blog/post-composer';
import { serverApiFetch } from '@/lib/api/server';

export const metadata: Metadata = { title: 'Edit post', robots: { index: false } };
export const dynamic = 'force-dynamic';

export default async function EditPostPage({ params }: PageProps<'/blog/[id]/edit'>) {
  const { id } = await params;
  if (!/^[0-9a-f]{24}$/.test(id)) notFound();
  const [owner, response] = await Promise.all([
    requireBlogAuthor(`/blog/${id}/edit`),
    serverApiFetch<EditablePost>(`/api/posts/${id}`),
  ]);
  if (response.status === 404 || response.status === 403) notFound();
  if (!response.ok || !response.data) throw new Error('Could not load your post.');
  if (response.data.author.id !== owner.id) notFound();
  const { title, body, tags, images, status } = response.data;
  return <PostComposer key={id} post={{ id, title, body, tags, images, status }} />;
}
