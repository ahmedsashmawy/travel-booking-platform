'use client';

import Link from 'next/link';
import { Button } from '@/components/ui/button';

export function PublicDetailError({ title, retry }: { title: string; retry: () => void }) {
  return (
    <section className="mx-auto max-w-3xl space-y-4 px-4 py-12">
      <h1 className="font-display text-3xl font-semibold">{title}</h1>
      <div className="flex flex-wrap gap-3">
        <Button onClick={retry}>Try again</Button>
        <Button asChild variant="outline">
          <Link href="/blog">All stories</Link>
        </Button>
      </div>
    </section>
  );
}
