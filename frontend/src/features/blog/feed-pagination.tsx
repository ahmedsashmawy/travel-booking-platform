'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { PaginationBar } from '@/components/shared/pagination-bar';
import type { PageMeta } from '@/lib/api/types';

export function FeedPagination({ meta }: { meta: PageMeta }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();

  return <PaginationBar meta={meta} onPageChange={(page) => {
    const query = new URLSearchParams(searchParams.toString());
    query.set('page', String(page));
    router.push(`${pathname}?${query}`);
  }} />;
}
