import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { requireBlogAuthor } from '@/features/blog/author-session';
import type { PersonalPost } from '@/features/blog/authoring-types';
import { PersonalPosts } from '@/features/blog/personal-posts';
import { serverApiFetch } from '@/lib/api/server';
import type { PagedResponse } from '@/lib/api/types';

export const metadata: Metadata = { title: 'My blog', robots: { index: false } };
export const dynamic = 'force-dynamic';

export default async function MyBlogPage({ searchParams }: PageProps<'/blog/mine'>) {
  const query = await searchParams;
  const requested = typeof query.page === 'string' ? Number(query.page) : 1;
  const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const returnTo = page === 1 ? '/blog/mine' : `/blog/mine?page=${page}`;
  const [, result] = await Promise.all([
    requireBlogAuthor(returnTo),
    serverApiFetch<PagedResponse<PersonalPost>>(`/api/posts/mine?page=${page}`),
  ]);
  if (!result.ok || !result.data) throw new Error('Could not load your posts.');
  const lastPage = Math.max(1, result.data.meta.totalPages);
  if (page > lastPage) redirect(lastPage === 1 ? '/blog/mine' : `/blog/mine?page=${lastPage}`);
  return <PersonalPosts posts={result.data} />;
}
