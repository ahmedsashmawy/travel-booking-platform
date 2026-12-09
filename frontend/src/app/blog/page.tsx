import type { Metadata } from 'next';
import Link from 'next/link';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/ssr';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FeedResults, pageNumber } from '@/features/blog/feed-results';
import type { PostSummary } from '@/features/blog/post-summary';
import { serverApiFetch } from '@/lib/api/server';
import type { PagedResponse } from '@/lib/api/types';

export const metadata: Metadata = { title: 'Traveler stories' };

function filterValue(value: string | string[] | undefined, maxLength: number) {
  return (Array.isArray(value) ? value[0] : value)?.trim().slice(0, maxLength) || '';
}

export default async function BlogPage({ searchParams }: PageProps<'/blog'>) {
  const filters = await searchParams;
  const q = filterValue(filters.q, 120);
  const tag = filterValue(filters.tag, 30);
  const query = new URLSearchParams({ page: String(pageNumber(filters.page)) });
  if (q) query.set('q', q);
  if (tag) query.set('tag', tag);

  const [posts, tags] = await Promise.all([
    serverApiFetch<PagedResponse<PostSummary>>(`/api/posts?${query}`),
    serverApiFetch<PagedResponse<{ tag: string; postCount: number }>>('/api/tags?page=1'),
  ]);
  if (!posts.data) throw new Error('Stories could not be loaded.');

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 sm:px-6 lg:py-12">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="font-display text-4xl tracking-tight sm:text-5xl">Traveler stories</h1>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link href="/blog/mine">My stories</Link></Button>
          <Button asChild><Link href="/blog/new">Write a story</Link></Button>
        </div>
      </header>
      <form role="search" action="/blog" method="get" key={JSON.stringify([q, tag])} className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="min-w-0 basis-full space-y-2 sm:flex-1">
          <Label htmlFor="story-keyword">Search stories</Label>
          <Input id="story-keyword" type="search" name="q" maxLength={120} defaultValue={q} placeholder="Title, tag, or author" />
        </div>
        <div className="min-w-0 flex-1 space-y-2 sm:flex-none">
          <Label htmlFor="story-tag">Tag</Label>
          <Input id="story-tag" name="tag" list="story-tags" defaultValue={tag} maxLength={30} placeholder="Any tag" />
          <datalist id="story-tags">{tags.data?.data.map((item) => <option key={item.tag} value={item.tag} />)}</datalist>
        </div>
        <Button type="submit"><MagnifyingGlassIcon aria-hidden />Search</Button>
        {(q || tag) && <Button asChild variant="ghost"><Link href="/blog">Clear filters</Link></Button>}
      </form>
      {!!tags.data?.data.length && (
        <nav aria-label="Popular tags" className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className="text-sm font-medium">Browse tags</span>
          {tags.data.data.map((item) => <Link key={item.tag} href={`/tags/${encodeURIComponent(item.tag)}`} className="inline-flex min-h-7 items-center gap-1 wrap-anywhere text-sm text-primary hover:underline">#{item.tag} <span className="text-xs text-muted-foreground">({item.postCount})</span></Link>)}
        </nav>
      )}
      <FeedResults results={posts.data} filtered={Boolean(q || tag)} />
    </div>
  );
}
