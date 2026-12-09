import type { Metadata } from 'next';
import { PostComposer } from '@/features/blog/post-composer';
import { requireBlogAuthor } from '@/features/blog/author-session';

export const metadata: Metadata = { title: 'Write a post', robots: { index: false } };
export const dynamic = 'force-dynamic';

export default async function NewPostPage() {
  await requireBlogAuthor('/blog/new');
  return <PostComposer />;
}
