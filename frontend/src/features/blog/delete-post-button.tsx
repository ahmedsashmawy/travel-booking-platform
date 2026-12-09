'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { deletePost } from './post-actions';

export function DeletePostButton({
  id,
  title,
  returnTo,
}: {
  id: string;
  title: string;
  returnTo: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  async function remove() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const result = await deletePost(id);
      if (!result.ok) throw new Error(result.error.message);
      toast.success('Post deleted.');
      setOpen(false);
      router.replace(returnTo);
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete this post.');
    } finally {
      setPending(false);
      busy.current = false;
    }
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="text-destructive"
        onClick={() => setOpen(true)}
      >
        Delete post
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Delete this post?"
        description={`“${title}” and its comments, likes, and photos will be removed.`}
        confirmLabel="Delete post"
        cancelLabel="Keep post"
        isPending={pending}
        onConfirm={remove}
      />
    </>
  );
}
