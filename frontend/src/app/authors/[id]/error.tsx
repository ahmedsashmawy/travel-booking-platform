'use client';

import { PublicDetailError } from '@/features/blog/public-detail-error';

export default function AuthorError({ retry }: { retry: () => void }) {
  return <PublicDetailError title="We couldn’t load this author profile" retry={retry} />;
}
