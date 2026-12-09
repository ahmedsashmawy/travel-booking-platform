'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { EmptyState } from '@/components/shared/empty-state';
import { PaginationBar } from '@/components/shared/pagination-bar';
import { Button } from '@/components/ui/button';
import { formatInTimeZone } from '@/lib/format/dates';
import { PostList } from './post-list';
import type { AuthorShowcase, PublicItinerary } from './detail-types';

function ItineraryList({ items }: { items: PublicItinerary[] }) {
  return (
    <ul className="divide-y divide-border border-y border-border">
      {items.map((item) => (
        <li key={item.id} className="space-y-1 py-4">
          <h3 className="break-words font-display text-xl font-semibold">
            <Link
              href={`/itineraries/public/${encodeURIComponent(item.id)}`}
              className="text-primary underline-offset-4 hover:underline"
            >
              {item.title}
            </Link>
          </h3>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <time dateTime={item.startDate}>{formatInTimeZone(item.startDate, 'UTC', 'date')}</time>
            {item.countries.length > 0 && <span className="break-words">{item.countries.join(', ')}</span>}
          </p>
        </li>
      ))}
    </ul>
  );
}

function PublicationsSection({
  kind,
  initial,
}: {
  kind: 'posts' | 'publicItineraries';
  initial: AuthorShowcase;
}) {
  const [page, setPage] = useState(1);
  // Both lists use the same API page but have independent page counts. Share
  // the network result and keep the user's position in each section.
  const query = useQuery({
    queryKey: ['public-author', initial.id, page],
    initialData: page === 1 ? initial : undefined,
    enabled: page > 1,
    queryFn: async ({ signal }): Promise<AuthorShowcase> => {
      const response = await fetch(`/api/authors/${encodeURIComponent(initial.id)}?page=${page}`, {
        credentials: 'omit',
        signal,
      });
      if (!response.ok) throw new Error('This page could not be loaded.');
      return response.json();
    },
    staleTime: 60_000,
    retry: false,
  });
  const result = page === 1 ? initial : query.data;
  const isPosts = kind === 'posts';
  const heading = isPosts ? 'Published stories' : 'Public itineraries';
  return (
    <section aria-label={heading} className="min-w-0 space-y-4">
      <h2 className="font-display text-2xl font-semibold sm:text-3xl">{heading}</h2>
      {!result && query.isPending ? (
        <p role="status">Loading page {page}…</p>
      ) : !result || query.isError ? (
        <div className="space-y-3">
          <p role="alert">We couldn’t load page {page}.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void query.refetch()}>
              Try again
            </Button>
            <Button variant="ghost" onClick={() => setPage(1)}>
              First page
            </Button>
          </div>
        </div>
      ) : (
        <>
          {result[kind].data.length === 0 ? (
            <EmptyState
              title={
                page > 1 ? 'This page is empty' : isPosts ? 'No published stories' : 'No public itineraries'
              }
              actionLabel={page > 1 ? 'First page' : undefined}
              onAction={() => setPage(1)}
              description={
                page > 1
                  ? 'Return to the first page to see the latest work.'
                  : isPosts
                    ? 'This author hasn’t published a story yet.'
                    : 'This author hasn’t shared an itinerary yet.'
              }
            />
          ) : isPosts ? (
            <PostList posts={result.posts.data} />
          ) : (
            <ItineraryList items={result.publicItineraries.data} />
          )}
          <PaginationBar meta={result[kind].meta} onPageChange={setPage} />
        </>
      )}
    </section>
  );
}

export function AuthorPublications({ initial }: { initial: AuthorShowcase }) {
  return (
    <div className="space-y-10">
      <PublicationsSection kind="posts" initial={initial} />
      <PublicationsSection kind="publicItineraries" initial={initial} />
    </div>
  );
}
