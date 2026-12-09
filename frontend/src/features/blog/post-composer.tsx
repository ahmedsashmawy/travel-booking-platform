'use client';

import { useId, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { KiboTagsInput } from '@/components/kibo/tags';
import { FormErrorSummary } from '@/components/shared/form-error-summary';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiRequestError } from '@/lib/api/types';
import { applyApiErrors } from '@/lib/forms/apply-api-errors';
import { useAuth } from '@/lib/auth/auth-context';
import type { ComposerPost } from './authoring-types';
import { DeletePostButton } from './delete-post-button';
import { savePost } from './post-actions';
import { PostPhotos } from './post-photos';

const fields = z.object({
  title: z.string().trim().min(1, 'Enter a title.').max(200, 'Use up to 200 characters.'),
  body: z
    .string()
    .trim()
    .min(1, 'Write the text of your post.')
    .max(20000, 'Use up to 20,000 characters.'),
  tags: z.array(z.string().trim().min(1).max(30)).max(5, 'Choose up to five tags.'),
  status: z.enum(['draft', 'published']),
});
type Values = z.infer<typeof fields>;
const labels = { title: 'Title', body: 'Post text', tags: 'Tags', status: 'Visibility' };

export function PostComposer({ post }: { post?: ComposerPost }) {
  const id = useId();
  const router = useRouter();
  const { redirectToLogin } = useAuth();
  const [formError, setFormError] = useState('');
  const busy = useRef(false);
  const [navigating, startNavigation] = useTransition();
  const form = useForm<Values>({
    resolver: zodResolver(fields),
    defaultValues: {
      title: post?.title ?? '',
      body: post?.body ?? '',
      tags: post?.tags ?? [],
      status: post?.status ?? 'draft',
    },
  });
  const [title, body, visibility] = useWatch({
    control: form.control,
    name: ['title', 'body', 'status'],
  });
  const { errors, submitCount, isSubmitting } = form.formState;
  const summary = (Object.keys(labels) as Array<keyof Values>)
    .filter((name) => errors[name])
    .map((name) => ({ fieldId: `${id}-${name}`, label: labels[name] }));
  const submitLabel =
    visibility === 'published'
      ? post?.status === 'published'
        ? 'Save changes'
        : 'Publish post'
      : post?.status === 'published'
        ? 'Move to drafts'
        : 'Save draft';

  async function submit(values: Values) {
    if (busy.current || navigating) return;
    busy.current = true;
    setFormError('');
    try {
      const result = await savePost(post?.id ?? null, values);
      if (!result.ok) throw new ApiRequestError(result.error);
      toast.success(values.status === 'published' ? 'Published post saved.' : 'Draft saved.');
      form.reset(post ? values : undefined);
      startNavigation(() => {
        if (values.status === 'published') router.push('/blog/mine');
        else if (!post) router.replace(`/blog/${result.data.id}/edit`);
        else router.refresh();
      });
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 401) redirectToLogin();
      else setFormError(applyApiErrors(form, error));
    } finally {
      busy.current = false;
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl space-y-7 px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
      <header className="space-y-4">
        <Link
          href="/blog/mine"
          className="rounded-sm text-sm font-medium text-primary underline underline-offset-4"
        >
          My blog
        </Link>
        <h1 className="font-display text-4xl font-semibold tracking-tight sm:text-5xl">
          {post ? 'Edit post' : 'Write a post'}
        </h1>
      </header>
      <form noValidate onSubmit={(event) => void form.handleSubmit(submit)(event)} className="space-y-6">
        <FormErrorSummary errors={summary} submitCount={submitCount} />
        {formError && (
          <p
            role="alert"
            className="rounded-md border border-status-danger-border bg-status-danger-bg p-3 text-sm text-status-danger"
          >
            {formError}
          </p>
        )}
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <Label htmlFor={`${id}-title`}>Title</Label>
            <span id={`${id}-title-count`} className="text-xs tabular-nums text-muted-foreground">
              {title.length} / 200
            </span>
          </div>
          <Input
            {...form.register('title')}
            id={`${id}-title`}
            required
            maxLength={200}
            aria-invalid={!!errors.title}
            aria-describedby={errors.title ? `${id}-title-count ${id}-title-error` : `${id}-title-count`}
          />
          {errors.title && (
            <p id={`${id}-title-error`} className="text-sm text-destructive">
              {errors.title.message}
            </p>
          )}
        </div>
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <Label htmlFor={`${id}-body`}>Post text</Label>
            <span id={`${id}-body-count`} className="text-xs tabular-nums text-muted-foreground">
              {body.length.toLocaleString('en-US')} / 20,000
            </span>
          </div>
          <Textarea
            {...form.register('body')}
            id={`${id}-body`}
            rows={10}
            required
            maxLength={20000}
            className="min-h-56 resize-y bg-card leading-relaxed"
            aria-invalid={!!errors.body}
            aria-describedby={errors.body ? `${id}-body-count ${id}-body-error` : `${id}-body-count`}
          />
          {errors.body && (
            <p id={`${id}-body-error`} className="text-sm text-destructive">
              {errors.body.message}
            </p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-tags`}>Tags</Label>
          <Controller
            name="tags"
            control={form.control}
            render={({ field }) => (
              <KiboTagsInput
                id={`${id}-tags`}
                value={field.value}
                onChange={field.onChange}
                maxTags={5}
                maxTagLength={30}
                ariaDescribedBy={errors.tags ? `${id}-tags-error` : undefined}
              />
            )}
          />
          {errors.tags && (
            <p id={`${id}-tags-error`} className="text-sm text-destructive">
              {errors.tags.message}
            </p>
          )}
        </div>
        <div className="space-y-2 border-t border-border pt-5">
          <Label htmlFor={`${id}-status`}>Visibility</Label>
          <select
            {...form.register('status')}
            id={`${id}-status`}
            aria-describedby={`${id}-visibility-help`}
            className="block h-10 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:max-w-xs"
          >
            <option value="draft">Draft</option>
            <option value="published">Published</option>
          </select>
          <p id={`${id}-visibility-help`} className="text-sm text-muted-foreground">
            {visibility === 'draft'
              ? 'Only you can read this draft.'
              : 'Anyone can read this post once you publish it.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="accent" disabled={isSubmitting || navigating}>
            {isSubmitting || navigating ? 'Saving…' : submitLabel}
          </Button>
          {post?.status === 'published' && (
            <Button asChild variant="outline">
              <Link href={`/blog/${post.id}`}>View post</Link>
            </Button>
          )}
        </div>
      </form>
      <section aria-labelledby={`${id}-photo-heading`} className="space-y-4 border-t border-border pt-6">
        <h2 id={`${id}-photo-heading`} className="font-display text-2xl font-semibold">
          Photos
        </h2>
        {post ? (
          <PostPhotos postId={post.id} initialImages={post.images} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Save a draft to attach up to five photos before publishing.
          </p>
        )}
      </section>
      {post && (
        <div className="border-t border-border pt-4">
          <DeletePostButton id={post.id} title={post.title} returnTo="/blog/mine" />
        </div>
      )}
    </div>
  );
}
