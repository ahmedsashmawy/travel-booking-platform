import { EmptyState } from '@/components/shared/empty-state';
import { type PagedResponse } from '@/lib/api/types';
import { FeedPagination } from './feed-pagination';
import { PostList } from './post-list';
import type { PostSummary } from './post-summary';

export function pageNumber(value?: string | string[]) {
  const number = Number(Array.isArray(value) ? value[0] : value);
  return Number.isSafeInteger(number) && number > 0 ? number : 1;
}

export function FeedResults({ results, filtered = false }: {
  results: PagedResponse<PostSummary>;
  filtered?: boolean;
}) {
  return (
    <section aria-label="Results" className="space-y-5">
      <h2 className="font-display text-2xl">
        {results.meta.total} {results.meta.total === 1 ? 'story' : 'stories'}
      </h2>
      {results.data.length ? <PostList posts={results.data} /> : (
        <EmptyState
          title={filtered || results.meta.total ? 'No stories found' : 'No stories yet'}
          description={results.meta.total ? 'Choose another page to see more stories.' : filtered ? 'Try a different keyword or tag.' : 'Share the first field note from your travels.'}
          actionLabel={filtered || results.meta.total ? 'Browse all stories' : 'Write a story'}
          actionHref={filtered || results.meta.total ? '/blog' : '/blog/new'}
        />
      )}
      <FeedPagination meta={results.meta} />
    </section>
  );
}
