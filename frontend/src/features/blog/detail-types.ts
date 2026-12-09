import type { PagedResponse } from '@/lib/api/types';
import type { PostSummary } from './post-summary';

export interface PostComment {
  id: string;
  author: { id?: string; name: string };
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface PostDetail extends PostSummary {
  body: string;
  updatedAt: string;
  comments: PostComment[];
}

export interface PublicItinerary {
  id: string;
  title: string;
  countries: string[];
  startDate: string;
}

export interface AuthorShowcase {
  id: string;
  name: string;
  joinedAt: string;
  posts: PagedResponse<PostSummary>;
  publicItineraries: PagedResponse<PublicItinerary>;
}
