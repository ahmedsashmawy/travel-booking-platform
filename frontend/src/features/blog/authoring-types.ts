import type { components } from '@/lib/api/schema';

export type PostFields = Pick<
  components['schemas']['CreatePostDto'],
  'title' | 'body' | 'tags' | 'status'
>;

export interface PersonalPost {
  id: string;
  title: string;
  status: PostFields['status'];
  createdAt: string;
  likeCount: number;
  commentCount: number;
}

export interface EditablePost extends PersonalPost {
  body: string;
  tags: string[];
  images: string[];
  author: { id: string };
}

export type ComposerPost = Pick<EditablePost, 'id' | 'title' | 'body' | 'tags' | 'images' | 'status'>;
