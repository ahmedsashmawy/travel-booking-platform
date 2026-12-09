"use client";

import { useId, type FormEvent } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { ApiRequestError } from "@/lib/api/types";
import { useAuth } from "@/lib/auth/auth-context";
import { applyApiErrors } from "@/lib/forms/apply-api-errors";
import type { PostComment } from "./detail-types";

const schema = z.object({
  body: z
    .string()
    .trim()
    .min(1, "Write a comment first.")
    .refine(
      (value) => Array.from(value).length <= 500,
      "Use 500 characters or fewer.",
    ),
});

interface CommentFormProps {
  postId: string;
  comment?: PostComment;
  onSaved: (comment: PostComment) => void;
  onCancel?: () => void;
}

export function CommentForm({
  postId,
  comment,
  onSaved,
  onCancel,
}: CommentFormProps) {
  const id = useId();
  const { user, isLoading, redirectToLogin } = useAuth();
  const form = useForm<components["schemas"]["CreateCommentDto"]>({
    resolver: zodResolver(schema),
    defaultValues: { body: comment?.body ?? "" },
  });
  const body = useWatch({ control: form.control, name: "body" });
  const { errors, isSubmitting } = form.formState;
  const fieldError = errors.body?.message;

  function submit(event: FormEvent<HTMLFormElement>) {
    if (!user) {
      event.preventDefault();
      if (!isLoading) redirectToLogin();
      return;
    }
    void form.handleSubmit(async (values) => {
      try {
        const result = await apiFetch<PostComment>(
          comment
            ? `/api/comments/${encodeURIComponent(comment.id)}`
            : `/api/posts/${encodeURIComponent(postId)}/comments`,
          { method: comment ? "PATCH" : "POST", body: JSON.stringify(values) },
        );
        form.reset();
        onSaved(result);
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 401) {
          redirectToLogin();
          return;
        }
        const message = applyApiErrors(form, error);
        if (!form.getFieldState("body").error)
          form.setError("root", { message });
      }
    })(event);
  }

  return (
    <form onSubmit={submit} className="space-y-2" noValidate>
      <Label htmlFor={id}>
        {comment ? "Edit your comment" : "Add a comment"}
      </Label>
      <Textarea
        id={id}
        rows={3}
        {...form.register("body")}
        required
        aria-invalid={Boolean(fieldError)}
        aria-describedby={`${id}-count${fieldError ? ` ${id}-error` : ""}`}
        disabled={isSubmitting}
        className="min-h-20"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span id={`${id}-count`} className="text-xs text-muted-foreground">
          {Array.from(body ?? "").length} / 500 characters
        </span>
        <div className="flex flex-wrap gap-2">
          {onCancel && (
            <Button
              type="button"
              variant="ghost"
              onClick={onCancel}
              disabled={isSubmitting}
            >
              Cancel edit
            </Button>
          )}
          <Button type="submit" disabled={isLoading || isSubmitting}>
            {isSubmitting
              ? "Saving…"
              : comment
                ? "Save changes"
                : user
                  ? "Post comment"
                  : "Sign in to comment"}
          </Button>
        </div>
      </div>
      {fieldError && (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-sm text-status-danger"
        >
          {fieldError}
        </p>
      )}
      {errors.root?.message && (
        <p role="alert" className="text-sm text-status-danger">
          {errors.root.message}
        </p>
      )}
    </form>
  );
}
