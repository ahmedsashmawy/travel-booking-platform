import Image from 'next/image';
import Link from 'next/link';
import { ChatCircleIcon, HeartIcon } from '@phosphor-icons/react/dist/ssr';
import { formatInTimeZone } from '@/lib/format/dates';
import { normalizeUpload, type PostSummary } from './post-summary';

export function PostList({ posts }: { posts: PostSummary[] }) {
  return (
    <ul className="divide-y divide-border border-y border-border">
      {posts.map((post) => {
        const photo = post.images.map(normalizeUpload).find(Boolean);
        const href = `/blog/${encodeURIComponent(post.id)}`;
        return (
          <li key={post.id} className="py-6">
            <article className="flex min-w-0 flex-col gap-4 sm:flex-row-reverse sm:justify-between sm:gap-6">
              {photo && (
                <div className="relative aspect-[16/9] w-full overflow-hidden rounded-xl bg-muted sm:aspect-[4/3] sm:w-40 sm:shrink-0 sm:self-start">
                  <Image src={photo} alt="" fill sizes="(min-width: 640px) 160px, 100vw" className="object-cover" />
                </div>
              )}
              <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted-foreground">
                  {post.author.id && post.author.name !== 'Deleted user' ? (
                    <Link href={`/authors/${encodeURIComponent(post.author.id)}`} className="break-words font-medium text-primary hover:underline">
                      {post.author.name}
                    </Link>
                  ) : <span>{post.author.name}</span>}
                  <time dateTime={post.createdAt}>{formatInTimeZone(post.createdAt, 'UTC', 'date')}</time>
                </div>
                <h3 className="max-w-full wrap-anywhere font-display text-2xl leading-tight">
                  <Link href={href} className="hover:underline">{post.title}</Link>
                </h3>
                {post.excerpt && <p className="max-w-prose wrap-anywhere text-sm leading-relaxed text-muted-foreground">{post.excerpt}</p>}
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {post.tags.map((tag) => (
                    <Link key={tag} href={`/tags/${encodeURIComponent(tag)}`} className="inline-flex min-h-7 items-center wrap-anywhere text-primary hover:underline">#{tag}</Link>
                  ))}
                  <span className="inline-flex items-center gap-1"><HeartIcon aria-hidden />{post.likeCount} {post.likeCount === 1 ? 'like' : 'likes'}</span>
                  <span className="inline-flex items-center gap-1"><ChatCircleIcon aria-hidden />{post.commentCount} {post.commentCount === 1 ? 'comment' : 'comments'}</span>
                </div>
              </div>
            </article>
          </li>
        );
      })}
    </ul>
  );
}
