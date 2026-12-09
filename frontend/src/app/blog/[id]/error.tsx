'use client';

import { PublicDetailError } from '@/features/blog/public-detail-error';

export default function PostError({ retry }: { retry: () => void }) {
  return <PublicDetailError title="We couldn’t load this story" retry={retry} />;
}
