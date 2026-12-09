import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/ssr';
import { AuthorPublications } from '@/features/blog/author-publications';
import type { AuthorShowcase } from '@/features/blog/detail-types';
import { publicIsrFetch } from '@/lib/api/server';
import { formatInTimeZone } from '@/lib/format/dates';

export const revalidate = 60;

export function generateStaticParams() {
  return [];
}

function getAuthor(id: string) {
  return publicIsrFetch<AuthorShowcase>(`/api/authors/${encodeURIComponent(id)}`);
}

export async function generateMetadata({ params }: PageProps<'/authors/[id]'>): Promise<Metadata> {
  const { id } = await params;
  const author = await getAuthor(id);
  if (!author) return { title: 'Author unavailable', robots: { index: false } };
  return { title: author.name, description: `Published stories and public itineraries by ${author.name}.` };
}

export default async function AuthorPage({ params }: PageProps<'/authors/[id]'>) {
  const { id } = await params;
  const author = await getAuthor(id);
  if (!author) notFound();

  return (
    <div className="mx-auto w-full max-w-5xl space-y-8 px-4 py-8 sm:px-6 sm:py-12">
      <header className="space-y-3 border-b border-border pb-6">
        <Link
          href="/blog"
          className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          <ArrowLeftIcon aria-hidden="true" /> All stories
        </Link>
        <h1 className="break-words font-display text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
          {author.name}
        </h1>
        <p className="text-sm text-muted-foreground">
          Joined <time dateTime={author.joinedAt}>{formatInTimeZone(author.joinedAt, 'UTC', 'date')}</time>
        </p>
      </header>
      <AuthorPublications key={author.id} initial={author} />
    </div>
  );
}
