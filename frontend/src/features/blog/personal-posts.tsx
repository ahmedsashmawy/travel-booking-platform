'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { KiboStatus } from '@/components/kibo/status';
import { EmptyState } from '@/components/shared/empty-state';
import { PaginationBar } from '@/components/shared/pagination-bar';
import { Button } from '@/components/ui/button';
import type { PagedResponse } from '@/lib/api/types';
import type { PersonalPost } from './authoring-types';
import { DeletePostButton } from './delete-post-button';

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });

export function PersonalPosts({ posts }: { posts: PagedResponse<PersonalPost> }) {
  const router = useRouter();
  const pageHref = (page: number) => (page > 1 ? `/blog/mine?page=${page}` : '/blog/mine');
  return (
    <div className="mx-auto w-full max-w-5xl space-y-8 px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <h1 className="font-display text-4xl font-semibold tracking-tight sm:text-5xl">My blog</h1>
        {posts.data.length > 0 && (
          <Button asChild variant="accent">
            <Link href="/blog/new">Write a post</Link>
          </Button>
        )}
      </header>
      {posts.data.length ? (
        <ul className="divide-y divide-border">
          {posts.data.map((post) => {
            const isPublic = post.status === 'published';
            return (
              <li key={post.id} className="flex flex-wrap justify-between gap-4 py-5">
                <div className="min-w-0 flex-1 basis-64 space-y-2">
                  <KiboStatus
                    label={isPublic ? 'Published' : 'Draft'}
                    tone={isPublic ? 'confirmed' : 'neutral'}
                  />
                  <h2 className="break-words font-display text-2xl">
                    <Link
                      className="rounded-sm underline-offset-4 hover:underline"
                      href={isPublic ? `/blog/${post.id}` : `/blog/${post.id}/edit`}
                    >
                      {post.title}
                    </Link>
                  </h2>
                  <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
                    <time dateTime={post.createdAt}>{dateFormat.format(new Date(post.createdAt))}</time>
                    <span>
                      {post.likeCount} {post.likeCount === 1 ? 'like' : 'likes'}
                    </span>
                    <span>
                      {post.commentCount} {post.commentCount === 1 ? 'comment' : 'comments'}
                    </span>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/blog/${post.id}/edit`}>Edit post</Link>
                  </Button>
                  <DeletePostButton
                    id={post.id}
                    title={post.title}
                    returnTo={pageHref(posts.meta.page)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          headingAs="h2"
          title="Your first post starts here"
          description="Write about a trip and save it as a draft or share it with other travelers."
          actionLabel="Write a post"
          actionHref="/blog/new"
        />
      )}
      <PaginationBar meta={posts.meta} onPageChange={(page) => router.push(pageHref(page))} />
    </div>
  );
}
