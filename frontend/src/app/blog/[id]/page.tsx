import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeftIcon } from '@phosphor-icons/react/dist/ssr';
import { KiboImageZoom, type KiboGalleryImage } from '@/components/kibo/image-zoom';
import { publicIsrFetch } from '@/lib/api/server';
import { formatInTimeZone } from '@/lib/format/dates';
import type { PostDetail } from '@/features/blog/detail-types';
import { PostInteractions } from '@/features/blog/post-interactions';
import { normalizeUpload } from '@/features/blog/post-summary';

export const revalidate = 60;

export function generateStaticParams() {
  return [];
}

function getPost(id: string) {
  return publicIsrFetch<PostDetail>(`/api/posts/${encodeURIComponent(id)}`);
}

export async function generateMetadata({ params }: PageProps<'/blog/[id]'>): Promise<Metadata> {
  const { id } = await params;
  const post = await getPost(id);
  if (!post) return { title: 'Story unavailable', robots: { index: false } };
  return { title: post.title, description: post.excerpt };
}

export default async function PublicPostPage({ params }: PageProps<'/blog/[id]'>) {
  const { id } = await params;
  const post = await getPost(id);
  if (!post) notFound();

  const images = post.images.map(normalizeUpload).filter((src): src is string => src !== null);
  const gallery: KiboGalleryImage[] = images.map((src, index) => ({
    src,
    alt: `${post.title}, photo ${index + 1} of ${images.length}`,
  }));
  const [cover, ...otherPhotos] = gallery;
  const date = post.createdAt;

  return (
    <article className="mx-auto w-full max-w-4xl space-y-8 px-4 py-8 sm:px-6 sm:py-12">
      <header className="space-y-4">
        <Link
          href="/blog"
          className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          <ArrowLeftIcon aria-hidden="true" /> All stories
        </Link>
        <h1 className="max-w-3xl break-words font-display text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
          {post.title}
        </h1>
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>
            By{' '}
            {post.author.id && post.author.name !== 'Deleted user' ? (
              <Link
                href={`/authors/${encodeURIComponent(post.author.id)}`}
                className="break-words font-semibold text-primary underline-offset-4 hover:underline"
              >
                {post.author.name}
              </Link>
            ) : (
              post.author.name
            )}
          </span>
          <time dateTime={date}>{formatInTimeZone(date, 'UTC', 'date')}</time>
        </p>
        {post.tags.length > 0 && (
          <ul aria-label="Story tags" className="flex flex-wrap gap-2">
            {post.tags.map((tag) => (
              <li key={tag} className="max-w-full">
                <Link
                  href={`/tags/${encodeURIComponent(tag)}`}
                  className="inline-flex min-h-8 max-w-full items-center rounded-full border border-border px-3 py-1 text-xs font-medium text-primary hover:bg-surface-subtle"
                >
                  <span className="break-all">{tag}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </header>
      {cover && (
        <div aria-label="Story photos" role="group" className="space-y-2">
          <KiboImageZoom src={cover.src} alt={cover.alt} images={gallery} />
          {otherPhotos.length > 0 && (
            <div className="grid grid-cols-4 gap-2">
              {otherPhotos.map((photo, index) => (
                <KiboImageZoom
                  key={`${index}-${photo.src}`}
                  src={photo.src}
                  alt={photo.alt}
                  images={gallery}
                  initialIndex={index + 1}
                />
              ))}
            </div>
          )}
        </div>
      )}
      <div className="max-w-[70ch] whitespace-pre-wrap break-words text-base leading-8 text-foreground">
        {post.body}
      </div>
      <PostInteractions key={post.id} post={post} />
    </article>
  );
}
