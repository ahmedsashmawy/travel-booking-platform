import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthorPublications } from '../author-publications';
import type { AuthorShowcase } from '../detail-types';

function profile(page: number): AuthorShowcase {
  const author = { id: 'author-one', name: 'Jade' };
  const meta = { page, total: 11, totalPages: 2, limit: 10 };
  return {
    ...author,
    joinedAt: '2026-12-01T12:00:00.000Z',
    posts: {
      data: [
        {
          id: `p${page}`,
          title: `Story ${page}`,
          excerpt: 'A travel memory.',
          tags: [],
          images: [],
          likeCount: 0,
          commentCount: 0,
          author,
          createdAt: '2026-12-03T09:00:00.000Z',
        },
      ],
      meta,
    },
    publicItineraries: {
      data: [{ id: `i${page}`, title: `Itinerary ${page}`, countries: ['EG'], startDate: '2026-12-02' }],
      meta,
    },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('preserves each section’s page and loads additional public pages without cookies', async () => {
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => profile(2) });
  vi.stubGlobal('fetch', fetch);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthorPublications initial={profile(1)} />
    </QueryClientProvider>,
  );
  const stories = within(screen.getByRole('region', { name: 'Published stories' }));
  const trips = within(screen.getByRole('region', { name: 'Public itineraries' }));
  expect(stories.getByRole('link', { name: 'Story 1' }).getAttribute('href')).toBe('/blog/p1');
  expect(trips.getByRole('link', { name: 'Itinerary 1' }).getAttribute('href')).toBe(
    '/itineraries/public/i1',
  );
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(stories.getByRole('button', { name: 'Next' }));
  expect((await stories.findByRole('link', { name: 'Story 2' })).getAttribute('href')).toBe('/blog/p2');
  expect(trips.getByRole('link', { name: 'Itinerary 1' })).toBeDefined();
  expect(fetch).toHaveBeenCalledWith(
    '/api/authors/author-one?page=2',
    expect.objectContaining({ credentials: 'omit' }),
  );
  fireEvent.click(trips.getByRole('button', { name: 'Next' }));
  expect((await trips.findByRole('link', { name: 'Itinerary 2' })).getAttribute('href')).toBe(
    '/itineraries/public/i2',
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});
