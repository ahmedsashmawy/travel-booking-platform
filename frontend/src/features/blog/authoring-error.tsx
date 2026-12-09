'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';

export function AuthoringError({ retry }: { retry: () => void }) {
  return (
    <div className="mx-auto max-w-xl space-y-5 px-4 py-16">
      <h1 className="font-display text-3xl font-semibold">Your blog could not be loaded</h1>
      <div className="flex flex-wrap gap-3">
        <Button type="button" onClick={retry}>
          Try again
        </Button>
        <Button asChild variant="outline">
          <Link href="/blog">Browse posts</Link>
        </Button>
      </div>
    </div>
  );
}
