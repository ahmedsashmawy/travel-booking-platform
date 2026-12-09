import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/ssr';
import { FeedResults, pageNumber } from '@/features/blog/feed-results';
import type { PostSummary } from '@/features/blog/post-summary';
import { serverApiFetch } from '@/lib/api/server';
import type { PagedResponse } from '@/lib/api/types';

export async function generateMetadata({ params }: PageProps<'/tags/[tag]'>): Promise<Metadata> {
  const { tag } = await params;
  return { title: `Stories tagged #${tag}` };
}

export default async function TagPage({ params, searchParams }: PageProps<'/tags/[tag]'>) {
  const [{ tag }, query] = await Promise.all([params, searchParams]);
  if (!tag.trim() || tag.length > 30) notFound();
  const response = await serverApiFetch<PagedResponse<PostSummary>>(`/api/tags/${encodeURIComponent(tag)}/posts?page=${pageNumber(query.page)}`);
  if (response.status === 404) notFound();
  if (!response.data) throw new Error('Tagged stories could not be loaded.');

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 sm:px-6 lg:py-12">
      <Link href="/blog" className="inline-flex min-h-8 items-center gap-2 text-sm text-primary hover:underline"><ArrowLeftIcon aria-hidden />All stories</Link>
      <h1 className="wrap-anywhere font-display text-4xl tracking-tight sm:text-5xl">Stories tagged #{tag}</h1>
      <FeedResults results={response.data} filtered />
    </div>
  );
}
